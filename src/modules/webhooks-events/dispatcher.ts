import type { DbBatchPort } from "@/db/batch";
import { hmacSha256Hex } from "@/lib/crypto";
import {
  computeWebhookRetryDelayMs,
  isRetryableWebhookStatus,
} from "@/lib/egress";
import { openSecret, type KeyProvider } from "@/lib/secret-box";
import { listActiveWebhookEndpoints, listPollableOutbox } from "./repository";

export interface DispatchOutcome {
  eventId: string;
  status: "delivered" | "retry_scheduled" | "dlq" | "skipped";
  httpStatus: number | null;
  errorCode: string | null;
}

export type FetchLike = (
  url: string,
  init: RequestInit,
) => Promise<{ status: number }>;

/**
 * Polls pending/retry_scheduled outbox rows, signs raw payloads with
 * AES-256-GCM decrypted endpoint secrets, and dispatches preserving exact
 * `event_id` / `X-Webhook-Id` / `Idempotency-Key` across retries.
 *
 * Non-retryable 4xx (400, 401, 403, 404, 413) move straight to `dlq` (`T-EVT-10`).
 */
export async function dispatchPendingOutboxBatch(params: {
  batch: DbBatchPort;
  keyProvider: KeyProvider;
  fetcher: FetchLike;
  nowMs?: number;
  limit?: number;
}): Promise<DispatchOutcome[]> {
  const nowMs = params.nowMs ?? Date.now();
  const rows = await listPollableOutbox(params.batch, nowMs, params.limit ?? 25);
  const outcomes: DispatchOutcome[] = [];

  for (const row of rows) {
    const endpoints = await listActiveWebhookEndpoints(params.batch, row.tenant_id);
    const endpoint = endpoints[0];
    if (!endpoint) {
      outcomes.push({
        eventId: row.id,
        status: "skipped",
        httpStatus: null,
        errorCode: "NO_ACTIVE_ENDPOINT",
      });
      continue;
    }

    const attemptNumber = row.attempt_count + 1;
    // Atomically lock row for dispatch (stale lock recovery happens via cron).
    await params.batch.executeBatch([
      {
        sql: `UPDATE "outbox_events"
              SET "status" = 'dispatching', "locked_at" = ?, "updated_at" = ?
              WHERE "id" = ? AND "tenant_id" = ?`,
        params: [nowMs, nowMs, row.id, row.tenant_id],
      },
    ]);

    const secret = await openSecret(
      endpoint.signing_secret_ciphertext,
      {
        tenantId: endpoint.tenant_id,
        endpointId: endpoint.id,
        keyVersion: endpoint.signing_secret_key_version,
      },
      params.keyProvider,
    );

    const timestamp = String(Math.floor(nowMs / 1000));
    const sigHex = await hmacSha256Hex(secret, `${timestamp}.${row.payload_json}`);

    let httpStatus: number | null = null;
    let errorCode: string | null = null;
    let retryable = false;

    try {
      const resp = await params.fetcher(endpoint.url, {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-endpoint-id": endpoint.id,
          "x-webhook-id": row.id,
          "idempotency-key": row.id,
          "x-correlation-id": row.correlation_id,
          "x-signature-timestamp": timestamp,
          "x-signature-256": `sha256=${sigHex}`,
        },
        body: row.payload_json,
        redirect: "error",
      });
      httpStatus = resp.status;
      if (resp.status >= 200 && resp.status < 300) {
        await params.batch.executeBatch([
          {
            sql: `UPDATE "outbox_events"
                  SET "status" = 'delivered',
                      "attempt_count" = ?,
                      "last_http_status" = ?,
                      "last_error_code" = NULL,
                      "locked_at" = NULL,
                      "delivered_at" = ?,
                      "updated_at" = ?
                  WHERE "id" = ? AND "tenant_id" = ?`,
            params: [attemptNumber, resp.status, nowMs, nowMs, row.id, row.tenant_id],
          },
          {
            sql: `UPDATE "webhook_endpoints"
                  SET "last_delivery_status" = ?, "last_delivered_at" = ?, "updated_at" = ?
                  WHERE "id" = ? AND "tenant_id" = ?`,
            params: [resp.status, nowMs, nowMs, endpoint.id, endpoint.tenant_id],
          },
        ]);
        outcomes.push({
          eventId: row.id,
          status: "delivered",
          httpStatus: resp.status,
          errorCode: null,
        });
        continue;
      }
      retryable = isRetryableWebhookStatus(resp.status);
      errorCode = `HTTP_${resp.status}`;
    } catch {
      retryable = true;
      errorCode = "NETWORK_ERROR";
    }

    const exhaustToDlq = !retryable || attemptNumber >= row.max_attempts;
    const nextStatus = exhaustToDlq ? "dlq" : "retry_scheduled";
    const delayMs = computeWebhookRetryDelayMs(attemptNumber - 1);
    const nextAttemptAt = nowMs + delayMs;

    await params.batch.executeBatch([
      {
        sql: `UPDATE "outbox_events"
              SET "status" = ?,
                  "attempt_count" = ?,
                  "last_http_status" = ?,
                  "last_error_code" = ?,
                  "next_attempt_at" = ?,
                  "locked_at" = NULL,
                  "updated_at" = ?
              WHERE "id" = ? AND "tenant_id" = ?`,
        params: [
          nextStatus,
          attemptNumber,
          httpStatus,
          errorCode,
          nextAttemptAt,
          nowMs,
          row.id,
          row.tenant_id,
        ],
      },
      {
        sql: `UPDATE "webhook_endpoints"
              SET "last_delivery_status" = ?, "updated_at" = ?
              WHERE "id" = ? AND "tenant_id" = ?`,
        params: [httpStatus, nowMs, endpoint.id, endpoint.tenant_id],
      },
    ]);

    outcomes.push({
      eventId: row.id,
      status: nextStatus,
      httpStatus,
      errorCode,
    });
  }

  return outcomes;
}

export async function recoverStaleDispatchLocks(
  batch: DbBatchPort,
  nowMs = Date.now(),
  staleAfterMs = 120_000,
): Promise<void> {
  const cutoff = nowMs - staleAfterMs;
  await batch.executeBatch([
    {
      sql: `UPDATE "outbox_events"
            SET "status" = 'retry_scheduled', "locked_at" = NULL, "next_attempt_at" = ?, "updated_at" = ?
            WHERE "status" = 'dispatching' AND "locked_at" IS NOT NULL AND "locked_at" < ?`,
      params: [nowMs, nowMs, cutoff],
    },
  ]);
}
