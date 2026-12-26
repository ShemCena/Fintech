// SPEC-SEC-03 — Lean maker-checker approval workflow, payloadHash verification,
// static limit management, and F4 ApprovalPolicy DI orchestration.

import { z } from "zod";
import type { DbBatchPort } from "@/db/batch";
import { timingSafeEqualHex } from "@/lib/crypto";
import { classifyFintechDbError } from "@/lib/db-errors";
import { assertSafeBigInt, getCurrencyMeta } from "@/lib/money";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import {
  requirePermission,
  requireRecentAuth,
  type FintechActor,
} from "@/modules/auth-rbac";
import {
  AppError,
  encodeCursor,
  type PageParams,
} from "@/modules/core-runtime";
import {
  computeApprovalPayloadHash,
  FlatLimitApprovalPolicy,
  type ApprovalPolicy,
  type ApprovalSubjectPayload,
  type PolicyDecision,
  type PolicyEvaluationContext,
} from "./policy";
import {
  buildCreateApprovalRequestStatement,
  buildDecideApprovalStatement,
  buildInvalidatePendingApprovalsStatement,
  buildMarkApprovalStatusStatement,
  buildUpsertTransferLimitStatement,
  getApprovalRequestById,
  getTransferLimitRow,
  listApprovalRequestRows,
  listTransferLimitRows,
  type ApprovalRequestRow,
  type ApprovalRequestStatus,
} from "./repository";

const minorUnitStringSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/, "Must be a canonical non-negative integer string");

export const upsertTransferLimitSchema = z
  .object({
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, "Must be ISO 4217 uppercase currency"),
    perTxLimitMinor: minorUnitStringSchema,
    dailyLimitMinor: minorUnitStringSchema,
    approvalThresholdMinor: minorUnitStringSchema,
  })
  .strict();

export const decideApprovalSchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    expectedPayloadHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "Must be a 64-char lowercase SHA-256 hex digest"),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export interface ApprovalJournalLegPreview {
  direction: "debit" | "credit";
  accountLabel: string;
  amountMinor: string;
  currency: string;
}

export interface ApprovalRequestDto {
  id: string;
  tenantId: string;
  subjectType: "transfer" | "ledger_reversal";
  subjectId: string;
  subjectVersion: number;
  payloadHash: string;
  currency: string;
  amountMinor: string;
  minorUnitExponent: number;
  makerUserId: string;
  makerName: string | null;
  makerEmail: string | null;
  checkerUserId: string | null;
  checkerName: string | null;
  checkerEmail: string | null;
  reason: string;
  decisionNote: string | null;
  policyVersion: string;
  status: ApprovalRequestStatus;
  expiresAtMs: number;
  decidedAtMs: number | null;
  createdAtMs: number;
  counterparty: string | null;
  rail: string | null;
  journalLegsPreview: ApprovalJournalLegPreview[];
  isMaker: boolean;
}

export interface TransferLimitDto {
  id: string;
  tenantId: string;
  currency: string;
  perTxLimitMinor: string;
  dailyLimitMinor: string;
  approvalThresholdMinor: string;
  minorUnitExponent: number;
  updatedByUserId: string;
  updatedAtMs: number;
}

function toApprovalDto(
  row: ApprovalRequestRow,
  extras?: {
    actorUserId?: string;
    makerName?: string | null;
    makerEmail?: string | null;
    checkerName?: string | null;
    checkerEmail?: string | null;
    counterparty?: string | null;
    rail?: string | null;
    journalLegsPreview?: ApprovalJournalLegPreview[];
  },
): ApprovalRequestDto {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    subjectVersion: row.subject_version,
    payloadHash: row.payload_hash,
    currency: row.currency,
    amountMinor: String(row.amount_minor),
    minorUnitExponent: row.minor_unit_exponent,
    makerUserId: row.maker_user_id,
    makerName: extras?.makerName ?? null,
    makerEmail: extras?.makerEmail ?? null,
    checkerUserId: row.checker_user_id,
    checkerName: extras?.checkerName ?? null,
    checkerEmail: extras?.checkerEmail ?? null,
    reason: row.reason,
    decisionNote: row.decision_note,
    policyVersion: row.policy_version,
    status: row.status,
    expiresAtMs: row.expires_at,
    decidedAtMs: row.decided_at,
    createdAtMs: row.created_at,
    counterparty: extras?.counterparty ?? null,
    rail: extras?.rail ?? (row.subject_type === "ledger_reversal" ? "ledger_reversal" : null),
    journalLegsPreview: extras?.journalLegsPreview ?? [],
    isMaker: extras?.actorUserId ? row.maker_user_id === extras.actorUserId : false,
  };
}

