import { crmToFintechEventSchema, type CrmToFintechEvent } from "@contracts/v1";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { sha256Hex, verifyWebhookSignature } from "@/lib/crypto";
import { AppError } from "@/modules/core-runtime";
import {
  buildGapReconExceptionStatements,
  buildInsertInboxStatement,
  buildUpsertAggregateCursorStatement,
  findAggregateCursor,
  findInboxEvent,
} from "./repository";

export function normalizeSignatureHeader(rawHeader: string): string {
  const trimmed = rawHeader.trim();
  if (trimmed.startsWith("sha256=")) {
    return `v1=${trimmed.slice("sha256=".length)}`;
  }
  return trimmed;
}

export interface VerifyInboundWebhookInput {
  rawBody: string;
  webhookIdHeader: string | null;
  timestampHeader: string | null;
  signatureHeader: string | null;
  secret: string;
  previousSecret?: string | null;
  previousSecretExpiresAt?: number | null;
  nowEpochSeconds?: number;
  maxSkewSeconds?: number;
}

export async function verifyAndParseInboundCrmEvent(
  input: VerifyInboundWebhookInput,
): Promise<{ event: CrmToFintechEvent; payloadHash: string }> {
  if (Buffer.byteLength(input.rawBody, "utf8") > 262_144) {
    throw new AppError("PAYLOAD_TOO_LARGE", "Webhook payload exceeds 256 KiB limit.");
  }
  if (!input.webhookIdHeader || !input.timestampHeader || !input.signatureHeader) {
    throw new AppError("SIGNATURE_INVALID", "Missing required webhook signature headers.");
  }

  const sigCheck = await verifyWebhookSignature({
    secret: input.secret,
    previousSecret: input.previousSecret,
    previousSecretExpiresAt: input.previousSecretExpiresAt,
    timestampHeader: input.timestampHeader,
    signatureHeader: normalizeSignatureHeader(input.signatureHeader),
    rawBody: input.rawBody,
    nowEpochSeconds: input.nowEpochSeconds,
    maxSkewSeconds: input.maxSkewSeconds ?? 300,
  });

  if (!sigCheck.ok) {
    throw new AppError(
      sigCheck.code === "WEBHOOK_TIMESTAMP_EXPIRED"
        ? "TIMESTAMP_EXPIRED"
        : "SIGNATURE_INVALID",
      sigCheck.code === "WEBHOOK_TIMESTAMP_EXPIRED"
        ? "Webhook timestamp is outside allowed skew window."
        : "Webhook HMAC signature verification failed.",
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(input.rawBody);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Webhook body is not valid JSON.");
  }

  const validated = crmToFintechEventSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Webhook event failed strict contracts/v1 validation.",
      {
        details: validated.error.issues.map((i) => ({
          path: i.path.join(".") || "(root)",
          message: i.message,
        })),
      },
    );
  }

  if (validated.data.event_id !== input.webhookIdHeader.trim()) {
    throw new AppError(
      "VALIDATION_ERROR",
      "X-Webhook-Id header must match envelope event_id.",
    );
  }

  const payloadHash = await sha256Hex(input.rawBody);
  return { event: validated.data, payloadHash };
}

export type InboxProcessOutcome =
  | { status: "applied"; eventId: string; gapDetected: boolean }
  | { status: "duplicate"; eventId: string }
  | { status: "ignored_stale"; eventId: string; lastAppliedVersion: number };

/**
 * Atomic 7-step inbox processor enforcing:
 *  - Replay dedupe (`UNIQUE(tenant_id, source, event_id)`)
 *  - Monotonic `aggregate_version` ordering (`<= last` -> ignored_stale)
 *  - Gap alarm (`> last + 1` -> applies AND inserts warning reconciliation_exceptions row)
 */
export async function processInboundEventAtomically(params: {
  batch: DbBatchPort;
  tenantId: string;
  source: "crm" | "fintech";
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  payloadHash: string;
  correlationId: string;
  nowMs?: number;
  apply: (ctx: { nowMs: number }) => Promise<BatchableStatement[]>;
}): Promise<InboxProcessOutcome> {
  const nowMs = params.nowMs ?? Date.now();

  const existing = await findInboxEvent(
    params.batch,
    params.tenantId,
    params.source,
    params.eventId,
  );
  if (existing) {
    return { status: "duplicate", eventId: params.eventId };
  }

  const cursor = await findAggregateCursor(
    params.batch,
    params.tenantId,
    params.source,
    params.aggregateType,
    params.aggregateId,
  );
  const lastVersion = cursor?.last_applied_version ?? 0;

  if (params.aggregateVersion <= lastVersion) {
    await params.batch.executeBatch([
      buildInsertInboxStatement({
        id: crypto.randomUUID(),
        tenantId: params.tenantId,
        source: params.source,
        eventId: params.eventId,
        eventType: params.eventType,
        aggregateType: params.aggregateType,
        aggregateId: params.aggregateId,
        aggregateVersion: params.aggregateVersion,
        payloadHash: params.payloadHash,
        correlationId: params.correlationId,
        status: "ignored_stale",
        errorCode: null,
        gapDetected: false,
        nowMs,
      }),
    ]);
    return {
      status: "ignored_stale",
      eventId: params.eventId,
      lastAppliedVersion: lastVersion,
    };
  }

  const gapDetected = lastVersion > 0 && params.aggregateVersion > lastVersion + 1;
  const domainStatements = await params.apply({ nowMs });
  const gapStatements = gapDetected
    ? buildGapReconExceptionStatements({
        tenantId: params.tenantId,
        source: params.source,
        aggregateType: params.aggregateType,
        aggregateId: params.aggregateId,
        expectedVersion: lastVersion + 1,
        receivedVersion: params.aggregateVersion,
        eventId: params.eventId,
        correlationId: params.correlationId,
        nowMs,
      })
    : [];

  await params.batch.executeBatch([
    buildInsertInboxStatement({
      id: crypto.randomUUID(),
      tenantId: params.tenantId,
      source: params.source,
      eventId: params.eventId,
      eventType: params.eventType,
      aggregateType: params.aggregateType,
      aggregateId: params.aggregateId,
      aggregateVersion: params.aggregateVersion,
      payloadHash: params.payloadHash,
      correlationId: params.correlationId,
      status: "applied",
      errorCode: null,
      gapDetected,
      nowMs,
    }),
    buildUpsertAggregateCursorStatement({
      tenantId: params.tenantId,
      source: params.source,
      aggregateType: params.aggregateType,
      aggregateId: params.aggregateId,
      version: params.aggregateVersion,
      eventId: params.eventId,
      nowMs,
    }),
    ...domainStatements,
    ...gapStatements,
  ]);

  return { status: "applied", eventId: params.eventId, gapDetected };
}
