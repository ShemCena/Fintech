export { getEnv, parseEnv, safeParseEnv, envSchema, type AppEnv } from "@/lib/env";
export {
  AppError,
  handleRouteError,
  type AppErrorCode,
  type ErrorDetail,
} from "@/lib/errors";
export { log, logger, type LogLevel } from "@/lib/logger";
export { CORRELATION_HEADER, getCorrelationId } from "@/lib/correlation";
export {
  decodeCursor,
  encodeCursor,
  parsePageParams,
  type CursorPayload,
  type PageParams,
} from "@/lib/pagination";
export {
  MAX_JSON_BODY_BYTES,
  jsonOk,
  readBoundedText,
  readJsonBody,
  requireIdempotencyKey,
} from "@/lib/http";
export {
  assertValidMutationRequest,
  type MutationGuardOptions,
} from "@/lib/csrf";

// Structurally identical to DbBatchPort BatchableStatement (keeps core-runtime acyclic).
export interface CoreBatchStatement {
  sql: string;
  params: (string | number | Uint8Array | null)[];
}

export interface BuildOutboxEnqueueInput {
  eventId: string; // evt_<26-char ULID>
  tenantId: string;
  destination: string; // "crm" | "fintech" | endpointId
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  payloadJson: string;
  correlationId: string;
  maxAttempts?: number;
  nowMs?: number;
}

/**
 * Builds cycle-free D1 batch statements for transactional outbox insertion
 * plus monotonic `aggregate_versions` tracking (FD-001, FD-002).
 *
 * Domain modules execute these inside the SAME `db.batch([...])` as their
 * state mutation so zero events are lost and zero cross-module imports occur.
 */
export function buildOutboxEnqueueStatements(
  input: BuildOutboxEnqueueInput,
): CoreBatchStatement[] {
  if (!/^evt_[0-9A-HJKMNP-TV-Z]{26}$/.test(input.eventId)) {
    throw new Error(`Invalid eventId format: ${input.eventId}`);
  }
  if (!Number.isSafeInteger(input.aggregateVersion) || input.aggregateVersion < 1) {
    throw new Error(
      `aggregateVersion must be a positive safe integer, got ${input.aggregateVersion}`,
    );
  }
  const nowMs = input.nowMs ?? Date.now();
  const maxAttempts = input.maxAttempts ?? 6;

  return [
    {
      sql: `INSERT INTO "aggregate_versions" ("tenant_id", "aggregate_type", "aggregate_id", "current_version", "updated_at")
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT ("tenant_id", "aggregate_type", "aggregate_id")
            DO UPDATE SET "current_version" = excluded."current_version", "updated_at" = excluded."updated_at"
            WHERE excluded."current_version" = "aggregate_versions"."current_version" + 1`,
      params: [
        input.tenantId,
        input.aggregateType,
        input.aggregateId,
        input.aggregateVersion,
        nowMs,
      ],
    },
    {
      sql: `INSERT INTO "outbox_events" (
              "id", "tenant_id", "destination", "event_type",
              "aggregate_type", "aggregate_id", "aggregate_version",
              "payload_json", "correlation_id", "status",
              "attempt_count", "max_attempts", "next_attempt_at",
              "created_at", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
      params: [
        input.eventId,
        input.tenantId,
        input.destination,
        input.eventType,
        input.aggregateType,
        input.aggregateId,
        input.aggregateVersion,
        input.payloadJson,
        input.correlationId,
        maxAttempts,
        nowMs,
        nowMs,
        nowMs,
      ],
    },
  ];
}
