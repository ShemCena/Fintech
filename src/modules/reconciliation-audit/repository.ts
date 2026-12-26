import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { toSafeDbInt } from "@/lib/codecs";
import type { CurrencyCode } from "@/lib/money";

export type ReconLevel = "L1_ledger" | "L2_projection" | "L3_external";
export type ReconRunStatus = "running" | "clean" | "exceptions_found" | "failed";
export type ReconSeverity = "critical" | "high" | "medium" | "low";
export type ReconExceptionStatus =
  | "open"
  | "investigating"
  | "resolved"
  | "waived";

export type ReconExceptionCode =
  | "UNSEALED_JOURNAL"
  | "UNBALANCED_JOURNAL"
  | "ENTRY_COUNT_INVALID"
  | "MIXED_CURRENCY_JOURNAL"
  | "ORPHAN_SEAL"
  | "DUPLICATE_REVERSAL"
  | "BALANCE_PROJECTION_DRIFT"
  | "HOLD_PROJECTION_DRIFT"
  | "STALE_ACTIVE_HOLD"
  | "STUCK_IN_FLIGHT_TRANSFER"
  | "EXTERNAL_MISSING_INTERNAL"
  | "INTERNAL_MISSING_EXTERNAL"
  | "EXTERNAL_AMOUNT_MISMATCH"
  | "EXTERNAL_STATUS_MISMATCH";

export interface ReconciliationRunRow {
  id: string;
  tenant_id: string;
  level: ReconLevel;
  status: ReconRunStatus;
  triggered_by: string;
  window_start: number | null;
  window_end: number | null;
  checked_count: number;
  exception_count: number;
  error_summary: string | null;
  correlation_id: string;
  started_at: number;
  completed_at: number | null;
}

export interface ReconciliationExceptionRow {
  id: string;
  tenant_id: string;
  run_id: string;
  level: ReconLevel;
  code: ReconExceptionCode;
  severity: ReconSeverity;
  entity_type: string;
  entity_id: string;
  currency: CurrencyCode | null;
  expected_minor: number | null;
  actual_minor: number | null;
  delta_minor: number | null;
  fingerprint: string;
  details_json: string;
  status: ReconExceptionStatus;
  assigned_user_id: string | null;
  resolution_note: string | null;
  resolution_journal_id: string | null;
  resolved_by_user_id: string | null;
  first_detected_at: number;
  last_detected_at: number;
  resolved_at: number | null;
}

export interface DetectedExceptionDraft {
  level: ReconLevel;
  code: ReconExceptionCode;
  severity: ReconSeverity;
  entityType: string;
  entityId: string;
  currency?: CurrencyCode | null;
  expectedMinor?: bigint | null;
  actualMinor?: bigint | null;
  deltaMinor?: bigint | null;
  details?: Record<string, unknown>;
}