export function createFlatLimitPolicy(batch: DbBatchPort): ApprovalPolicy {
  return new FlatLimitApprovalPolicy({
    getLimitsForCurrency: (tenantId, currency) =>
      getTransferLimitRow(batch, tenantId, currency),
  });
}

export async function evaluateTransferPolicy(
  batch: DbBatchPort,
  ctx: PolicyEvaluationContext,
  policy?: ApprovalPolicy,
): Promise<PolicyDecision> {
  const activePolicy = policy ?? createFlatLimitPolicy(batch);
  return activePolicy.evaluate(ctx);
}

export async function listLimits(
  batch: DbBatchPort,
  actor: FintechActor,
): Promise<TransferLimitDto[]> {
  requirePermission(actor, "limit:read");
  const rows = await listTransferLimitRows(batch, actor.tenantId);
  return rows.map((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    currency: row.currency,
    perTxLimitMinor: String(row.per_tx_limit_minor),
    dailyLimitMinor: String(row.daily_limit_minor),
    approvalThresholdMinor: String(row.approval_threshold_minor),
    minorUnitExponent: getCurrencyMeta(row.currency).minorUnitExponent,
    updatedByUserId: row.updated_by_user_id,
    updatedAtMs: row.updated_at,
  }));
}

export async function upsertLimit(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  rawBody: unknown;
  correlationId: string;
  mfaEnforced?: boolean;
  nowMs?: number;
}): Promise<TransferLimitDto> {
  requirePermission(params.actor, "limit:manage");
  requireRecentAuth(params.actor, {
    maxAgeSeconds: 300,
    mfaEnforced: params.mfaEnforced,
    nowMs: params.nowMs,
  });

  const input = upsertTransferLimitSchema.parse(params.rawBody);
  const exp = getCurrencyMeta(input.currency).minorUnitExponent;
  const perTx = assertSafeBigInt(BigInt(input.perTxLimitMinor), "perTxLimitMinor");
  const daily = assertSafeBigInt(BigInt(input.dailyLimitMinor), "dailyLimitMinor");
  const threshold = assertSafeBigInt(
    BigInt(input.approvalThresholdMinor),
    "approvalThresholdMinor",
  );

  if (daily < perTx) {
    throw new AppError(
      "VALIDATION_ERROR",
      "dailyLimitMinor must be greater than or equal to perTxLimitMinor",
    );
  }
  if (threshold > perTx) {
    throw new AppError(
      "VALIDATION_ERROR",
      "approvalThresholdMinor must be less than or equal to perTxLimitMinor",
    );
  }

  const nowMs = params.nowMs ?? Date.now();
  const limitId = crypto.randomUUID();
  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "limit.upserted",
    entityType: "transfer_limit",
    entityId: input.currency,
    diffSummary: {
      currency: input.currency,
      perTxLimitMinor: perTx.toString(),
      dailyLimitMinor: daily.toString(),
      approvalThresholdMinor: threshold.toString(),
    },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  try {
    await params.batch.executeBatch([
      buildUpsertTransferLimitStatement({
        id: limitId,
        tenantId: params.actor.tenantId,
        currency: input.currency,
        perTxLimitMinor: perTx,
        dailyLimitMinor: daily,
        approvalThresholdMinor: threshold,
        updatedByUserId: params.actor.userId,
        nowMs,
      }),
      auditStmt,
    ]);
  } catch (err) {
    const mapped = classifyFintechDbError(err);
    throw new AppError(
      mapped.status === 422 ? "VALIDATION_ERROR" : "CONFLICT",
      mapped.message,
      { status: mapped.status, cause: err },
    );
  }

  const saved = await getTransferLimitRow(
    params.batch,
    params.actor.tenantId,
    input.currency,
  );
  if (!saved) {
    throw new AppError("INTERNAL_ERROR", "Limit could not be reloaded");
  }
  return {
    id: limitId,
    tenantId: saved.tenantId,
    currency: saved.currency,
    perTxLimitMinor: saved.perTxLimitMinor.toString(),
    dailyLimitMinor: saved.dailyLimitMinor.toString(),
    approvalThresholdMinor: saved.approvalThresholdMinor.toString(),
    minorUnitExponent: exp,
    updatedByUserId: params.actor.userId,
    updatedAtMs: nowMs,
  };
}

