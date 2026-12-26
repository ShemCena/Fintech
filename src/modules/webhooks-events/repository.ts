import { createHash } from "node:crypto";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";

export type OutboxStatus =
  | "pending"
  | "dispatching"
  | "delivered"
  | "retry_scheduled"
  | "dlq";

export type InboxStatus =
  | "applied"
  | "ignored_stale"
  | "ignored_duplicate"
  | "failed_quarantined";

export interface OutboxRow {
  id: string;
  tenant_id: string;
  destination: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: number;
  payload_json: string;
  correlation_id: string;
  status: OutboxStatus;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: number;
  last_http_status: number | null;
  last_error_code: string | null;
  locked_at: number | null;
  delivered_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface WebhookEndpointRow {
  id: string;
  tenant_id: string;
  name: string;
  url: string;
  events_json: string;
  signing_secret_ciphertext: string;
  signing_secret_key_version: number;
  previous_secret_ciphertext: string | null;
  previous_secret_key_version: number | null;
  previous_secret_expires_at: number | null;
  secret_prefix: string;
  is_active: number;
  last_delivery_status: number | null;
  last_delivered_at: number | null;
  created_by_user_id: string;
  created_at: number;
  updated_at: number;
}

export interface InboxRow {
  id: string;
  tenant_id: string;
  source: string;
  event_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: number;
  payload_hash: string;
  correlation_id: string;
  status: InboxStatus;
  error_code: string | null;
  gap_detected: number;
  received_at: number;
}

export async function findOutboxById(
  batch: DbBatchPort,
  tenantId: string,
  eventId: string,
): Promise<OutboxRow | null> {
  return batch.queryFirst<OutboxRow>(
    `SELECT * FROM "outbox_events" WHERE "tenant_id" = ? AND "id" = ? LIMIT 1`,
    [tenantId, eventId],
  );
}

export async function listOutboxRows(
  batch: DbBatchPort,
  params: {
    tenantId: string;
    status?: OutboxStatus;
    q?: string;
    limit: number;
    cursor?: { ts: number; id: string } | null;
  },
): Promise<OutboxRow[]> {
  const clauses = [`"tenant_id" = ?`];
  const args: (string | number | null)[] = [params.tenantId];
  if (params.status) {
    clauses.push(`"status" = ?`);
    args.push(params.status);
  }
  if (params.q && params.q.trim().length > 0) {
    const escaped = params.q.trim().replace(/[\\%_]/g, "\\$&");
    const like = `%${escaped}%`;
    clauses.push(
      `("id" LIKE ? ESCAPE '\\' OR "event_type" LIKE ? ESCAPE '\\' OR "aggregate_id" LIKE ? ESCAPE '\\' OR COALESCE("last_error_code",'') LIKE ? ESCAPE '\\')`,
    );
    args.push(like, like, like, like);
  }
  if (params.cursor) {
    clauses.push(`("created_at" < ? OR ("created_at" = ? AND "id" < ?))`);
    args.push(params.cursor.ts, params.cursor.ts, params.cursor.id);
  }
  args.push(Math.min(Math.max(params.limit, 1), 100) + 1);
  return batch.queryAll<OutboxRow>(
    `SELECT * FROM "outbox_events"
     WHERE ${clauses.join(" AND ")}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT ?`,
    args,
  );
}

export async function listPollableOutbox(
  batch: DbBatchPort,
  nowMs: number,
  limit = 25,
): Promise<OutboxRow[]> {
  return batch.queryAll<OutboxRow>(
    `SELECT * FROM "outbox_events"
     WHERE "status" IN ('pending', 'retry_scheduled') AND "next_attempt_at" <= ?
     ORDER BY "next_attempt_at" ASC, "created_at" ASC
     LIMIT ?`,
    [nowMs, Math.min(Math.max(limit, 1), 100)],
  );
}

export async function findWebhookEndpointById(
  batch: DbBatchPort,
  endpointId: string,
): Promise<WebhookEndpointRow | null> {
  return batch.queryFirst<WebhookEndpointRow>(
    `SELECT * FROM "webhook_endpoints" WHERE "id" = ? LIMIT 1`,
    [endpointId],
  );
}

export async function listActiveWebhookEndpoints(
  batch: DbBatchPort,
  tenantId: string,
): Promise<WebhookEndpointRow[]> {
  return batch.queryAll<WebhookEndpointRow>(
    `SELECT * FROM "webhook_endpoints" WHERE "tenant_id" = ? AND "is_active" = 1 ORDER BY "created_at" DESC`,
    [tenantId],
  );
}

export async function listWebhookEndpointsSafe(
  batch: DbBatchPort,
  tenantId: string,
): Promise<
  Array<{
    id: string;
    name: string;
    url: string;
    events_json: string;
    secret_prefix: string;
    is_active: number;
    last_delivery_status: number | null;
    last_delivered_at: number | null;
    created_at: number;
    updated_at: number;
  }>
> {
  return batch.queryAll(
    `SELECT "id", "name", "url", "events_json", "secret_prefix", "is_active",
            "last_delivery_status", "last_delivered_at", "created_at", "updated_at"
     FROM "webhook_endpoints"
     WHERE "tenant_id" = ?
     ORDER BY "created_at" DESC`,
    [tenantId],
  );
}

export function buildInsertWebhookEndpointStatement(input: {
  id: string;
  tenantId: string;
  name: string;
  url: string;
  events: string[];
  ciphertext: string;
  keyVersion: number;
  secretPrefix: string;
  createdByUserId: string;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `INSERT INTO "webhook_endpoints" (
            "id", "tenant_id", "name", "url", "events_json",
            "signing_secret_ciphertext", "signing_secret_key_version",
            "secret_prefix", "is_active", "created_by_user_id",
            "created_at", "updated_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    params: [
      input.id,
      input.tenantId,
      input.name,
      input.url,
      JSON.stringify(input.events),
      input.ciphertext,
      input.keyVersion,
      input.secretPrefix,
      input.createdByUserId,
      input.nowMs,
      input.nowMs,
    ],
  };
}

export async function findInboxEvent(
  batch: DbBatchPort,
  tenantId: string,
  source: string,
  eventId: string,
): Promise<InboxRow | null> {
  return batch.queryFirst<InboxRow>(
    `SELECT * FROM "inbox_events"
     WHERE "tenant_id" = ? AND "source" = ? AND "event_id" = ?
     LIMIT 1`,
    [tenantId, source, eventId],
  );
}

export async function findAggregateCursor(
  batch: DbBatchPort,
  tenantId: string,
  source: string,
  aggregateType: string,
  aggregateId: string,
): Promise<{ last_applied_version: number; last_event_id: string } | null> {
  return batch.queryFirst(
    `SELECT "last_applied_version", "last_event_id"
     FROM "sync_aggregate_cursors"
     WHERE "tenant_id" = ? AND "source" = ? AND "aggregate_type" = ? AND "aggregate_id" = ?
     LIMIT 1`,
    [tenantId, source, aggregateType, aggregateId],
  );
}

export function buildInsertInboxStatement(input: {
  id: string;
  tenantId: string;
  source: string;
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  payloadHash: string;
  correlationId: string;
  status: InboxStatus;
  errorCode: string | null;
  gapDetected: boolean;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `INSERT INTO "inbox_events" (
            "id", "tenant_id", "source", "event_id", "event_type",
            "aggregate_type", "aggregate_id", "aggregate_version",
            "payload_hash", "correlation_id", "status", "error_code",
            "gap_detected", "received_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      input.id,
      input.tenantId,
      input.source,
      input.eventId,
      input.eventType,
      input.aggregateType,
      input.aggregateId,
      input.aggregateVersion,
      input.payloadHash,
      input.correlationId,
      input.status,
      input.errorCode,
      input.gapDetected ? 1 : 0,
      input.nowMs,
    ],
  };
}

export function buildUpsertAggregateCursorStatement(input: {
  tenantId: string;
  source: string;
  aggregateType: string;
  aggregateId: string;
  version: number;
  eventId: string;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `INSERT INTO "sync_aggregate_cursors" (
            "tenant_id", "source", "aggregate_type", "aggregate_id",
            "last_applied_version", "last_event_id", "updated_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT ("tenant_id", "source", "aggregate_type", "aggregate_id")
          DO UPDATE SET
            "last_applied_version" = excluded."last_applied_version",
            "last_event_id" = excluded."last_event_id",
            "updated_at" = excluded."updated_at"
          WHERE excluded."last_applied_version" > "sync_aggregate_cursors"."last_applied_version"`,
    params: [
      input.tenantId,
      input.source,
      input.aggregateType,
      input.aggregateId,
      input.version,
      input.eventId,
      input.nowMs,
    ],
  };
}

export function buildGapReconExceptionStatements(input: {
  tenantId: string;
  source: string;
  aggregateType: string;
  aggregateId: string;
  expectedVersion: number;
  receivedVersion: number;
  eventId: string;
  correlationId: string;
  nowMs: number;
}): BatchableStatement[] {
  const runId = crypto.randomUUID();
  const excId = crypto.randomUUID();
  const fp = createHash("sha256")
    .update(
      `version_gap:${input.tenantId}:${input.source}:${input.aggregateType}:${input.aggregateId}:${input.receivedVersion}`,
      "utf8",
    )
    .digest("hex");
  return [
    {
      sql: `INSERT INTO "reconciliation_runs" (
              "id", "tenant_id", "level", "status", "triggered_by",
              "checked_count", "exception_count", "correlation_id",
              "started_at", "completed_at"
            ) VALUES (?, ?, 'L3_external', 'exceptions_found', 'webhook_inbox', 1, 1, ?, ?, ?)`,
      params: [runId, input.tenantId, input.correlationId, input.nowMs, input.nowMs],
    },
    {
      sql: `INSERT INTO "reconciliation_exceptions" (
              "id", "tenant_id", "run_id", "level", "code", "severity",
              "entity_type", "entity_id", "expected_minor", "actual_minor", "delta_minor",
              "fingerprint", "details_json", "status", "first_detected_at", "last_detected_at"
            ) VALUES (?, ?, ?, 'L3_external', 'EXTERNAL_STATUS_MISMATCH', 'medium', ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
            ON CONFLICT ("fingerprint") WHERE "status" IN ('open', 'investigating') DO NOTHING`,
      params: [
        excId,
        input.tenantId,
        runId,
        input.aggregateType,
        input.aggregateId,
        input.expectedVersion,
        input.receivedVersion,
        input.receivedVersion - input.expectedVersion,
        fp,
        JSON.stringify({
          reason: "aggregate_version_gap",
          source: input.source,
          eventId: input.eventId,
          expectedVersion: input.expectedVersion,
          receivedVersion: input.receivedVersion,
        }),
        input.nowMs,
        input.nowMs,
      ],
    },
  ];
}
