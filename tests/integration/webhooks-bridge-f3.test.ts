import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fintechToCrmEventSchema } from "@contracts/v1";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { assertD1SafeParams } from "@/db/batch";
import { hmacSha256Hex } from "@/lib/crypto";
import { createStaticKeyProvider, sealSecret } from "@/lib/secret-box";
import type { FintechActor } from "@/modules/auth-rbac";
import {
  buildMilestoneOutboxStatements,
  buildVolumeRollupOutboxStatements,
  handleCrmIntegrationEvent,
} from "@/modules/crm-sync-bridge";
import {
  buildInsertWebhookEndpointStatement,
  dispatchPendingOutboxBatch,
  getSyncHealthSummary,
  requeueDlqEvent,
  verifyAndParseInboundCrmEvent,
} from "@/modules/webhooks-events";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const CRM_TENANT_ID = "11111111-1111-4111-8111-111111111111";
const CRM_COMPANY_ID = "66666666-6666-4666-8666-666666666666";
const CRM_DEAL_ID = "77777777-7777-4777-8777-777777777777";
const CORR_ID = "44444444-4444-4444-8444-444444444444";
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KEK = "49633cdbcce317d89d2d628205975aafb111464bc06e06309c6320dbff8c608e";

const actor: FintechActor = {
  userId: USER_ID,
  tenantId: TENANT_ID,
  membershipId: "mem-1",
  name: "Owner",
  role: "OWNER",
  sessionId: "sess-1",
  twoFactorEnabled: false,
  lastStepUpAtMs: Date.now(),
  revokedAtMs: null,
};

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

function makeDealWonJson(eventId: string, version: number, name = "Northwind Ltd") {
  return JSON.stringify({
    event_id: eventId,
    event_type: "crm.deal.closed_won",
    schema_version: "1",
    occurred_at: "2026-12-25T19:42:00.000Z",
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
      company_name: name,
      company_domain: "northwind.example",
      primary_contact_id: null,
      contract_value_minor: "5000000",
      currency: "USD",
      minor_unit_exponent: 2,
      crm_owner_user_id: null,
      closed_at: "2026-12-25T19:42:00.000Z",
    },
  });
}

