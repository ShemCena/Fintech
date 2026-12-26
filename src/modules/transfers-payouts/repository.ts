import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import type { TransferKind, TransferStatus } from "@/db/schema/transfers";
import type { CurrencyCode, MinorUnitExponent } from "@/lib/money";

export interface TransferRow {
  id: string;
  tenant_id: string;
  kind: TransferKind;
  status: TransferStatus;
  source_wallet_id: string;
  source_available_account_id: string;
  source_held_account_id: string;
  destination_wallet_id: string | null;
  destination_account_id: string | null;
  external_beneficiary_ref: string | null;
  amount_minor: number;
  currency: CurrencyCode;
  minor_unit_exponent: MinorUnitExponent;
  payload_hash: string;
  idempotency_key: string;
  requires_approval: number;
  maker_user_id: string;
  approval_id: string | null;
  approved_payload_hash: string | null;
  hold_id: string | null;
  hold_journal_id: string | null;
  settlement_journal_id: string | null;
  release_journal_id: string | null;
  provider_name: string | null;
  provider_transfer_ref: string | null;
  provider_settlement_ref: string | null;
  failure_code: string | null;
  failure_reason: string | null;
  memo: string | null;
  version: number;
  aggregate_version: number;
  authorized_at: number | null;
  dispatched_at: number | null;
  settled_at: number | null;
  failed_at: number | null;
  cancelled_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface TransferEventRow {
  id: string;
  tenant_id: string;
  transfer_id: string;
  from_status: TransferStatus | null;
  to_status: TransferStatus;
  aggregate_version: number;
  actor_type: "user" | "system" | "provider_webhook";
  actor_id: string | null;
  reason: string | null;
  journal_id: string | null;
  correlation_id: string;
  occurred_at: number;
}

export async function findTransferById(
  port: DbBatchPort,
  tenantId: string,
  transferId: string,
): Promise<TransferRow | null> {
  return port.queryFirst<TransferRow>(
    `SELECT * FROM "transfers" WHERE "id" = ? AND "tenant_id" = ?`,
    [transferId, tenantId],
  );
}

export async function findTransferByIdempotencyKey(
  port: DbBatchPort,
  tenantId: string,
  idempotencyKey: string,
): Promise<TransferRow | null> {
  return port.queryFirst<TransferRow>(
    `SELECT * FROM "transfers" WHERE "tenant_id" = ? AND "idempotency_key" = ?`,
    [tenantId, idempotencyKey],
  );
}

export async function listTransferEvents(
  port: DbBatchPort,
  tenantId: string,
  transferId: string,
): Promise<TransferEventRow[]> {
  return port.queryAll<TransferEventRow>(
    `SELECT * FROM "transfer_events"
     WHERE "tenant_id" = ? AND "transfer_id" = ?
     ORDER BY "aggregate_version" ASC`,
    [tenantId, transferId],
  );
}

export async function listTransfersCursor(
  port: DbBatchPort,
  params: {
    tenantId: string;
    status?: TransferStatus;
    kind?: TransferKind;
    currency?: CurrencyCode;
    accountId?: string;
    q?: string;
    limit: number;
    cursorCreatedAt?: number;
    cursorId?: string;
  },
): Promise<TransferRow[]> {
  const safeLimit = Math.min(Math.max(1, params.limit), 100);
  const where: string[] = [`"tenant_id" = ?`];
  const args: (string | number)[] = [params.tenantId];

  if (params.status) {
    where.push(`"status" = ?`);
    args.push(params.status);
  }
  if (params.kind) {
    where.push(`"kind" = ?`);
    args.push(params.kind);
  }
  if (params.currency) {
    where.push(`"currency" = ?`);
    args.push(params.currency.toUpperCase());
  }
  if (params.accountId) {
    where.push(
      `("source_wallet_id" IN (SELECT "id" FROM "wallets" WHERE "tenant_id" = ? AND "fintech_account_id" = ?)
        OR "destination_wallet_id" IN (SELECT "id" FROM "wallets" WHERE "tenant_id" = ? AND "fintech_account_id" = ?))`,
    );
    args.push(params.tenantId, params.accountId, params.tenantId, params.accountId);
  }
  if (params.q && params.q.trim().length > 0) {
    const escaped = params.q.trim().replace(/[\\%_]/g, "\\$&");
    const like = `%${escaped}%`;
    where.push(
      `("id" LIKE ? ESCAPE '\\'
        OR COALESCE("memo", '') LIKE ? ESCAPE '\\'
        OR COALESCE("external_beneficiary_ref", '') LIKE ? ESCAPE '\\'
        OR COALESCE("provider_transfer_ref", '') LIKE ? ESCAPE '\\'
        OR "status" LIKE ? ESCAPE '\\'
        OR "currency" LIKE ? ESCAPE '\\')`,
    );
    args.push(like, like, like, like, like, like);
  }
  if (params.cursorCreatedAt !== undefined && params.cursorId) {
    where.push(`("created_at" < ? OR ("created_at" = ? AND "id" < ?))`);
    args.push(params.cursorCreatedAt, params.cursorCreatedAt, params.cursorId);
  }
  args.push(safeLimit + 1);

  return port.queryAll<TransferRow>(
    `SELECT * FROM "transfers"
     WHERE ${where.join(" AND ")}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT ?`,
    args,
  );
}

export function buildTransferEventStatement(params: {
  tenantId: string;
  transferId: string;
  fromStatus: TransferStatus | null;
  toStatus: TransferStatus;
  aggregateVersion: number;
  actorType: "user" | "system" | "provider_webhook";
  actorId?: string | null;
  reason?: string | null;
  journalId?: string | null;
  correlationId: string;
  nowMs?: number;
}): BatchableStatement {
  return {
    sql: `INSERT INTO "transfer_events" (
            "id", "tenant_id", "transfer_id", "from_status", "to_status",
            "aggregate_version", "actor_type", "actor_id", "reason",
            "journal_id", "correlation_id", "occurred_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      crypto.randomUUID(),
      params.tenantId,
      params.transferId,
      params.fromStatus,
      params.toStatus,
      params.aggregateVersion,
      params.actorType,
      params.actorId ?? null,
      params.reason ?? null,
      params.journalId ?? null,
      params.correlationId,
      params.nowMs ?? Date.now(),
    ],
  };
}
