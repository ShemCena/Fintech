import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { DbBatchPort } from "@/db/batch";
import { fromDbInt } from "@/lib/codecs";
import { isUniqueConstraintError } from "@/lib/db-errors";
import { getCurrencyMeta, type CurrencyCode } from "@/lib/money";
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
  buildCreateWalletWithLedgerStatements,
  buildInsertAccountStatement,
  buildUpdateAccountStatusStatement,
  buildUpdateWalletStatusStatement,
  findAccountById,
  findWalletById,
  listAccounts,
  listWallets,
  type FintechAccountRecord,
  type FintechAccountStatus,
  type WalletRecord,
  type WalletStatus,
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

export const createAccountSchema = z.strictObject({
  displayName: z.string().trim().min(2).max(160),
  crmTenantId: z.string().uuid().nullable().optional(),
  crmCompanyId: z.string().uuid().nullable().optional(),
  crmDealId: z.string().uuid().nullable().optional(),
  primaryCurrency: z.enum(["USD", "EUR", "GBP"]).optional().default("USD"),
});

export const updateAccountStatusSchema = z.strictObject({
  status: z.enum(["pending", "active", "frozen", "closed"]),
  reasonCode: z
    .enum([
      "kyc_approved",
      "manual_hold",
      "compliance_review",
      "user_requested_close",
      "reinstated",
      "sandbox_simulation",
    ])
    .default("sandbox_simulation"),
});

export const createWalletSchema = z.strictObject({
  fintechAccountId: z.string().uuid(),
  currency: z.enum(["USD", "EUR", "GBP"]),
});

export const updateWalletStatusSchema = z.strictObject({
  status: z.enum(["active", "frozen", "closed"]),
});

const ALLOWED_ACCOUNT_TRANSITIONS: Record<
  FintechAccountStatus,
  ReadonlySet<FintechAccountStatus>
> = {
  pending: new Set(["active", "frozen", "closed"]),
  active: new Set(["frozen", "closed"]),
  frozen: new Set(["active", "closed"]),
  closed: new Set([]),
};

