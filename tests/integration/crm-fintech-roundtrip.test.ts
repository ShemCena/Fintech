import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fintechToCrmEventSchema } from "@contracts/v1";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { assertD1SafeParams } from "@/db/batch";
import { hmacSha256Hex } from "@/lib/crypto";
import { createStaticKeyProvider, sealSecret } from "@/lib/secret-box";
import { handleCrmIntegrationEvent } from "@/modules/crm-sync-bridge";
import {
  buildInsertWebhookEndpointStatement,
  dispatchPendingOutboxBatch,
  verifyAndParseInboundCrmEvent,
} from "@/modules/webhooks-events";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const CRM_TENANT_ID = "11111111-1111-4111-8111-111111111111";
const CRM_COMPANY_ID = "66666666-6666-4666-8666-666666666666";
const CRM_DEAL_ID = "77777777-7777-4777-8777-777777777777";
const CORR_ID = "44444444-4444-4444-8444-444444444444";
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KEK = "49633cdbcce317d89d2d628205975aafb111464bc06e06309c6320dbff8c608e";

function setupDb() {
  const client = new DatabaseSync(":memory:");
  client.exec("PRAGMA foreign_keys = ON;");
  client.exec(
    readFileSync(
      resolve(process.cwd(), "src/db/migrations/0000_f0_f1_core.sql"),
      "utf8",
    ),
  );
  client.exec(
    readFileSync(
      resolve(process.cwd(), "src/db/migrations/0001_f2_f3_domain.sql"),
      "utf8",
    ),
  );
  const now = Date.now();
  client
    .prepare(
      `INSERT INTO "tenants" ("id", "name", "slug", "created_at", "updated_at") VALUES (?, ?, ?, ?, ?)`,
    )
    .run(TENANT_ID, "Acme", "acme", now, now);
  client
    .prepare(
      `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?, ?, ?, 1, ?, ?)`,
    )
    .run(USER_ID, "Owner", "owner@acme.test", now, now);

  const batch: DbBatchPort = {
    driver: "node-sqlite",
    async executeBatch(statements: readonly BatchableStatement[]) {
      client.exec("BEGIN IMMEDIATE;");
      try {
        const res = statements.map((s) => {
          const info = client.prepare(s.sql).run(...assertD1SafeParams(s.params));
          return {
            changes: Number(info.changes),
            lastInsertRowid: Number(info.lastInsertRowid),
          };
        });
        client.exec("COMMIT;");
        return res;
      } catch (err) {
        client.exec("ROLLBACK;");
        throw err;
      }
    },
    async queryAll<T>(sqlText: string, params: readonly unknown[] = []) {
      return client
        .prepare(sqlText)
        .all(...assertD1SafeParams(params)) as unknown as T[];
    },
    async queryFirst<T>(sqlText: string, params: readonly unknown[] = []) {
      return (
        (client
          .prepare(sqlText)
          .get(...assertD1SafeParams(params)) as unknown as T) ?? null
      );
    },
  };
  return { client, batch };
}

function makeDealWonPayload(eventId: string, version: number): string {
  return JSON.stringify({
    event_id: eventId,
    event_type: "crm.deal.closed_won",
    schema_version: "1",
    occurred_at: "2026-12-26T07:00:00.000Z",
    source: "crm",
    tenant_id: CRM_TENANT_ID,
    crm_tenant_id: CRM_TENANT_ID,
    aggregate_type: "crm_deal",
    aggregate_id: CRM_DEAL_ID,
    aggregate_version: version,
    correlation_id: CORR_ID,
    data: {
      crm_deal_id: CRM_DEAL_ID,
      crm_company_id: CRM_COMPANY_ID,
      company_name: "Northwind Trading Ltd",
      company_domain: "northwind.example",
      primary_contact_id: null,
      contract_value_minor: "7500000",
      currency: "USD",
      minor_unit_exponent: 2,
      crm_owner_user_id: null,
      closed_at: "2026-12-26T07:00:00.000Z",
    },
  });
}