export async function computeExceptionFingerprint(params: {
  tenantId: string;
  level: ReconLevel;
  code: ReconExceptionCode;
  entityType: string;
  entityId: string;
}): Promise<string> {
  const canonical = [
    params.tenantId,
    params.level,
    params.code,
    params.entityType,
    params.entityId,
  ].join("|");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function findRunById(
  port: DbBatchPort,
  tenantId: string,
  runId: string,
): Promise<ReconciliationRunRow | null> {
  return port.queryFirst<ReconciliationRunRow>(
    `SELECT * FROM "reconciliation_runs" WHERE "id" = ? AND "tenant_id" = ?`,
    [runId, tenantId],
  );
}

export async function listRuns(
  port: DbBatchPort,
  params: { tenantId: string; level?: ReconLevel; limit: number },
): Promise<ReconciliationRunRow[]> {
  const safeLimit = Math.min(Math.max(1, params.limit), 100);
  if (params.level) {
    return port.queryAll<ReconciliationRunRow>(
      `SELECT * FROM "reconciliation_runs"
       WHERE "tenant_id" = ? AND "level" = ?
       ORDER BY "started_at" DESC
       LIMIT ?`,
      [params.tenantId, params.level, safeLimit],
    );
  }
  return port.queryAll<ReconciliationRunRow>(
    `SELECT * FROM "reconciliation_runs"
     WHERE "tenant_id" = ?
     ORDER BY "started_at" DESC
     LIMIT ?`,
    [params.tenantId, safeLimit],
  );
}

export async function findExceptionById(
  port: DbBatchPort,
  tenantId: string,
  exceptionId: string,
): Promise<ReconciliationExceptionRow | null> {
  return port.queryFirst<ReconciliationExceptionRow>(
    `SELECT * FROM "reconciliation_exceptions" WHERE "id" = ? AND "tenant_id" = ?`,
    [exceptionId, tenantId],
  );
}

export async function findOpenExceptionByFingerprint(
  port: DbBatchPort,
  tenantId: string,
  fingerprint: string,
): Promise<ReconciliationExceptionRow | null> {
  return port.queryFirst<ReconciliationExceptionRow>(
    `SELECT * FROM "reconciliation_exceptions"
     WHERE "tenant_id" = ? AND "fingerprint" = ?
       AND "status" IN ('open','investigating')`,
    [tenantId, fingerprint],
  );
}

export async function listExceptions(
  port: DbBatchPort,
  params: {
    tenantId: string;
    status?: ReconExceptionStatus;
    severity?: ReconSeverity;
    level?: ReconLevel;
    q?: string;
    limit: number;
  },
): Promise<ReconciliationExceptionRow[]> {
  const where: string[] = [`"tenant_id" = ?`];
  const args: (string | number)[] = [params.tenantId];
  if (params.status) {
    where.push(`"status" = ?`);
    args.push(params.status);
  }
  if (params.severity) {
    where.push(`"severity" = ?`);
    args.push(params.severity);
  }
  if (params.level) {
    where.push(`"level" = ?`);
    args.push(params.level);
  }
  if (params.q && params.q.trim().length > 0) {
    const escaped = params.q.trim().replace(/[\\%_]/g, "\\$&");
    const like = `%${escaped}%`;
    where.push(
      `("code" LIKE ? ESCAPE '\\' OR "entity_id" LIKE ? ESCAPE '\\' OR "entity_type" LIKE ? ESCAPE '\\' OR "fingerprint" LIKE ? ESCAPE '\\')`,
    );
    args.push(like, like, like, like);
  }
  const safeLimit = Math.min(Math.max(1, params.limit), 100);
  args.push(safeLimit);

  return port.queryAll<ReconciliationExceptionRow>(
    `SELECT * FROM "reconciliation_exceptions"
     WHERE ${where.join(" AND ")}
     ORDER BY "last_detected_at" DESC, "id" DESC
     LIMIT ?`,
    args,
  );
}

export async function buildUpsertExceptionStatement(
  port: DbBatchPort,
  params: {
    tenantId: string;
    runId: string;
    draft: DetectedExceptionDraft;
    nowMs: number;
  },
): Promise<{ statement: BatchableStatement; isNew: boolean; fingerprint: string }> {
  const fingerprint = await computeExceptionFingerprint({
    tenantId: params.tenantId,
    level: params.draft.level,
    code: params.draft.code,
    entityType: params.draft.entityType,
    entityId: params.draft.entityId,
  });

  const existing = await findOpenExceptionByFingerprint(
    port,
    params.tenantId,
    fingerprint,
  );

  const expectedInt =
    params.draft.expectedMinor !== undefined && params.draft.expectedMinor !== null
      ? toSafeDbInt(params.draft.expectedMinor, "expected_minor")
      : null;
  const actualInt =
    params.draft.actualMinor !== undefined && params.draft.actualMinor !== null
      ? toSafeDbInt(params.draft.actualMinor, "actual_minor")
      : null;
  const deltaInt =
    params.draft.deltaMinor !== undefined && params.draft.deltaMinor !== null
      ? toSafeDbInt(params.draft.deltaMinor, "delta_minor")
      : null;

  if (existing) {
    return {
      isNew: false,
      fingerprint,
      statement: {
        sql: `UPDATE "reconciliation_exceptions"
              SET "run_id" = ?,
                  "expected_minor" = ?,
                  "actual_minor" = ?,
                  "delta_minor" = ?,
                  "details_json" = ?,
                  "last_detected_at" = ?
              WHERE "id" = ? AND "tenant_id" = ? AND "status" IN ('open','investigating')`,
        params: [
          params.runId,
          expectedInt,
          actualInt,
          deltaInt,
          JSON.stringify(params.draft.details ?? {}),
          params.nowMs,
          existing.id,
          params.tenantId,
        ],
      },
    };
  }

  return {
    isNew: true,
    fingerprint,
    statement: {
      sql: `INSERT INTO "reconciliation_exceptions" (
              "id", "tenant_id", "run_id", "level", "code", "severity",
              "entity_type", "entity_id", "currency",
              "expected_minor", "actual_minor", "delta_minor",
              "fingerprint", "details_json", "status",
              "first_detected_at", "last_detected_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      params: [
        crypto.randomUUID(),
        params.tenantId,
        params.runId,
        params.draft.level,
        params.draft.code,
        params.draft.severity,
        params.draft.entityType,
        params.draft.entityId,
        params.draft.currency ?? null,
        expectedInt,
        actualInt,
        deltaInt,
        fingerprint,
        JSON.stringify(params.draft.details ?? {}),
        params.nowMs,
        params.nowMs,
      ],
    },
  };
}
