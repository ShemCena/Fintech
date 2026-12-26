import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { DbBatchPort } from "@/db/batch";
import { isUniqueConstraintError } from "@/lib/db-errors";
import {
  createMockKybProvider,
  type KybProvider,
  type KybTier,
} from "@/lib/providers/kyb";
import {
  buildUpdateAccountKycStatement,
  findAccountById,
} from "@/modules/accounts-wallets";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import type { FintechActor } from "@/modules/auth-rbac";
import {
  AppError,
  buildOutboxEnqueueStatements,
  encodeCursor,
  type PageParams,
} from "@/modules/core-runtime";
import {
  buildIdempotencyInsertStatement,
  lookupIdempotencyKey,
} from "@/modules/idempotency";
import {
  buildInsertKybStatement,
  buildUpdateKybStatusStatement,
  findKybByCrmDeal,
  findKybById,
  listKybApplications,
  type KybAppStatus,
  type KybAppTier,
  type KybApplicationRecord,
} from "./repository";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function makeEventId(): string {
  const bytes = randomBytes(26);
  let out = "evt_";
  for (let i = 0; i < 26; i++) {
    out += CROCKFORD[(bytes[i] ?? 0) & 31];
  }
  return out;
}

function toDbTier(tier: KybTier): KybAppTier {
  return tier === "none" ? "unverified" : tier;
}

export const submitKybSchema = z.strictObject({
  fintechAccountId: z.string().uuid(),
  legalName: z.string().trim().min(2).max(200),
  countryCode: z.string().regex(/^[A-Z]{2}$/).default("US"),
  registrationRefEncryptedId: z.string().min(1).max(200).nullable().optional(),
  beneficialOwnerCount: z.number().int().min(1).max(25).default(1),
  crmTenantId: z.string().uuid().nullable().optional(),
  crmDealId: z.string().uuid().nullable().optional(),
  crmCompanyId: z.string().uuid().nullable().optional(),
  submitImmediately: z.boolean().optional().default(true),
});

export const transitionKybSchema = z.strictObject({
  status: z.enum([
    "submitted",
    "under_review",
    "approved",
    "action_required",
    "rejected",
  ]),
  tier: z.enum(["unverified", "basic", "verified", "enhanced"]).optional(),
  reasonCode: z
    .enum([
      "none",
      "doc_expired",
      "doc_mismatch",
      "ubo_incomplete",
      "sanctions_hit_review",
      "policy_ineligible",
      "sandbox_override",
    ])
    .nullable()
    .optional(),
  rationale: z.string().trim().max(500).optional(),
  docsVerified: z.boolean().optional(),
  uboVerified: z.boolean().optional(),
  sanctionsChecked: z.boolean().optional(),
  sanctionsHit: z.boolean().optional(),
  sanctionsDualControlConfirmed: z.boolean().optional(),
});

// Compliance invariant: `submitted` MUST enter `under_review` before `approved`.
const ALLOWED_KYB_TRANSITIONS: Record<KybAppStatus, ReadonlySet<KybAppStatus>> = {
  draft: new Set(["submitted"]),
  submitted: new Set(["under_review", "action_required", "rejected"]),
  under_review: new Set(["approved", "action_required", "rejected"]),
  action_required: new Set(["submitted", "under_review", "rejected"]),
  approved: new Set(["action_required"]),
  rejected: new Set([]),
};

function isDecided(status: KybAppStatus): boolean {
  return status === "approved" || status === "rejected";
}