export interface WalletDto {
  id: string;
  tenantId: string;
  fintechAccountId: string;
  currency: CurrencyCode;
  minorUnitExponent: 0 | 2 | 3;
  status: WalletStatus;
  availableBalanceMinor: string;
  heldBalanceMinor: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface FintechAccountDto {
  id: string;
  tenantId: string;
  crmTenantId: string | null;
  crmCompanyId: string | null;
  crmDealId: string | null;
  displayName: string;
  status: FintechAccountStatus;
  kycStatus: string;
  kycTier: string;
  aggregateVersion: number;
  createdAtMs: number;
  updatedAtMs: number;
  wallets?: WalletDto[];
}

function toWalletDto(w: WalletRecord): WalletDto {
  const avail = fromDbInt(w.availableBalanceMinor, "available_balance_minor");
  const held = fromDbInt(w.heldBalanceMinor, "held_balance_minor");
  return {
    id: w.id,
    tenantId: w.tenantId,
    fintechAccountId: w.fintechAccountId,
    currency: w.currency,
    minorUnitExponent: w.minorUnitExponent,
    status: w.status,
    availableBalanceMinor: avail.toString(),
    heldBalanceMinor: held.toString(),
    createdAtMs: w.createdAtMs,
    updatedAtMs: w.updatedAtMs,
  };
}

function toAccountDto(
  a: FintechAccountRecord,
  wallets?: WalletRecord[],
): FintechAccountDto {
  return {
    id: a.id,
    tenantId: a.tenantId,
    crmTenantId: a.crmTenantId,
    crmCompanyId: a.crmCompanyId,
    crmDealId: a.crmDealId,
    displayName: a.displayName,
    status: a.status,
    kycStatus: a.kycStatus,
    kycTier: a.kycTier,
    aggregateVersion: a.aggregateVersion,
    createdAtMs: a.createdAtMs,
    updatedAtMs: a.updatedAtMs,
    ...(wallets ? { wallets: wallets.map(toWalletDto) } : {}),
  };
}

export async function createAccount(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  input: z.infer<typeof createAccountSchema>;
  idempotencyKey: string;
  correlationId: string;
}): Promise<{ data: FintechAccountDto; replayed: boolean; status: number }> {
  const idem = await lookupIdempotencyKey({
    batch: params.batch,
    tenantId: params.actor.tenantId,
    operation: "accounts.create",
    idempotencyKey: params.idempotencyKey,
    requestPayload: params.input,
  });
  if (idem.kind === "replay") {
    return {
      data: idem.body as unknown as FintechAccountDto,
      replayed: true,
      status: idem.status,
    };
  }

  const nowMs = Date.now();
  const accountId = crypto.randomUUID();
  const walletId = crypto.randomUUID();
  const meta = getCurrencyMeta(params.input.primaryCurrency);
  const crmTenantId = params.input.crmTenantId ?? null;
  const crmCompanyId = params.input.crmCompanyId ?? null;
  const crmDealId = params.input.crmDealId ?? null;

  const accountDto: FintechAccountDto = {
    id: accountId,
    tenantId: params.actor.tenantId,
    crmTenantId,
    crmCompanyId,
    crmDealId,
    displayName: params.input.displayName,
    status: "pending",
    kycStatus: "not_started",
    kycTier: "none",
    aggregateVersion: 1,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    wallets: [
      {
        id: walletId,
        tenantId: params.actor.tenantId,
        fintechAccountId: accountId,
        currency: meta.code,
        minorUnitExponent: meta.minorUnitExponent,
        status: "active",
        availableBalanceMinor: "0",
        heldBalanceMinor: "0",
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      },
    ],
  };

  const outboxStmts =
    crmTenantId !== null
      ? buildOutboxEnqueueStatements({
          eventId: makeEventId(),
          tenantId: params.actor.tenantId,
          destination: "crm",
          eventType: "fintech.account.created",
          aggregateType: "fintech_account",
          aggregateId: accountId,
          aggregateVersion: 1,
          correlationId: params.correlationId,
          nowMs,
          payloadJson: JSON.stringify({
            event_id: makeEventId(),
            event_type: "fintech.account.created",
            schema_version: "1",
            occurred_at: new Date(nowMs).toISOString(),
            source: "fintech",
            tenant_id: params.actor.tenantId,
            crm_tenant_id: crmTenantId,
            aggregate_type: "fintech_account",
            aggregate_id: accountId,
            aggregate_version: 1,
            correlation_id: params.correlationId,
            data: {
              fintech_account_id: accountId,
              crm_company_id: crmCompanyId,
              crm_deal_id: crmDealId,
              external_source: "fintech",
              status: "pending",
              primary_currency: meta.code,
              minor_unit_exponent: meta.minorUnitExponent,
              opened_at: null,
            },
          }),
        })
      : [];

  // Ensure event_id matches outbox row id cleanly when emitting outbox.
  if (outboxStmts.length === 2) {
    const evtId = outboxStmts[1]!.params[0] as string;
    const payload = JSON.parse(outboxStmts[1]!.params[7] as string) as Record<
      string,
      unknown
    >;
    payload.event_id = evtId;
    outboxStmts[1]!.params[7] = JSON.stringify(payload);
  }

  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "account.created",
    entityType: "fintech_account",
    entityId: accountId,
    diffSummary: {
      displayName: params.input.displayName,
      primaryCurrency: meta.code,
      hasCrmLink: crmTenantId !== null,
    },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  const idemStmt = buildIdempotencyInsertStatement({
    tenantId: params.actor.tenantId,
    operation: "accounts.create",
    idempotencyKey: params.idempotencyKey,
    requestHash: idem.requestHash,
    responseStatus: 201,
    responseBody: accountDto as unknown as Record<string, unknown>,
    nowMs,
  });

  try {
    await params.batch.executeBatch([
      buildInsertAccountStatement({
        id: accountId,
        tenantId: params.actor.tenantId,
        crmTenantId,
        crmCompanyId,
        crmDealId,
        displayName: params.input.displayName,
        status: "pending",
        nowMs,
      }),
      ...buildCreateWalletWithLedgerStatements({
        walletId,
        tenantId: params.actor.tenantId,
        fintechAccountId: accountId,
        currency: meta.code,
        minorUnitExponent: meta.minorUnitExponent,
        availableLedgerAccountId: crypto.randomUUID(),
        heldLedgerAccountId: crypto.randomUUID(),
        nowMs,
      }),
      ...outboxStmts,
      auditStmt,
      idemStmt,
    ]);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new AppError(
        "CONFLICT",
        "Account already exists for this CRM deal or idempotency key.",
        { cause: err },
      );
    }
    throw err;
  }

  return { data: accountDto, replayed: false, status: 201 };
}