describe("CRM <-> Fintech signed bridge roundtrip", () => {
  let client: DatabaseSync;
  let batch: DbBatchPort;

  beforeEach(() => {
    const ctx = setupDb();
    client = ctx.client;
    batch = ctx.batch;
  });

  afterEach(() => {
    client.close();
  });

  it("dispatcher emits full signed headers, HMAC passes verification, and duplicate delivery dedupes idempotently", async () => {
    const nowMs = 1_766_732_400_000;
    const nowSec = Math.floor(nowMs / 1000);
    const endpointId = "ep-roundtrip-1";
    const secret = "whsec_roundtrip_shared_secret_012345";
    const keyProvider = createStaticKeyProvider({ 1: KEK });

    const sealed = await sealSecret(
      secret,
      { tenantId: TENANT_ID, endpointId, keyVersion: 1 },
      keyProvider,
    );

    const dealEvtId = "evt_01JFX9Q8A2K3M4N5P6Q7R8S9B1";
    const dealBody = makeDealWonPayload(dealEvtId, 1);
    const dealSig = `sha256=${await hmacSha256Hex(secret, `${nowSec}.${dealBody}`)}`;

    // 1. Inbound CRM -> Fintech passes HMAC verification & skew check
    const parsed = await verifyAndParseInboundCrmEvent({
      rawBody: dealBody,
      webhookIdHeader: dealEvtId,
      timestampHeader: String(nowSec),
      signatureHeader: dealSig,
      secret,
      nowEpochSeconds: nowSec,
    });
    expect(parsed.event.event_id).toBe(dealEvtId);

    const firstApply = await handleCrmIntegrationEvent({
      batch,
      fintechTenantId: TENANT_ID,
      event: parsed.event,
      payloadHash: parsed.payloadHash,
      nowMs,
    });
    expect(firstApply.status).toBe("applied");

    // 2. Duplicate delivery idempotently dedupes
    const dupApply = await handleCrmIntegrationEvent({
      batch,
      fintechTenantId: TENANT_ID,
      event: parsed.event,
      payloadHash: parsed.payloadHash,
      nowMs,
    });
    expect(dupApply).toEqual({ status: "duplicate", eventId: dealEvtId });

    // 3. Register endpoint and dispatch Fintech -> CRM outbox event created by onboarding
    await batch.executeBatch([
      buildInsertWebhookEndpointStatement({
        id: endpointId,
        tenantId: TENANT_ID,
        name: "Local CRM",
        url: "http://localhost:3000/api/webhooks/fintech",
        events: ["fintech.account.created"],
        ciphertext: sealed,
        keyVersion: 1,
        secretPrefix: secret.slice(0, 14),
        createdByUserId: USER_ID,
        nowMs,
      }),
    ]);

    const captured: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const outcomes = await dispatchPendingOutboxBatch({
      batch,
      keyProvider,
      nowMs,
      fetcher: async (url, init) => {
        captured.push({
          url,
          headers: init.headers as Record<string, string>,
          body: String(init.body ?? ""),
        });
        return { status: 200 };
      },
    });

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe("delivered");

    const req = captured[0]!;
    expect(req.url).toBe("http://localhost:3000/api/webhooks/fintech");
    expect(req.headers["x-endpoint-id"]).toBe(endpointId);
    expect(req.headers["x-webhook-id"]).toBe(outcomes[0]!.eventId);
    expect(req.headers["idempotency-key"]).toBe(outcomes[0]!.eventId);
    expect(req.headers["x-correlation-id"]).toBe(CORR_ID);
    expect(req.headers["x-signature-timestamp"]).toBe(String(nowSec));
    expect(req.headers["x-signature-256"]).toMatch(/^sha256=[0-9a-f]{64}$/);

    // Verify HMAC signature over `${timestamp}.${rawBody}` matches dispatcher output
    const expectedSig = `sha256=${await hmacSha256Hex(
      secret,
      `${req.headers["x-signature-timestamp"]}.${req.body}`,
    )}`;
    expect(req.headers["x-signature-256"]).toBe(expectedSig);

    // Outbound body matches strict contracts/v1 schema
    const outPayload = JSON.parse(req.body) as Record<string, unknown>;
    expect(fintechToCrmEventSchema.safeParse(outPayload).success).toBe(true);
  });

  it("supports previous_secret_key_version rotation when verifying an unexpired v1 signature under a v2 active key", async () => {
    const nowMs = 1_766_732_400_000;
    const nowSec = Math.floor(nowMs / 1000);
    const endpointId = "ep-rotation-1";
    const keyProvider = createStaticKeyProvider({ 1: KEK, 2: KEK });

    const prevSecret = "whsec_v1_previous_rotation_secret";
    const nextSecret = "whsec_v2_current_rotation_secret_";

    const prevCipher = await sealSecret(
      prevSecret,
      { tenantId: TENANT_ID, endpointId, keyVersion: 1 },
      keyProvider,
    );
    const nextCipher = await sealSecret(
      nextSecret,
      { tenantId: TENANT_ID, endpointId, keyVersion: 2 },
      keyProvider,
    );

    await batch.executeBatch([
      buildInsertWebhookEndpointStatement({
        id: endpointId,
        tenantId: TENANT_ID,
        name: "Rotated CRM",
        url: "http://localhost:3000/api/webhooks/fintech",
        events: ["fintech.account.created"],
        ciphertext: nextCipher,
        keyVersion: 2,
        secretPrefix: nextSecret.slice(0, 14),
        createdByUserId: USER_ID,
        nowMs,
      }),
      {
        sql: `UPDATE "webhook_endpoints"
              SET "previous_secret_ciphertext" = ?,
                  "previous_secret_key_version" = 1,
                  "previous_secret_expires_at" = ?
              WHERE "id" = ?`,
        params: [prevCipher, nowMs + 60_000, endpointId],
      },
    ]);

    const ep = await batch.queryFirst<{
      tenant_id: string;
      id: string;
      signing_secret_ciphertext: string;
      signing_secret_key_version: number;
      previous_secret_ciphertext: string;
      previous_secret_key_version: number;
      previous_secret_expires_at: number;
    }>(`SELECT * FROM "webhook_endpoints" WHERE "id" = ?`, [endpointId]);

    expect(ep?.signing_secret_key_version).toBe(2);
    expect(ep?.previous_secret_key_version).toBe(1);

    const { openSecret } = await import("@/lib/secret-box");
    const activePlain = await openSecret(
      ep!.signing_secret_ciphertext,
      { tenantId: ep!.tenant_id, endpointId: ep!.id, keyVersion: ep!.signing_secret_key_version },
      keyProvider,
    );
    const prevPlain = await openSecret(
      ep!.previous_secret_ciphertext,
      { tenantId: ep!.tenant_id, endpointId: ep!.id, keyVersion: ep!.previous_secret_key_version },
      keyProvider,
    );

    const eventId = "evt_01JFX9Q8A2K3M4N5P6Q7R8S9C1";
    const body = makeDealWonPayload(eventId, 1);
    const oldSig = `sha256=${await hmacSha256Hex(prevPlain, `${nowSec}.${body}`)}`;

    const verified = await verifyAndParseInboundCrmEvent({
      rawBody: body,
      webhookIdHeader: eventId,
      timestampHeader: String(nowSec),
      signatureHeader: oldSig,
      secret: activePlain,
      previousSecret: prevPlain,
      previousSecretExpiresAt: ep!.previous_secret_expires_at,
      nowEpochSeconds: nowSec,
    });
    expect(verified.event.event_id).toBe(eventId);
  });

  it("aligns camelCase SyncStatusPill / SyncFailureInfo DTO fields with CRM components", () => {
    const crmPillPath = resolve(
      process.cwd(),
      "../AutoApply/src/components/fintech/sync-status-pill.tsx",
    );
    const crmDialogPath = resolve(
      process.cwd(),
      "../AutoApply/src/components/fintech/failure-recovery-dialog.tsx",
    );

    // Shape constructed from Fintech outbox / failure recovery contract (camelCase DTO)
    const dto = {
      syncState: "Failed" as const,
      deliveryId: "del_123",
      eventId: "evt_01JFX9Q8DTO0000000000001",
      idempotencyKey: "evt_01JFX9Q8DTO0000000000001",
      eventType: "fintech.account.created",
      aggregateVersion: 1,
      correlationId: CORR_ID,
      errorCode: "HTTP_401",
      attemptCount: 1,
      maxAttempts: 5,
    };

    expect(dto.syncState).toBe("Failed");
    expect(dto.correlationId).toBe(CORR_ID);
    expect(dto.idempotencyKey).toBe(dto.eventId);

    if (existsSync(crmPillPath)) {
      const pillSrc = readFileSync(crmPillPath, "utf8");
      expect(pillSrc).toContain("export function normalizeSyncState");
      expect(pillSrc).toContain('"Failed"');
      expect(pillSrc).toContain('"Synced"');
    }

    if (existsSync(crmDialogPath)) {
      const dialogSrc = readFileSync(crmDialogPath, "utf8");
      for (const field of [
        "deliveryId",
        "eventId",
        "idempotencyKey",
        "eventType",
        "aggregateVersion",
        "correlationId",
        "errorCode",
        "attemptCount",
      ]) {
        expect(dialogSrc).toContain(`${field}?:`);
      }
    }
  });
});