describe("webhooks-events & crm-sync-bridge (F3 / T-EVT-01..T-EVT-10)", () => {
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

  it("T-EVT-01..04: rejects unknown keys, tampered body, expired timestamp; supports dual-secret rotation", async () => {
    const nowSec = 1_766_691_600;
    const ts = String(nowSec);
    const secret = "whsec_current_test_secret_123456";
    const prevSecret = "whsec_previous_test_secret_12345";
    const eventId = "evt_01JFX9Q8A2K3M4N5P6Q7R8S9T0";
    const rawBody = makeDealWonJson(eventId, 1);
    const sig = `sha256=${await hmacSha256Hex(secret, `${ts}.${rawBody}`)}`;

    // Valid
    const ok = await verifyAndParseInboundCrmEvent({
      rawBody,
      webhookIdHeader: eventId,
      timestampHeader: ts,
      signatureHeader: sig,
      secret,
      nowEpochSeconds: nowSec,
    });
    expect(ok.event.event_id).toBe(eventId);

    // T-EVT-02 tampered whitespace
    await expect(
      verifyAndParseInboundCrmEvent({
        rawBody: rawBody + " ",
        webhookIdHeader: eventId,
        timestampHeader: ts,
        signatureHeader: sig,
        secret,
        nowEpochSeconds: nowSec,
      }),
    ).rejects.toThrow(/HMAC signature/i);

    // T-EVT-03 expired timestamp (>300s)
    await expect(
      verifyAndParseInboundCrmEvent({
        rawBody,
        webhookIdHeader: eventId,
        timestampHeader: String(nowSec - 301),
        signatureHeader: `sha256=${await hmacSha256Hex(secret, `${nowSec - 301}.${rawBody}`)}`,
        secret,
        nowEpochSeconds: nowSec,
      }),
    ).rejects.toThrow(/skew/i);

    // T-EVT-04 dual-secret rotation (unexpired ok, expired fails)
    const prevSig = `sha256=${await hmacSha256Hex(prevSecret, `${ts}.${rawBody}`)}`;
    const rotatedOk = await verifyAndParseInboundCrmEvent({
      rawBody,
      webhookIdHeader: eventId,
      timestampHeader: ts,
      signatureHeader: prevSig,
      secret,
      previousSecret: prevSecret,
      previousSecretExpiresAt: (nowSec + 60) * 1000,
      nowEpochSeconds: nowSec,
    });
    expect(rotatedOk.event.event_id).toBe(eventId);

    await expect(
      verifyAndParseInboundCrmEvent({
        rawBody,
        webhookIdHeader: eventId,
        timestampHeader: ts,
        signatureHeader: prevSig,
        secret,
        previousSecret: prevSecret,
        previousSecretExpiresAt: (nowSec - 60) * 1000,
        nowEpochSeconds: nowSec,
      }),
    ).rejects.toThrow(/HMAC signature/i);

    // T-EVT-01 unknown PII key rejected
    const badObj = JSON.parse(rawBody) as { data: Record<string, unknown> };
    badObj.data.ssn = "123-45-6789";
    const badBody = JSON.stringify(badObj);
    await expect(
      verifyAndParseInboundCrmEvent({
        rawBody: badBody,
        webhookIdHeader: eventId,
        timestampHeader: ts,
        signatureHeader: `sha256=${await hmacSha256Hex(secret, `${ts}.${badBody}`)}`,
        secret,
        nowEpochSeconds: nowSec,
      }),
    ).rejects.toThrow(/strict contracts\/v1/i);
  });

  it("T-EVT-05/07/08: dedupes replay, ignores stale versions, raises recon warning on version gap, and onboards deal.closed_won", async () => {
    const evt1 = "evt_01JFX9Q8A2K3M4N5P6Q7R8S9A1";
    const raw1 = makeDealWonJson(evt1, 1);
    const parsed1 = await verifyAndParseInboundCrmEvent({
      rawBody: raw1,
      webhookIdHeader: evt1,
      timestampHeader: "1766691600",
      signatureHeader: `sha256=${await hmacSha256Hex("s1", `1766691600.${raw1}`)}`,
      secret: "s1",
      nowEpochSeconds: 1_766_691_600,
    });

    const first = await handleCrmIntegrationEvent({
      batch,
      fintechTenantId: TENANT_ID,
      event: parsed1.event,
      payloadHash: parsed1.payloadHash,
    });
    expect(first).toEqual({ status: "applied", eventId: evt1, gapDetected: false });

    // Created draft account + wallet + KYB draft + valid fintech.account.created outbox
    const acct = await batch.queryFirst<{ id: string; status: string }>(
      `SELECT "id", "status" FROM "fintech_accounts" WHERE "tenant_id" = ?`,
      [TENANT_ID],
    );
    expect(acct?.status).toBe("pending");
    const kyb = await batch.queryFirst<{ status: string }>(
      `SELECT "status" FROM "kyb_applications" WHERE "tenant_id" = ?`,
      [TENANT_ID],
    );
    expect(kyb?.status).toBe("draft");
    const outbox = await batch.queryFirst<{ payload_json: string }>(
      `SELECT "payload_json" FROM "outbox_events" WHERE "event_type" = 'fintech.account.created'`,
    );
    expect(fintechToCrmEventSchema.safeParse(JSON.parse(outbox!.payload_json)).success).toBe(true);

    // T-EVT-05 replay duplicate
    const dup = await handleCrmIntegrationEvent({
      batch,
      fintechTenantId: TENANT_ID,
      event: parsed1.event,
      payloadHash: parsed1.payloadHash,
    });
    expect(dup).toEqual({ status: "duplicate", eventId: evt1 });

    // T-EVT-08 gap: jump v1 -> v3
    const evt3 = "evt_01JFX9Q8A2K3M4N5P6Q7R8S9A3";
    const raw3 = makeDealWonJson(evt3, 3);
    const parsed3 = await verifyAndParseInboundCrmEvent({
      rawBody: raw3,
      webhookIdHeader: evt3,
      timestampHeader: "1766691600",
      signatureHeader: `sha256=${await hmacSha256Hex("s1", `1766691600.${raw3}`)}`,
      secret: "s1",
      nowEpochSeconds: 1_766_691_600,
    });
    const gap = await handleCrmIntegrationEvent({
      batch,
      fintechTenantId: TENANT_ID,
      event: parsed3.event,
      payloadHash: parsed3.payloadHash,
    });
    expect(gap).toEqual({ status: "applied", eventId: evt3, gapDetected: true });
    const excCount = await batch.queryFirst<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM "reconciliation_exceptions" WHERE "tenant_id" = ?`,
      [TENANT_ID],
    );
    expect(excCount?.cnt).toBe(1);

    // T-EVT-07 stale: v2 after v3 ignored
    const evt2 = "evt_01JFX9Q8A2K3M4N5P6Q7R8S9A2";
    const raw2 = makeDealWonJson(evt2, 2);
    const parsed2 = await verifyAndParseInboundCrmEvent({
      rawBody: raw2,
      webhookIdHeader: evt2,
      timestampHeader: "1766691600",
      signatureHeader: `sha256=${await hmacSha256Hex("s1", `1766691600.${raw2}`)}`,
      secret: "s1",
      nowEpochSeconds: 1_766_691_600,
    });
    const stale = await handleCrmIntegrationEvent({
      batch,
      fintechTenantId: TENANT_ID,
      event: parsed2.event,
      payloadHash: parsed2.payloadHash,
    });
    expect(stale.status).toBe("ignored_stale");
  });

  it("T-EVT-09/10: non-retryable 401 moves straight to dlq; manual retry preserves exact event_id/Idempotency-Key", async () => {
    const endpointId = crypto.randomUUID();
    const keyProvider = createStaticKeyProvider({ 1: KEK });
    const ciphertext = await sealSecret(
      "whsec_outbound_secret_1234567890",
      { tenantId: TENANT_ID, endpointId, keyVersion: 1 },
      keyProvider,
    );
    await batch.executeBatch([
      buildInsertWebhookEndpointStatement({
        id: endpointId,
        tenantId: TENANT_ID,
        name: "CRM Webhook",
        url: "https://crm.example/api/webhooks/fintech",
        events: ["fintech.volume.rolled_up", "fintech.milestone.reached"],
        ciphertext,
        keyVersion: 1,
        secretPrefix: "whsec_outbound",
        createdByUserId: USER_ID,
        nowMs: Date.now(),
      }),
      ...buildVolumeRollupOutboxStatements({
        tenantId: TENANT_ID,
        crmTenantId: CRM_TENANT_ID,
        crmCompanyId: CRM_COMPANY_ID,
        fintechAccountId: "55555555-5555-4555-8555-555555555555",
        periodKey: "2026-12",
        periodStartIso: "2026-12-01T00:00:00.000Z",
        periodEndIso: "2026-12-31T23:59:59.000Z",
        currency: "USD",
        minorUnitExponent: 2,
        settledVolumeMinor: 250000n,
        settledPayoutVolumeMinor: 100000n,
        txCount: 4,
        aggregateVersion: 1,
        correlationId: CORR_ID,
      }),
      ...buildMilestoneOutboxStatements({
        tenantId: TENANT_ID,
        crmTenantId: CRM_TENANT_ID,
        crmCompanyId: CRM_COMPANY_ID,
        fintechAccountId: "55555555-5555-4555-8555-555555555555",
        milestoneCode: "first_deposit",
        currency: "USD",
        minorUnitExponent: 2,
        amountMinor: 250000n,
        aggregateVersion: 1,
        correlationId: CORR_ID,
      }),
    ]);

    const seenKeys: string[] = [];
    const outcomes = await dispatchPendingOutboxBatch({
      batch,
      keyProvider,
      fetcher: async (_url, init) => {
        const hdrs = init.headers as Record<string, string>;
        seenKeys.push(hdrs["idempotency-key"] ?? "");
        return { status: 401 };
      },
    });
    expect(outcomes.every((o) => o.status === "dlq")).toBe(true);
    expect((await getSyncHealthSummary(batch, TENANT_ID)).syncState).toBe("failed");

    // Manual retry preserves exact original event_id / Idempotency-Key
    const firstId = outcomes[0]!.eventId;
    const requeued = await requeueDlqEvent({
      batch,
      actor,
      eventId: firstId,
      correlationId: CORR_ID,
    });
    expect(requeued.id).toBe(firstId);
    expect(requeued.status).toBe("pending");

    const retryOut = await dispatchPendingOutboxBatch({
      batch,
      keyProvider,
      fetcher: async (_url, init) => {
        const hdrs = init.headers as Record<string, string>;
        seenKeys.push(hdrs["idempotency-key"] ?? "");
        return { status: 200 };
      },
    });
    expect(retryOut.find((r) => r.eventId === firstId)?.status).toBe("delivered");
    expect(seenKeys.filter((k) => k === firstId)).toHaveLength(2);
  });
});
