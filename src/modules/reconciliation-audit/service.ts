import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { classifyFintechDbError } from "@/lib/db-errors";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import { AppError } from "@/modules/core-runtime";
import {
  runL1LedgerChecks,
  runL2ProjectionChecks,
  runL3ExternalChecks,
  type SettlementSource,
} from "./checks";
import {
  buildUpsertExceptionStatement,
  findExceptionById,
  findRunById,
  listExceptions,
  listRuns,
  type DetectedExceptionDraft,
  type ReconExceptionStatus,
  type ReconLevel,
  type ReconSeverity,
  type ReconciliationExceptionRow,
  type ReconciliationRunRow,
} from "./repository";

export interface RunReconciliationInput {
  tenantId: string;
  level: ReconLevel;
  triggeredBy: string; // userId or "cron"
  correlationId: string;
  windowStartMs?: number;
  windowEndMs?: number;
  stuckTransferCutoffMs?: number;
  settlementSource?: SettlementSource;
}

export interface RunReconciliationResult {
  run: ReconciliationRunRow;
  exceptionsDetected: number;
  newExceptionsCreated: number;
  dedupedExceptionsUpdated: number;
  simulated?: boolean;
}

/**
 * Executes read-only reconciliation checks and persists run + deduplicated
 * exceptions atomically in `db.batch()`. NEVER auto-mutates ledger tables.
 */
