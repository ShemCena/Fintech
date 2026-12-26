// Append-only audit log writer (SPEC-SEC-02 §4 & FD-001/FD-002).
// Redacts all PII/PAN/CVV/bank-credential/token values before persistence.

import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { hashIp } from "@/lib/crypto";
import { redactAuditDiff, redactStringValue } from "@/lib/redactor";
import type { FintechRole } from "@/modules/auth-rbac";
import {
  encodeCursor,
  getEnv,
  type PageParams,
} from "@/modules/core-runtime";

export interface AuditEntryInput {
  id?: string;
  tenantId: string;
  actorUserId?: string | null;
  actorRole?: FintechRole | null;
  actorApiKeyId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  diffSummary?: Record<string, unknown> | null;
  correlationId: string;
  ip?: string | null;
  userAgent?: string | null;
  createdAtMs?: number;
}

export interface AuditFeedRow {
  id: string;
  tenantId: string;
  actorUserId: string | null;
  actorRole: FintechRole | null;
  actorApiKeyId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  diffSummary: Record<string, unknown>;
  correlationId: string;
  createdAtMs: number;
}

/**
 * Builds an append-only `audit_logs` INSERT statement with redacted diff_summary
 * so callers embed it directly inside their domain `db.batch([...])`.
 */
export async function buildAuditInsertStatement(
  input: AuditEntryInput,
  ipSalt?: string,
): Promise<BatchableStatement> {
  const id = input.id ?? crypto.randomUUID();
  const createdAtMs = input.createdAtMs ?? Date.now();
  const sanitizedDiff = redactAuditDiff(input.diffSummary);
  const salt = ipSalt ?? (input.ip ? getEnv().AUDIT_IP_SALT : "");
  const ipHash = input.ip ? await hashIp(input.ip, salt) : null;
  const userAgent = input.userAgent
    ? redactStringValue(input.userAgent).slice(0, 256)
    : null;

  return {
    sql: `INSERT INTO "audit_logs" (
            "id", "tenant_id", "actor_user_id", "actor_role", "actor_api_key_id",
            "action", "entity_type", "entity_id", "diff_summary",
            "correlation_id", "ip_hash", "user_agent", "created_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      id,
      input.tenantId,
      input.actorUserId ?? null,
      input.actorRole ?? null,
      input.actorApiKeyId ?? null,
      input.action,
      input.entityType,
      input.entityId,
      JSON.stringify(sanitizedDiff),
      input.correlationId,
      ipHash,
      userAgent,
      createdAtMs,
    ],
  };
}

export async function recordAuditEvent(
  batch: DbBatchPort,
  input: AuditEntryInput,
  ipSalt?: string,
): Promise<void> {
  const stmt = await buildAuditInsertStatement(input, ipSalt);
  await batch.executeBatch([stmt]);
}

export async function listAuditFeed(params: {
  batch: DbBatchPort;
  tenantId: string;
  page: PageParams;
  entityType?: string;
  entityId?: string;
  accountId?: string;
}): Promise<{ items: AuditFeedRow[]; nextCursor: string | null }> {
  const clauses: string[] = [`"tenant_id" = ?`];
  const values: (string | number | null)[] = [params.tenantId];

  if (params.entityType) {
    clauses.push(`"entity_type" = ?`);
    values.push(params.entityType);
  }
  if (params.entityId) {
    clauses.push(`"entity_id" = ?`);
    values.push(params.entityId);
  }
  if (params.accountId) {
    clauses.push(
      `("entity_id" = ?
        OR "entity_id" IN (SELECT "id" FROM "wallets" WHERE "tenant_id" = ? AND "fintech_account_id" = ?)
        OR "entity_id" IN (SELECT "id" FROM "kyb_applications" WHERE "tenant_id" = ? AND "fintech_account_id" = ?)
        OR "entity_id" IN (
          SELECT "id" FROM "transfers"
          WHERE "tenant_id" = ?
            AND ("source_wallet_id" IN (SELECT "id" FROM "wallets" WHERE "tenant_id" = ? AND "fintech_account_id" = ?)
              OR "destination_wallet_id" IN (SELECT "id" FROM "wallets" WHERE "tenant_id" = ? AND "fintech_account_id" = ?))
        ))`,
    );
    values.push(
      params.accountId,
      params.tenantId,
      params.accountId,
      params.tenantId,
      params.accountId,
      params.tenantId,
      params.tenantId,
      params.accountId,
      params.tenantId,
      params.accountId,
    );
  }

  if (params.page.cursor) {
    const { ts, id } = params.page.cursor;
    clauses.push(`("created_at" < ? OR ("created_at" = ? AND "id" < ?))`);
    values.push(ts, ts, id);
  }

  const limitPlusOne = Math.min(Math.max(params.page.limit, 1), 100) + 1;
  values.push(limitPlusOne);

  const rows = await params.batch.queryAll<{
    id: string;
    tenant_id: string;
    actor_user_id: string | null;
    actor_role: FintechRole | null;
    actor_api_key_id: string | null;
    action: string;
    entity_type: string;
    entity_id: string;
    diff_summary: string;
    correlation_id: string;
    created_at: number;
  }>(
    `SELECT "id", "tenant_id", "actor_user_id", "actor_role", "actor_api_key_id",
            "action", "entity_type", "entity_id", "diff_summary",
            "correlation_id", "created_at"
     FROM "audit_logs"
     WHERE ${clauses.join(" AND ")}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT ?`,
    values,
  );

  const hasMore = rows.length > limitPlusOne - 1;
  const pageRows = hasMore ? rows.slice(0, limitPlusOne - 1) : rows;
  const items: AuditFeedRow[] = pageRows.map((row) => {
    let diffSummary: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.diff_summary);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        diffSummary = parsed as Record<string, unknown>;
      }
    } catch {
      diffSummary = {};
    }
    return {
      id: row.id,
      tenantId: row.tenant_id,
      actorUserId: row.actor_user_id,
      actorRole: row.actor_role,
      actorApiKeyId: row.actor_api_key_id,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      diffSummary,
      correlationId: row.correlation_id,
      createdAtMs: row.created_at,
    };
  });

  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({ ts: last.createdAtMs, id: last.id })
      : null;

  return { items, nextCursor };
}
