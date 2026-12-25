// Atomic idempotency key helper (FD-002, D1 batch()-only).
// Replays stored response on identical (tenant_id, operation, idempotency_key, request_hash);
// throws 409 IDEMPOTENCY_CONFLICT on mismatched request_hash.

import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { sha256Hex, timingSafeEqualHex } from "@/lib/crypto";
import { AppError } from "@/modules/core-runtime";

export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24h

export interface IdempotencyRecord {
  id: string;
  tenantId: string;
  operation: string;
  idempotencyKey: string;
  requestHash: string;
  responseStatus: number;
  responseBody: Record<string, unknown>;
  createdAtMs: number;
  expiresAtMs: number;
}

export type IdempotencyLookupResult =
  | { kind: "miss"; requestHash: string }
  | { kind: "replay"; status: number; body: Record<string, unknown> };

function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(typeof value === "bigint" ? value.toString() : value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalJson(item)).join(",")}]`;
  }
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${stableCanonicalJson((value as Record<string, unknown>)[key])}`,
    );
  return `{${entries.join(",")}}`;
}

export async function hashIdempotencyPayload(payload: unknown): Promise<string> {
  return sha256Hex(stableCanonicalJson(payload));
}

export async function lookupIdempotencyKey(params: {
  batch: DbBatchPort;
  tenantId: string;
  operation: string;
  idempotencyKey: string;
  requestPayload: unknown;
  nowMs?: number;
}): Promise<IdempotencyLookupResult> {
  const nowMs = params.nowMs ?? Date.now();
  const requestHash = await hashIdempotencyPayload(params.requestPayload);

  const existing = await params.batch.queryFirst<{
    request_hash: string;
    response_status: number;
    response_body: string;
    expires_at: number;
  }>(
    `SELECT "request_hash", "response_status", "response_body", "expires_at"
     FROM "idempotency_keys"
     WHERE "tenant_id" = ? AND "operation" = ? AND "idempotency_key" = ?
     LIMIT 1`,
    [params.tenantId, params.operation, params.idempotencyKey],
  );

  if (!existing || existing.expires_at <= nowMs) {
    return { kind: "miss", requestHash };
  }

  if (!timingSafeEqualHex(existing.request_hash, requestHash)) {
    throw new AppError(
      "IDEMPOTENCY_CONFLICT",
      "Idempotency-Key was already used with a different request payload",
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(existing.response_body);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = {};
  }

  return {
    kind: "replay",
    status: existing.response_status,
    body,
  };
}

/**
 * Embeds the idempotency insert inside the SAME `db.batch([...])` as the domain mutation
 * so concurrent duplicates deterministically abort via `idempotency_keys_tenant_op_key_uidx`.
 */
export function buildIdempotencyInsertStatement(params: {
  id?: string;
  tenantId: string;
  operation: string;
  idempotencyKey: string;
  requestHash: string;
  responseStatus: number;
  responseBody: Record<string, unknown>;
  nowMs?: number;
  ttlMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  const ttlMs = params.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
  return {
    sql: `INSERT INTO "idempotency_keys" (
            "id", "tenant_id", "operation", "idempotency_key",
            "request_hash", "response_status", "response_body",
            "created_at", "expires_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      params.id ?? crypto.randomUUID(),
      params.tenantId,
      params.operation,
      params.idempotencyKey,
      params.requestHash,
      params.responseStatus,
      JSON.stringify(params.responseBody),
      nowMs,
      nowMs + ttlMs,
    ],
  };
}