export async function runReconciliation(
  port: DbBatchPort,
  input: RunReconciliationInput,
): Promise<RunReconciliationResult> {
  const runId = crypto.randomUUID();
  const startedAt = Date.now();
  const windowEnd = input.windowEndMs ?? startedAt;
  const windowStart = input.windowStartMs ?? windowEnd - 86_400_000;

  let checkedCount = 0;
  let drafts: DetectedExceptionDraft[] = [];

  if (input.level === "L1_ledger") {
    const res = await runL1LedgerChecks(port, input.tenantId);
    checkedCount = res.checkedCount;
    drafts = res.exceptions;
  } else if (input.level === "L2_projection") {
    const res = await runL2ProjectionChecks(port, input.tenantId, {
      stuckTransferCutoffMs: input.stuckTransferCutoffMs,
    });
    checkedCount = res.checkedCount;
    drafts = res.exceptions;
  } else {
    if (!input.settlementSource) {
      throw new AppError(
        "VALIDATION_ERROR",
        "L3_external reconciliation requires a SettlementSource adapter",
      );
    }
    const res = await runL3ExternalChecks(port, input.tenantId, {
      source: input.settlementSource,
      windowStartMs: windowStart,
      windowEndMs: windowEnd,
    });
    checkedCount = res.checkedCount;
    drafts = res.exceptions;
  }

  const completedAt = Date.now();
  const status = drafts.length === 0 ? "clean" : "exceptions_found";

  const statements: BatchableStatement[] = [
    {
      sql: `INSERT INTO "reconciliation_runs" (
              "id", "tenant_id", "level", "status", "triggered_by",
              "window_start", "window_end", "checked_count", "exception_count",
              "correlation_id", "started_at", "completed_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        runId,
        input.tenantId,
        input.level,
        status,
        input.triggeredBy,
        windowStart,
        windowEnd,
        checkedCount,
        drafts.length,
        input.correlationId,
        startedAt,
        completedAt,
      ],
    },
  ];

  let newCount = 0;
  let dedupedCount = 0;
  // Deduplicate intra-run identical fingerprints so a batch never aborts on
  // `recon_exc_open_fingerprint_uidx`.
  const seenFingerprints = new Set<string>();
  for (const draft of drafts) {
    const upserted = await buildUpsertExceptionStatement(port, {
      tenantId: input.tenantId,
      runId,
      draft,
      nowMs: completedAt,
    });
    if (seenFingerprints.has(upserted.fingerprint)) {
      dedupedCount += 1;
      continue;
    }
    seenFingerprints.add(upserted.fingerprint);
    statements.push(upserted.statement);
    if (upserted.isNew) {
      newCount += 1;
    } else {
      dedupedCount += 1;
    }
  }

  statements.push(
    await buildAuditInsertStatement({
      tenantId: input.tenantId,
      actorUserId: input.triggeredBy === "cron" ? null : input.triggeredBy,
      action: "reconciliation.run_completed",
      entityType: "reconciliation_run",
      entityId: runId,
      diffSummary: {
        level: input.level,
        status,
        checkedCount,
        exceptionCount: drafts.length,
        newExceptionsCreated: newCount,
        dedupedExceptionsUpdated: dedupedCount,
      },
      correlationId: input.correlationId,
    }),
  );

  try {
    await port.executeBatch(statements);
  } catch (err) {
    const mapped = classifyFintechDbError(err);
    throw new AppError("INTERNAL_ERROR", `${mapped.code}: ${mapped.message}`, {
      status: mapped.status,
      cause: err,
    });
  }

  const run = await findRunById(port, input.tenantId, runId);
  if (!run) {
    throw new AppError("INTERNAL_ERROR", "Failed to read reconciliation run");
  }

  const isSimulated =
    input.level === "L3_external" &&
    Boolean(
      input.settlementSource?.simulated ??
        input.settlementSource?.providerName === "mock_payout",
    );

  return {
    run,
    exceptionsDetected: drafts.length,
    newExceptionsCreated: newCount,
    dedupedExceptionsUpdated: dedupedCount,
    ...(input.level === "L3_external" ? { simulated: isSimulated } : {}),
  };
}

export async function listReconciliationRuns(
  port: DbBatchPort,
  params: { tenantId: string; level?: ReconLevel; limit?: number },
): Promise<ReconciliationRunRow[]> {
  return listRuns(port, {
    tenantId: params.tenantId,
    level: params.level,
    limit: params.limit ?? 25,
  });
}

export async function listReconciliationExceptions(
  port: DbBatchPort,
  params: {
    tenantId: string;
    status?: ReconExceptionStatus;
    severity?: ReconSeverity;
    level?: ReconLevel;
    q?: string;
    limit?: number;
  },
): Promise<ReconciliationExceptionRow[]> {
  return listExceptions(port, {
    tenantId: params.tenantId,
    status: params.status,
    severity: params.severity,
    level: params.level,
    q: params.q,
    limit: params.limit ?? 50,
  });
}

export async function updateExceptionStatus(
  port: DbBatchPort,
  params: {
    tenantId: string;
    exceptionId: string;
    nextStatus: "investigating" | "resolved" | "waived";
    actorUserId: string;
    resolutionNote?: string | null;
    resolutionJournalId?: string | null;
    correlationId: string;
  },
): Promise<ReconciliationExceptionRow> {
  const existing = await findExceptionById(
    port,
    params.tenantId,
    params.exceptionId,
  );
  if (!existing) {
    throw new AppError("NOT_FOUND", "Reconciliation exception not found");
  }
  if (existing.status === "resolved" || existing.status === "waived") {
    throw new AppError(
      "INVALID_TRANSITION",
      `Exception is already terminal (${existing.status})`,
    );
  }
  if (params.nextStatus === "resolved" || params.nextStatus === "waived") {
    const trimmed = params.resolutionNote?.trim() ?? "";
    if (trimmed.length < 10) {
      throw new AppError(
        "VALIDATION_ERROR",
        "Resolution note must be at least 10 characters for resolved/waived exceptions",
      );
    }
  }

  const nowMs = Date.now();
  const isTerminal =
    params.nextStatus === "resolved" || params.nextStatus === "waived";

  const statements: BatchableStatement[] = [
    // Omit status filter from WHERE so `trg_re_before_update_cas` ALWAYS fires
    // and rolls back the entire batch (including audit_logs) on concurrent resolve.
    {
      sql: `UPDATE "reconciliation_exceptions"
            SET "status" = ?,
                "assigned_user_id" = COALESCE("assigned_user_id", ?),
                "resolution_note" = ?,
                "resolution_journal_id" = ?,
                "resolved_by_user_id" = ?,
                "resolved_at" = ?
            WHERE "id" = ? AND "tenant_id" = ?`,
      params: [
        params.nextStatus,
        params.actorUserId,
        isTerminal ? (params.resolutionNote?.trim() ?? null) : (params.resolutionNote ?? existing.resolution_note),
        params.resolutionJournalId ?? existing.resolution_journal_id,
        isTerminal ? params.actorUserId : null,
        isTerminal ? nowMs : null,
        existing.id,
        params.tenantId,
      ],
    },
    await buildAuditInsertStatement({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: `reconciliation.exception_${params.nextStatus}`,
      entityType: "reconciliation_exception",
      entityId: existing.id,
      diffSummary: {
        fromStatus: existing.status,
        toStatus: params.nextStatus,
        code: existing.code,
        severity: existing.severity,
        resolutionJournalId: params.resolutionJournalId ?? null,
      },
      correlationId: params.correlationId,
    }),
  ];

  try {
    await port.executeBatch(statements);
  } catch (err) {
    const mapped = classifyFintechDbError(err);
    throw new AppError(
      mapped.status >= 500
        ? "INTERNAL_ERROR"
        : mapped.code === "EXCEPTION_ALREADY_TERMINAL"
          ? "CONFLICT"
          : "VALIDATION_ERROR",
      `${mapped.code}: ${mapped.message}`,
      { status: mapped.status, cause: err },
    );
  }

  const updated = await findExceptionById(port, params.tenantId, existing.id);
  if (!updated) {
    throw new AppError("INTERNAL_ERROR", "Failed to load updated exception");
  }
  return updated;
}