export async function getAccountWithWallets(
  batch: DbBatchPort,
  tenantId: string,
  accountId: string,
): Promise<FintechAccountDto> {
  const account = await findAccountById(batch, tenantId, accountId);
  if (!account) {
    throw new AppError("NOT_FOUND", "Account not found.");
  }
  const wallets = await listWallets(batch, tenantId, accountId);
  return toAccountDto(account, wallets);
}

export async function listAccountsPage(params: {
  batch: DbBatchPort;
  tenantId: string;
  page: PageParams;
  q?: string;
  status?: FintechAccountStatus;
  kycStatus?:
    | "not_started"
    | "draft"
    | "submitted"
    | "under_review"
    | "approved"
    | "action_required"
    | "rejected";
}): Promise<{ items: FintechAccountDto[]; nextCursor: string | null }> {
  const rows = await listAccounts(
    params.batch,
    params.tenantId,
    params.page.limit,
    params.page.cursor,
    { q: params.q, status: params.status, kycStatus: params.kycStatus },
  );
  const hasMore = rows.length > params.page.limit;
  const slice = hasMore ? rows.slice(0, params.page.limit) : rows;
  const last = slice.at(-1);
  return {
    items: slice.map((a) => toAccountDto(a)),
    nextCursor: hasMore && last ? encodeCursor({ ts: last.createdAtMs, id: last.id }) : null,
  };
}

export async function updateAccountStatus(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  accountId: string;
  input: z.infer<typeof updateAccountStatusSchema>;
  correlationId: string;
}): Promise<FintechAccountDto> {
  const current = await findAccountById(
    params.batch,
    params.actor.tenantId,
    params.accountId,
  );
  if (!current) {
    throw new AppError("NOT_FOUND", "Account not found.");
  }
  if (current.status === params.input.status) {
    return getAccountWithWallets(params.batch, params.actor.tenantId, params.accountId);
  }
  if (!ALLOWED_ACCOUNT_TRANSITIONS[current.status].has(params.input.status)) {
    throw new AppError(
      "INVALID_TRANSITION",
      `Cannot transition account from '${current.status}' to '${params.input.status}'.`,
    );
  }

  const nowMs = Date.now();
  const nextVersion = current.aggregateVersion + 1;
  const outboxStmts =
    current.crmTenantId && current.crmCompanyId
      ? (() => {
          const eventId = makeEventId();
          return buildOutboxEnqueueStatements({
            eventId,
            tenantId: params.actor.tenantId,
            destination: "crm",
            eventType: "fintech.account.status_changed",
            aggregateType: "fintech_account",
            aggregateId: current.id,
            aggregateVersion: nextVersion,
            correlationId: params.correlationId,
            nowMs,
            payloadJson: JSON.stringify({
              event_id: eventId,
              event_type: "fintech.account.status_changed",
              schema_version: "1",
              occurred_at: new Date(nowMs).toISOString(),
              source: "fintech",
              tenant_id: params.actor.tenantId,
              crm_tenant_id: current.crmTenantId,
              aggregate_type: "fintech_account",
              aggregate_id: current.id,
              aggregate_version: nextVersion,
              correlation_id: params.correlationId,
              data: {
                fintech_account_id: current.id,
                crm_company_id: current.crmCompanyId,
                previous_status: current.status,
                status: params.input.status,
                reason_code: params.input.reasonCode,
                changed_at: new Date(nowMs).toISOString(),
              },
            }),
          });
        })()
      : [];

  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "account.status_changed",
    entityType: "fintech_account",
    entityId: current.id,
    diffSummary: {
      previousStatus: current.status,
      status: params.input.status,
      reasonCode: params.input.reasonCode,
    },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  await params.batch.executeBatch([
    buildUpdateAccountStatusStatement({
      tenantId: params.actor.tenantId,
      accountId: current.id,
      previousVersion: current.aggregateVersion,
      nextStatus: params.input.status,
      nowMs,
    }),
    ...outboxStmts,
    auditStmt,
  ]);

  return getAccountWithWallets(params.batch, params.actor.tenantId, current.id);
}