export async function listApprovals(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  page: PageParams;
  status?: ApprovalRequestStatus;
}): Promise<{ items: ApprovalRequestDto[]; nextCursor: string | null }> {
  // Read-only roles (e.g. VIEWER) may inspect approvals; mutations stay gated by transfer:approve.
  requirePermission(params.actor, "workspace:read");
  const rows = await listApprovalRequestRows({
    batch: params.batch,
    tenantId: params.actor.tenantId,
    status: params.status,
    cursor: params.page.cursor,
    limit: params.page.limit,
  });

  const hasMore = rows.length > params.page.limit;
  const pageRows = hasMore ? rows.slice(0, params.page.limit) : rows;
  const last = pageRows[pageRows.length - 1];

  const userIds = Array.from(
    new Set(
      pageRows
        .flatMap((r) => [r.maker_user_id, r.checker_user_id])
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const transferIds = pageRows
    .filter((r) => r.subject_type === "transfer")
    .map((r) => r.subject_id);
  const journalIds = pageRows
    .filter((r) => r.subject_type === "ledger_reversal")
    .map((r) => r.subject_id);

  const [users, transfers, journals] = await Promise.all([
    userIds.length > 0
      ? params.batch.queryAll<{ id: string; name: string; email: string }>(
          `SELECT "id", "name", "email" FROM "user" WHERE "id" IN (${userIds.map(() => "?").join(", ")})`,
          userIds,
        )
      : Promise.resolve([]),
    transferIds.length > 0
      ? params.batch.queryAll<{
          id: string;
          kind: string;
          source_wallet_id: string;
          destination_wallet_id: string | null;
          external_beneficiary_ref: string | null;
          currency: string;
          amount_minor: number;
          memo: string | null;
        }>(
          `SELECT "id", "kind", "source_wallet_id", "destination_wallet_id",
                  "external_beneficiary_ref", "currency", "amount_minor", "memo"
           FROM "transfers"
           WHERE "tenant_id" = ? AND "id" IN (${transferIds.map(() => "?").join(", ")})`,
          [params.actor.tenantId, ...transferIds],
        )
      : Promise.resolve([]),
    journalIds.length > 0
      ? params.batch.queryAll<{
          id: string;
          reference_type: string;
          reference_id: string;
          description: string;
        }>(
          `SELECT "id", "reference_type", "reference_id", "description"
           FROM "ledger_journals"
           WHERE "tenant_id" = ? AND "id" IN (${journalIds.map(() => "?").join(", ")})`,
          [params.actor.tenantId, ...journalIds],
        )
      : Promise.resolve([]),
  ]);

  const userMap = new Map(users.map((u) => [u.id, u]));
  const transferMap = new Map(transfers.map((t) => [t.id, t]));
  const journalMap = new Map(journals.map((j) => [j.id, j]));

  return {
    items: pageRows.map((row) => {
      const maker = userMap.get(row.maker_user_id);
      const checker = row.checker_user_id ? userMap.get(row.checker_user_id) : undefined;
      let counterparty: string | null = null;
      let rail: string | null = row.subject_type === "ledger_reversal" ? "ledger_reversal" : null;
      let journalLegsPreview: ApprovalJournalLegPreview[] = [];

      if (row.subject_type === "transfer") {
        const tr = transferMap.get(row.subject_id);
        if (tr) {
          rail = tr.kind;
          counterparty =
            tr.kind === "internal"
              ? tr.destination_wallet_id
              : tr.external_beneficiary_ref;
          journalLegsPreview = [
            {
              direction: "debit",
              accountLabel: `wallet:${tr.source_wallet_id.slice(0, 8)}:available`,
              amountMinor: String(tr.amount_minor),
              currency: tr.currency,
            },
            {
              direction: "credit",
              accountLabel: `wallet:${tr.source_wallet_id.slice(0, 8)}:held`,
              amountMinor: String(tr.amount_minor),
              currency: tr.currency,
            },
          ];
        }
      } else {
        const jrn = journalMap.get(row.subject_id);
        if (jrn) {
          counterparty = jrn.reference_id;
          journalLegsPreview = [
            {
              direction: "debit",
              accountLabel: `Reversal of journal ${jrn.id.slice(0, 8)}`,
              amountMinor: String(row.amount_minor),
              currency: row.currency,
            },
          ];
        }
      }

      return toApprovalDto(row, {
        actorUserId: params.actor.userId,
        makerName: maker?.name ?? null,
        makerEmail: maker?.email ?? null,
        checkerName: checker?.name ?? null,
        checkerEmail: checker?.email ?? null,
        counterparty,
        rail,
        journalLegsPreview,
      });
    }),
    nextCursor:
      hasMore && last
        ? encodeCursor({ ts: last.created_at, id: last.id })
        : null,
  };
}

export async function decideApproval(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  approvalId: string;
  rawBody: unknown;
  correlationId: string;
  /** Optional live subject loader to verify tamper invalidation against current DB row. */
  loadLiveSubjectPayload?: (
    row: ApprovalRequestRow,
  ) => Promise<ApprovalSubjectPayload | null>;
  /** Optional direct live payload hash loader (e.g., canonical transfers.payload_hash). */
  loadLiveSubjectHash?: (row: ApprovalRequestRow) => Promise<string | null>;
  mfaEnforced?: boolean;
  nowMs?: number;
}): Promise<ApprovalRequestDto> {
  requirePermission(params.actor, "transfer:approve");
  requireRecentAuth(params.actor, {
    maxAgeSeconds: 300,
    mfaEnforced: params.mfaEnforced,
    nowMs: params.nowMs,
  });

  const input = decideApprovalSchema.parse(params.rawBody);
  const nowMs = params.nowMs ?? Date.now();
  const existing = await getApprovalRequestById(
    params.batch,
    params.actor.tenantId,
    params.approvalId,
  );
  if (!existing) {
    throw new AppError("NOT_FOUND", "Approval request not found");
  }
  if (existing.status !== "pending") {
    throw new AppError(
      "CONFLICT",
      `Approval request is already ${existing.status}`,
    );
  }

  // Hard Separation-of-Duties check (also enforced in SQLite CHECK constraint).
  if (existing.maker_user_id === params.actor.userId) {
    const deniedAudit = await buildAuditInsertStatement({
      tenantId: params.actor.tenantId,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: "auth.denied",
      entityType: "approval_request",
      entityId: existing.id,
      diffSummary: { reason: "SELF_APPROVAL_FORBIDDEN" },
      correlationId: params.correlationId,
      createdAtMs: nowMs,
    });
    await params.batch.executeBatch([deniedAudit]);
    throw new AppError(
      "FORBIDDEN",
      "SELF_APPROVAL_FORBIDDEN: Maker cannot approve or reject their own request",
    );
  }

  if (existing.expires_at <= nowMs) {
    await params.batch.executeBatch([
      buildMarkApprovalStatusStatement({
        id: existing.id,
        tenantId: params.actor.tenantId,
        nextStatus: "expired",
        note: "APPROVAL_EXPIRED",
        nowMs,
      }),
    ]);
    throw new AppError("CONFLICT", "APPROVAL_EXPIRED: Approval request expired");
  }

  // Verify caller's expectedPayloadHash AND (when provided) live subject hash.
  if (
    !timingSafeEqualHex(
      existing.payload_hash,
      input.expectedPayloadHash.toLowerCase(),
    )
  ) {
    throw new AppError(
      "STALE_VERSION",
      "APPROVAL_PAYLOAD_MISMATCH: Expected payload hash does not match pending approval",
    );
  }

  if (params.loadLiveSubjectHash) {
    const liveHash = await params.loadLiveSubjectHash(existing);
    if (!liveHash) {
      await params.batch.executeBatch([
        buildMarkApprovalStatusStatement({
          id: existing.id,
          tenantId: params.actor.tenantId,
          nextStatus: "invalidated",
          note: "SUBJECT_NOT_FOUND",
          nowMs,
        }),
      ]);
      throw new AppError(
        "STALE_VERSION",
        "APPROVAL_PAYLOAD_MISMATCH: Underlying subject no longer exists",
      );
    }
    if (!timingSafeEqualHex(existing.payload_hash, liveHash.toLowerCase())) {
      const invalidateAudit = await buildAuditInsertStatement({
        tenantId: params.actor.tenantId,
        actorUserId: params.actor.userId,
        actorRole: params.actor.role,
        action: "approval.invalidated",
        entityType: "approval_request",
        entityId: existing.id,
        diffSummary: { reason: "LIVE_PAYLOAD_HASH_MISMATCH" },
        correlationId: params.correlationId,
        createdAtMs: nowMs,
      });
      await params.batch.executeBatch([
        buildMarkApprovalStatusStatement({
          id: existing.id,
          tenantId: params.actor.tenantId,
          nextStatus: "invalidated",
          note: "LIVE_PAYLOAD_HASH_MISMATCH",
          nowMs,
        }),
        invalidateAudit,
      ]);
      throw new AppError(
        "STALE_VERSION",
        "APPROVAL_PAYLOAD_MISMATCH: Underlying subject changed after approval request",
      );
    }
  } else if (params.loadLiveSubjectPayload) {
    const livePayload = await params.loadLiveSubjectPayload(existing);
    if (!livePayload) {
      await params.batch.executeBatch([
        buildMarkApprovalStatusStatement({
          id: existing.id,
          tenantId: params.actor.tenantId,
          nextStatus: "invalidated",
          note: "SUBJECT_NOT_FOUND",
          nowMs,
        }),
      ]);
      throw new AppError(
        "STALE_VERSION",
        "APPROVAL_PAYLOAD_MISMATCH: Underlying subject no longer exists",
      );
    }
    const liveHash = await computeApprovalPayloadHash(livePayload);
    if (!timingSafeEqualHex(existing.payload_hash, liveHash)) {
      const invalidateAudit = await buildAuditInsertStatement({
        tenantId: params.actor.tenantId,
        actorUserId: params.actor.userId,
        actorRole: params.actor.role,
        action: "approval.invalidated",
        entityType: "approval_request",
        entityId: existing.id,
        diffSummary: { reason: "LIVE_PAYLOAD_HASH_MISMATCH" },
        correlationId: params.correlationId,
        createdAtMs: nowMs,
      });
      await params.batch.executeBatch([
        buildMarkApprovalStatusStatement({
          id: existing.id,
          tenantId: params.actor.tenantId,
          nextStatus: "invalidated",
          note: "LIVE_PAYLOAD_HASH_MISMATCH",
          nowMs,
        }),
        invalidateAudit,
      ]);
      throw new AppError(
        "STALE_VERSION",
        "APPROVAL_PAYLOAD_MISMATCH: Underlying subject changed after approval request",
      );
    }
  }

  const nextStatus = input.decision === "approve" ? "approved" : "rejected";
  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: nextStatus === "approved" ? "approval.approved" : "approval.rejected",
    entityType: "approval_request",
    entityId: existing.id,
    diffSummary: {
      subjectType: existing.subject_type,
      subjectId: existing.subject_id,
      decision: nextStatus,
      payloadHashPrefix: existing.payload_hash.slice(0, 12),
    },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  const results = await params.batch.executeBatch([
    buildDecideApprovalStatement({
      id: existing.id,
      tenantId: params.actor.tenantId,
      decision: nextStatus,
      expectedPayloadHash: existing.payload_hash,
      checkerUserId: params.actor.userId,
      note: input.note ?? null,
      nowMs,
    }),
    auditStmt,
  ]);

  if ((results[0]?.changes ?? 0) !== 1) {
    throw new AppError(
      "CONFLICT",
      "Approval request was already decided or invalidated concurrently",
    );
  }

  const updated = await getApprovalRequestById(
    params.batch,
    params.actor.tenantId,
    existing.id,
  );
  if (!updated) {
    throw new AppError("INTERNAL_ERROR", "Updated approval row not found");
  }
  return toApprovalDto(updated, { actorUserId: params.actor.userId });
}

export {
  buildCreateApprovalRequestStatement,
  buildInvalidatePendingApprovalsStatement,
};