function buildKycOutbox(params: {
  tenantId: string;
  crmTenantId: string | null;
  crmCompanyId: string | null;
  fintechAccountId: string;
  applicationId: string;
  status: KybAppStatus;
  tier: KybAppTier;
  reasonCode: string | null;
  aggregateVersion: number;
  correlationId: string;
  nowMs: number;
}) {
  if (!params.crmTenantId || !params.crmCompanyId) {
    return [];
  }
  const eventId = makeEventId();
  const iso = new Date(params.nowMs).toISOString();
  return buildOutboxEnqueueStatements({
    eventId,
    tenantId: params.tenantId,
    destination: "crm",
    eventType: "fintech.kyc.status_changed",
    aggregateType: "kyc_application",
    aggregateId: params.applicationId,
    aggregateVersion: params.aggregateVersion,
    correlationId: params.correlationId,
    nowMs: params.nowMs,
    payloadJson: JSON.stringify({
      event_id: eventId,
      event_type: "fintech.kyc.status_changed",
      schema_version: "1",
      occurred_at: iso,
      source: "fintech",
      tenant_id: params.tenantId,
      crm_tenant_id: params.crmTenantId,
      aggregate_type: "kyc_application",
      aggregate_id: params.applicationId,
      aggregate_version: params.aggregateVersion,
      correlation_id: params.correlationId,
      data: {
        fintech_account_id: params.fintechAccountId,
        crm_company_id: params.crmCompanyId,
        application_id: params.applicationId,
        kyc_status: params.status,
        kyc_tier: params.tier,
        reason_code: params.reasonCode,
        updated_at: iso,
      },
    }),
  });
}

export async function submitKybApplication(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  input: z.infer<typeof submitKybSchema>;
  idempotencyKey: string;
  correlationId: string;
  provider?: KybProvider;
}): Promise<{ data: KybApplicationRecord; replayed: boolean; status: number }> {
  const idem = await lookupIdempotencyKey({
    batch: params.batch,
    tenantId: params.actor.tenantId,
    operation: "kyb.submit",
    idempotencyKey: params.idempotencyKey,
    requestPayload: params.input,
  });
  if (idem.kind === "replay") {
    return {
      data: idem.body as unknown as KybApplicationRecord,
      replayed: true,
      status: idem.status,
    };
  }

  // Dedupe CRM deal onboarding drafts deterministically (T-PRV-01).
  if (params.input.crmTenantId && params.input.crmDealId) {
    const existingDealApp = await findKybByCrmDeal(
      params.batch,
      params.input.crmTenantId,
      params.input.crmDealId,
    );
    if (existingDealApp) {
      return { data: existingDealApp, replayed: true, status: 200 };
    }
  }

  const account = await findAccountById(
    params.batch,
    params.actor.tenantId,
    params.input.fintechAccountId,
  );
  if (!account) {
    throw new AppError("NOT_FOUND", "Fintech account not found.");
  }

  const applicationId = crypto.randomUUID();
  const nowMs = Date.now();
  const crmTenantId = params.input.crmTenantId ?? account.crmTenantId;
  const crmCompanyId = params.input.crmCompanyId ?? account.crmCompanyId;
  const crmDealId = params.input.crmDealId ?? account.crmDealId;

  let status: KybAppStatus = "draft";
  let tier: KybAppTier = "unverified";
  let reasonCode: string | null = null;
  let providerName: string | null = null;
  let providerRef: string | null = null;
  let submittedAtMs: number | null = null;
  let decidedAtMs: number | null = null;

  if (params.input.submitImmediately) {
    const provider = params.provider ?? createMockKybProvider(true);
    const result = await provider.submitApplication({
      applicationId,
      tenantId: params.actor.tenantId,
      fintechAccountId: account.id,
      idempotencyKey: params.idempotencyKey,
      legalName: params.input.legalName,
      countryCode: params.input.countryCode,
      vaultRefId: params.input.registrationRefEncryptedId ?? null,
      beneficialOwnerCount: params.input.beneficialOwnerCount,
    });
    status = result.status;
    tier = toDbTier(result.tier);
    reasonCode = result.reasonCode;
    providerName = result.providerName;
    providerRef = result.providerRef;
    submittedAtMs = nowMs;
    decidedAtMs = isDecided(status) ? nowMs : null;
  }

  const record: KybApplicationRecord = {
    id: applicationId,
    tenantId: params.actor.tenantId,
    fintechAccountId: account.id,
    crmTenantId,
    crmDealId,
    crmCompanyId,
    legalName: params.input.legalName,
    countryCode: params.input.countryCode,
    registrationRefEncryptedId: params.input.registrationRefEncryptedId ?? null,
    beneficialOwnerCount: params.input.beneficialOwnerCount,
    status,
    tier,
    reasonCode,
    providerName,
    providerRef,
    idempotencyKey: params.idempotencyKey,
    version: 1,
    submittedAtMs,
    decidedAtMs,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };

  const outboxStmts = buildKycOutbox({
    tenantId: params.actor.tenantId,
    crmTenantId,
    crmCompanyId,
    fintechAccountId: account.id,
    applicationId,
    status,
    tier,
    reasonCode,
    aggregateVersion: 1,
    correlationId: params.correlationId,
    nowMs,
  });

  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "kyb.submitted",
    entityType: "kyb_application",
    entityId: applicationId,
    diffSummary: { status, tier, reasonCode, countryCode: params.input.countryCode },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  const idemStmt = buildIdempotencyInsertStatement({
    tenantId: params.actor.tenantId,
    operation: "kyb.submit",
    idempotencyKey: params.idempotencyKey,
    requestHash: idem.requestHash,
    responseStatus: 201,
    responseBody: record as unknown as Record<string, unknown>,
    nowMs,
  });

  try {
    await params.batch.executeBatch([
      buildInsertKybStatement({
        id: applicationId,
        tenantId: params.actor.tenantId,
        fintechAccountId: account.id,
        crmTenantId,
        crmDealId,
        crmCompanyId,
        legalName: params.input.legalName,
        countryCode: params.input.countryCode,
        registrationRefEncryptedId: params.input.registrationRefEncryptedId ?? null,
        beneficialOwnerCount: params.input.beneficialOwnerCount,
        status,
        tier,
        reasonCode,
        providerName,
        providerRef,
        idempotencyKey: params.idempotencyKey,
        submittedAtMs,
        decidedAtMs,
        nowMs,
      }),
      buildUpdateAccountKycStatement({
        tenantId: params.actor.tenantId,
        accountId: account.id,
        kycStatus: status,
        kycTier: tier,
        activateOnApprove: true,
        nowMs,
      }),
      ...outboxStmts,
      auditStmt,
      idemStmt,
    ]);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new AppError("CONFLICT", "KYB application conflict for this deal/key.", {
        cause: err,
      });
    }
    throw err;
  }

  return { data: record, replayed: false, status: 201 };
}

