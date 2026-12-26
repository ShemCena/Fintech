import type { DbBatchPort } from "@/db/batch";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import type { FintechActor } from "@/modules/auth-rbac";
import {
  AppError,
  encodeCursor,
  type PageParams,
} from "@/modules/core-runtime";
import {
  findOutboxById,
  listOutboxRows,
  type OutboxRow,
  type OutboxStatus,
} from "./repository";

export interface SyncHealthSummary {
  syncState:
    | "connected"
    | "syncing"
    | "synced"
    | "delayed"
    | "failed"
    | "disconnected";
  pendingCount: number;
  retryScheduledCount: number;
  dlqCount: number;
  oldestPendingAgeMs: number | null;
}

export async function listOutboxPage(params: {
  batch: DbBatchPort;
  tenantId: string;
  status?: OutboxStatus;
  q?: string;
  page: PageParams;
}): Promise<{ items: OutboxRow[]; nextCursor: string | null }> {
  const rows = await listOutboxRows(params.batch, {
    tenantId: params.tenantId,
    status: params.status,
    q: params.q,
    limit: params.page.limit,
    cursor: params.page.cursor,
  });
  const hasMore = rows.length > params.page.limit;
  const items = hasMore ? rows.slice(0, params.page.limit) : rows;
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      hasMore && last ? encodeCursor({ ts: last.created_at, id: last.id }) : null,
  };
}

/**
 * Manual operator retry of a DLQ outbox event.
 * Preserves the EXACT original `id` (`event_id`, `X-Webhook-Id`, `Idempotency-Key`)!
 */
export async function requeueDlqEvent(params: {
  batch: DbBatchPort;
  actor: FintechActor;
  eventId: string;
  correlationId: string;
}): Promise<OutboxRow> {
  const row = await findOutboxById(
    params.batch,
    params.actor.tenantId,
    params.eventId,
  );
  if (!row) {
    throw new AppError("NOT_FOUND", "Outbox event not found.");
  }
  if (row.status !== "dlq" && row.status !== "retry_scheduled") {
    throw new AppError(
      "INVALID_TRANSITION",
      `Only 'dlq' or 'retry_scheduled' events may be manually retried (got '${row.status}').`,
    );
  }

  const nowMs = Date.now();
  const auditStmt = await buildAuditInsertStatement({
    tenantId: params.actor.tenantId,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: "webhook.outbox_retried",
    entityType: "outbox_event",
    entityId: row.id,
    diffSummary: {
      previousStatus: row.status,
      attemptCount: row.attempt_count,
      eventType: row.event_type,
    },
    correlationId: params.correlationId,
    createdAtMs: nowMs,
  });

  await params.batch.executeBatch([
    {
      sql: `UPDATE "outbox_events"
            SET "status" = 'pending',
                "next_attempt_at" = ?,
                "locked_at" = NULL,
                "updated_at" = ?
            WHERE "tenant_id" = ? AND "id" = ? AND "status" IN ('dlq', 'retry_scheduled')`,
      params: [nowMs, nowMs, params.actor.tenantId, row.id],
    },
    auditStmt,
  ]);

  const refreshed = await findOutboxById(
    params.batch,
    params.actor.tenantId,
    row.id,
  );
  if (!refreshed) {
    throw new AppError("NOT_FOUND", "Outbox event not found after requeue.");
  }
  return refreshed;
}

export async function getSyncHealthSummary(
  batch: DbBatchPort,
  tenantId: string,
  nowMs = Date.now(),
): Promise<SyncHealthSummary> {
  const endpointRow = await batch.queryFirst<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM "webhook_endpoints" WHERE "tenant_id" = ? AND "is_active" = 1`,
    [tenantId],
  );
  const counts = await batch.queryAll<{ status: OutboxStatus; cnt: number; min_created: number }>(
    `SELECT "status", COUNT(*) AS cnt, MIN("created_at") AS min_created
     FROM "outbox_events"
     WHERE "tenant_id" = ?
     GROUP BY "status"`,
    [tenantId],
  );

  let pendingCount = 0;
  let dispatchingCount = 0;
  let retryScheduledCount = 0;
  let dlqCount = 0;
  let deliveredCount = 0;
  let oldestPending: number | null = null;

  for (const r of counts) {
    if (r.status === "pending") {
      pendingCount = r.cnt;
      oldestPending = oldestPending === null ? r.min_created : Math.min(oldestPending, r.min_created);
    } else if (r.status === "dispatching") {
      dispatchingCount = r.cnt;
      oldestPending = oldestPending === null ? r.min_created : Math.min(oldestPending, r.min_created);
    } else if (r.status === "retry_scheduled") {
      retryScheduledCount = r.cnt;
      oldestPending = oldestPending === null ? r.min_created : Math.min(oldestPending, r.min_created);
    } else if (r.status === "dlq") {
      dlqCount = r.cnt;
    } else if (r.status === "delivered") {
      deliveredCount = r.cnt;
    }
  }

  const oldestPendingAgeMs =
    oldestPending !== null ? Math.max(0, nowMs - oldestPending) : null;

  let syncState: SyncHealthSummary["syncState"] = "disconnected";
  if ((endpointRow?.cnt ?? 0) === 0 && counts.length === 0) {
    syncState = "disconnected";
  } else if (dlqCount > 0) {
    syncState = "failed";
  } else if (
    retryScheduledCount > 0 ||
    (oldestPendingAgeMs !== null && oldestPendingAgeMs >= 5 * 60 * 1000)
  ) {
    syncState = "delayed";
  } else if (pendingCount > 0 || dispatchingCount > 0) {
    syncState = "syncing";
  } else if (deliveredCount > 0) {
    syncState = "synced";
  } else {
    syncState = "connected";
  }

  return {
    syncState,
    pendingCount: pendingCount + dispatchingCount,
    retryScheduledCount,
    dlqCount,
    oldestPendingAgeMs,
  };
}