export async function createWallet(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  input: z.infer<typeof createWalletSchema>;
  idempotencyKey: string;
  correlationId: string;
}): Promise<{ data: WalletDto; replayed: boolean; status: number }> {
  const idem = await lookupIdempotencyKey({
    batch: params.batch,
    tenantId: params.actor.tenantId,
    operation: "wallets.create",
    idempotencyKey: params.idempotencyKey,
    requestPayload: params.input,
  });
  if (idem.kind === "replay") {
    return {
      data: idem.body as unknown as WalletDto,
      replayed: true,
      status: idem.status,
    };
  }

  const account = await findAccountById(
    params.batch,
    params.actor.tenantId,
    params.input.fintechAccountId,
  );
  if (!account) {
    throw new AppError("NOT_FOUND", "Account not found.");
  }

  const nowMs = Date.now();
  const walletId = crypto.randomUUID();
  const meta = getCurrencyMeta(params.input.currency);
  const dto: WalletDto = {
    id: walletId,
    tenantId: params.actor.tenantId,
    fintechAccountId: account.id,
    currency: meta.code,
    minorUnitExponent: meta.minorUnitExponent,
    status: "active",
    availableBalanceMinor: "0",
    heldBalanceMinor: "0",
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };

  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "wallet.created",
    entityType: "wallet",
    entityId: walletId,
    diffSummary: { fintechAccountId: account.id, currency: meta.code },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  const idemStmt = buildIdempotencyInsertStatement({
    tenantId: params.actor.tenantId,
    operation: "wallets.create",
    idempotencyKey: params.idempotencyKey,
    requestHash: idem.requestHash,
    responseStatus: 201,
    responseBody: dto as unknown as Record<string, unknown>,
    nowMs,
  });

  try {
    await params.batch.executeBatch([
      ...buildCreateWalletWithLedgerStatements({
        walletId,
        tenantId: params.actor.tenantId,
        fintechAccountId: account.id,
        currency: meta.code,
        minorUnitExponent: meta.minorUnitExponent,
        availableLedgerAccountId: crypto.randomUUID(),
        heldLedgerAccountId: crypto.randomUUID(),
        nowMs,
      }),
      auditStmt,
      idemStmt,
    ]);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new AppError(
        "CONFLICT",
        `Wallet for currency ${meta.code} already exists on this account.`,
        { cause: err },
      );
    }
    throw err;
  }

  return { data: dto, replayed: false, status: 201 };
}

export async function getWallet(
  batch: DbBatchPort,
  tenantId: string,
  walletId: string,
): Promise<WalletDto> {
  const row = await findWalletById(batch, tenantId, walletId);
  if (!row) {
    throw new AppError("NOT_FOUND", "Wallet not found.");
  }
  return toWalletDto(row);
}

export async function listWalletsDto(
  batch: DbBatchPort,
  tenantId: string,
  fintechAccountId?: string,
): Promise<WalletDto[]> {
  const rows = await listWallets(batch, tenantId, fintechAccountId);
  return rows.map(toWalletDto);
}

export async function updateWalletStatus(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  walletId: string;
  input: z.infer<typeof updateWalletStatusSchema>;
  correlationId: string;
}): Promise<WalletDto> {
  const current = await findWalletById(
    params.batch,
    params.actor.tenantId,
    params.walletId,
  );
  if (!current) {
    throw new AppError("NOT_FOUND", "Wallet not found.");
  }
  const nowMs = Date.now();
  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "wallet.status_changed",
    entityType: "wallet",
    entityId: current.id,
    diffSummary: { previousStatus: current.status, status: params.input.status },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  await params.batch.executeBatch([
    buildUpdateWalletStatusStatement({
      tenantId: params.actor.tenantId,
      walletId: current.id,
      status: params.input.status,
      nowMs,
    }),
    auditStmt,
  ]);
  return getWallet(params.batch, params.actor.tenantId, current.id);
}