export async function transitionKybApplication(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  applicationId: string;
  input: z.infer<typeof transitionKybSchema>;
  correlationId: string;
}): Promise<KybApplicationRecord> {
  const current = await findKybById(
    params.batch,
    params.actor.tenantId,
    params.applicationId,
  );
  if (!current) {
    throw new AppError("NOT_FOUND", "KYB application not found.");
  }
  if (current.status === params.input.status) {
    return current;
  }
  if (!ALLOWED_KYB_TRANSITIONS[current.status].has(params.input.status)) {
    throw new AppError(
      "INVALID_TRANSITION",
      `Cannot transition KYB application from '${current.status}' to '${params.input.status}'. Applications must move to 'under_review' before approval.`,
    );
  }

  // Enforce compliance rationale & sanctions dual-control on terminal/action decisions.
  const needsRationale =
    params.input.status === "approved" ||
    params.input.status === "rejected" ||
    params.input.status === "action_required";
  if (needsRationale) {
    const rationale = params.input.rationale?.trim() ?? "";
    if (rationale.length < 10) {
      throw new AppError(
        "VALIDATION_ERROR",
        "A decision rationale (at least 10 characters) is required for KYB approve/reject/action_required transitions.",
      );
    }
  }
  const hasSanctionsFlag =
    Boolean(params.input.sanctionsHit) ||
    params.input.reasonCode === "sanctions_hit_review" ||
    current.reasonCode === "sanctions_hit_review";
  if (
    params.input.status === "approved" &&
    hasSanctionsFlag &&
    !params.input.sanctionsDualControlConfirmed
  ) {
    throw new AppError(
      "APPROVAL_REQUIRED",
      "SANCTIONS_DUAL_CONTROL_REQUIRED: Approving a KYB case with a sanctions hit requires dual-control confirmation.",
      { status: 409 },
    );
  }

  const nowMs = Date.now();
  const nextVersion = current.version + 1;
  const nextTier =
    params.input.tier ??
    (params.input.status === "approved" ? "verified" : current.tier);
  const nextReason =
    params.input.reasonCode !== undefined
      ? params.input.reasonCode
      : params.input.status === "approved"
        ? "none"
        : current.reasonCode;
  const decidedAtMs = isDecided(params.input.status) ? nowMs : null;

  const outboxStmts = buildKycOutbox({
    tenantId: params.actor.tenantId,
    crmTenantId: current.crmTenantId,
    crmCompanyId: current.crmCompanyId,
    fintechAccountId: current.fintechAccountId,
    applicationId: current.id,
    status: params.input.status,
    tier: nextTier,
    reasonCode: nextReason,
    aggregateVersion: nextVersion,
    correlationId: params.correlationId,
    nowMs,
  });

  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "kyb.transitioned",
    entityType: "kyb_application",
    entityId: current.id,
    diffSummary: {
      previousStatus: current.status,
      status: params.input.status,
      tier: nextTier,
      reasonCode: nextReason,
      ...(params.input.rationale ? { rationale: params.input.rationale.trim() } : {}),
      ...(params.input.docsVerified !== undefined ? { docsVerified: params.input.docsVerified } : {}),
      ...(params.input.uboVerified !== undefined ? { uboVerified: params.input.uboVerified } : {}),
      ...(params.input.sanctionsChecked !== undefined ? { sanctionsChecked: params.input.sanctionsChecked } : {}),
      ...(hasSanctionsFlag ? { sanctionsDualControlRequired: true, sanctionsDualControlConfirmed: Boolean(params.input.sanctionsDualControlConfirmed) } : {}),
    },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  await params.batch.executeBatch([
    buildUpdateKybStatusStatement({
      tenantId: params.actor.tenantId,
      applicationId: current.id,
      previousVersion: current.version,
      status: params.input.status,
      tier: nextTier,
      reasonCode: nextReason,
      decidedAtMs,
      nowMs,
    }),
    buildUpdateAccountKycStatement({
      tenantId: params.actor.tenantId,
      accountId: current.fintechAccountId,
      kycStatus: params.input.status,
      kycTier: nextTier,
      activateOnApprove: true,
      nowMs,
    }),
    ...outboxStmts,
    auditStmt,
  ]);

  const updated = await findKybById(params.batch, params.actor.tenantId, current.id);
  if (!updated) {
    throw new AppError("NOT_FOUND", "KYB application not found after update.");
  }
  return updated;
}

export async function getKybApplication(
  batch: DbBatchPort,
  tenantId: string,
  applicationId: string,
): Promise<KybApplicationRecord> {
  const row = await findKybById(batch, tenantId, applicationId);
  if (!row) {
    throw new AppError("NOT_FOUND", "KYB application not found.");
  }
  return row;
}

export async function listKybPage(params: {
  batch: DbBatchPort;
  tenantId: string;
  page: PageParams;
  q?: string;
  status?: KybAppStatus;
}): Promise<{ items: KybApplicationRecord[]; nextCursor: string | null }> {
  const rows = await listKybApplications(
    params.batch,
    params.tenantId,
    params.page.limit,
    params.page.cursor,
    { q: params.q, status: params.status },
  );
  const hasMore = rows.length > params.page.limit;
  const slice = hasMore ? rows.slice(0, params.page.limit) : rows;
  const last = slice.at(-1);
  return {
    items: slice,
    nextCursor: hasMore && last ? encodeCursor({ ts: last.createdAtMs, id: last.id }) : null,
  };
}
