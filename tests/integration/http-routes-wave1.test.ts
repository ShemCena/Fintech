import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeLocalDb, getBatchPort } from "@/db";
import { createNodeSqliteAdapter } from "@/db/adapters/node-sqlite";
import { hmacSha256Hex } from "@/lib/crypto";
import { resetEnvCacheForTests } from "@/lib/env";
import { createStaticKeyProvider, sealSecret } from "@/lib/secret-box";
import {
  buildWalletLedgerPairStatements,
  ensureSystemAccount,
  postJournalBatch,
} from "@/modules/double-entry-ledger";
import { createDraftTransfer, transitionTransfer } from "@/modules/transfers-payouts";
import { runMigrations } from "../../scripts/migrate.mjs";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const CRM_TENANT_ID = "22222222-2222-4222-8222-222222222222";
const USER_OWNER = "33333333-3333-4333-8333-333333333333";
const WALLET_ID = "44444444-4444-4444-8444-444444444444";
const CORR_ID = "55555555-5555-4555-8555-555555555555";
const KEK = "49633cdbcce317d89d2d628205975aafb111464bc06e06309c6320dbff8c608e";

vi.mock("@/modules/auth-rbac", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/auth-rbac")>();
  return {
    ...actual,
    requireTenantActor: vi.fn(async (_req: Request, tenantId: string) => ({
      sessionId: "sess-http-test",
      userId: USER_OWNER,
      name: "Owner",
      tenantId,
      membershipId: "mem-http-test",
      role: "OWNER",
      twoFactorEnabled: false,
      lastStepUpAtMs: Date.now(),
      revokedAtMs: null,
    })),
  };
});

describe("Wave 1 HTTP route regression tests", () => {
  let tempDir = "";
  let prevEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "fintech-http-wave1-"));
    const dbPath = join(tempDir, "test.sqlite");
    const dbUrl = `file:${dbPath.replace(/\\/g, "/")}`;

    prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
      AUDIT_IP_SALT: process.env.AUDIT_IP_SALT,
      WEBHOOK_SIGNING_KEK: process.env.WEBHOOK_SIGNING_KEK,
      CRM_APP_URL: process.env.CRM_APP_URL,
      FINTECH_APP_URL: process.env.FINTECH_APP_URL,
      SANDBOX_MODE: process.env.SANDBOX_MODE,
    };

    process.env.DATABASE_URL = dbUrl;
    process.env.BETTER_AUTH_SECRET = "a".repeat(64);
    process.env.BETTER_AUTH_URL = "http://localhost:3001";
    process.env.AUDIT_IP_SALT = "b".repeat(64);
    process.env.WEBHOOK_SIGNING_KEK = KEK;
    process.env.CRM_APP_URL = "http://localhost:3000";
    process.env.FINTECH_APP_URL = "http://localhost:3001";
    process.env.SANDBOX_MODE = "true";
    resetEnvCacheForTests();
    closeLocalDb();

    const handle = createNodeSqliteAdapter(dbUrl);
    runMigrations(handle.client, resolve(process.cwd(), "src/db/migrations"));
    const now = Date.now();
    await handle.port.executeBatch([
      {
        sql: `INSERT INTO tenants (id, slug, name, default_currency, created_at, updated_at) VALUES (?, 'acme', 'Acme', 'USD', ?, ?)`,
        params: [TENANT_ID, now, now],
      },
      {
        sql: `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Owner', 'owner@acme.test', 1, ?, ?)`,
        params: [USER_OWNER, now, now],
      },
      {
        sql: `INSERT INTO tenant_transfer_limits (id, tenant_id, currency, per_tx_limit_minor, daily_limit_minor, approval_threshold_minor, updated_by_user_id)
              VALUES (?, ?, 'USD', 100000, 500000, 10000, ?)`,
        params: [randomUUID(), TENANT_ID, USER_OWNER],
      },
    ]);
    handle.close();
  });

  afterEach(() => {
    closeLocalDb();
    Object.assign(process.env, prevEnv);
    resetEnvCacheForTests();
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("P0-1: GET ledger/journals?view=accounts, ?view=entries, and GET ledger/journals/[journalId] return 200 with full details", async () => {
    const batch = getBatchPort();
    const cash = await ensureSystemAccount(batch, {
      tenantId: TENANT_ID,
      code: "platform_cash_clearing:USD",
      name: "Cash Clearing",
      accountType: "asset",
      currency: "USD",
      allowNegative: true,
    });
    const pair = buildWalletLedgerPairStatements({
      tenantId: TENANT_ID,
      walletId: WALLET_ID,
      currency: "USD",
    });
    await batch.executeBatch(pair.statements);
    const posted = await postJournalBatch(batch, {
      tenantId: TENANT_ID,
      journalType: "funding",
      currency: "USD",
      referenceType: "seed",
      referenceId: "seed-1",
      idempotencyKey: "http-p01-fund",
      description: "Opening deposit",
      correlationId: CORR_ID,
      lines: [
        { accountId: cash.id, direction: "debit", amountMinor: 5000n, currency: "USD" },
        { accountId: pair.ids.availableAccountId, direction: "credit", amountMinor: 5000n, currency: "USD" },
      ],
    });

    const { GET: listJournals } = await import(
      "@/app/api/workspaces/[tenantId]/ledger/journals/route"
    );
    const { GET: getJournalDetail } = await import(
      "@/app/api/workspaces/[tenantId]/ledger/journals/[journalId]/route"
    );

    const acctsRes = await listJournals(
      new NextRequest(`http://localhost:3001/api/workspaces/${TENANT_ID}/ledger/journals?view=accounts&limit=10`),
      { params: Promise.resolve({ tenantId: TENANT_ID }) },
    );
    expect(acctsRes.status).toBe(200);
    const acctsJson = (await acctsRes.json()) as {
      data: { items: Array<{ type: string; code: string; balanceMinor: string }>; totalCount: number; hasMore: boolean };
    };
    expect(acctsJson.data.items.length).toBeGreaterThanOrEqual(3);
    expect(acctsJson.data.totalCount).toBe(acctsJson.data.items.length);
    expect(acctsJson.data.items.every((a) => typeof a.type === "string" && a.type.length > 0)).toBe(true);

    const entriesRes = await listJournals(
      new NextRequest(`http://localhost:3001/api/workspaces/${TENANT_ID}/ledger/journals?view=entries&limit=10`),
      { params: Promise.resolve({ tenantId: TENANT_ID }) },
    );
    expect(entriesRes.status).toBe(200);
    const entriesJson = (await entriesRes.json()) as {
      data: { items: Array<{ direction: string; amountMinor: string }>; totalCount: number };
    };
    expect(entriesJson.data.items).toHaveLength(2);
    expect(entriesJson.data.totalCount).toBe(2);

    const listRes = await listJournals(
      new NextRequest(`http://localhost:3001/api/workspaces/${TENANT_ID}/ledger/journals?limit=10`),
      { params: Promise.resolve({ tenantId: TENANT_ID }) },
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      data: { items: Array<{ id: string; sealed: boolean; isReversed: boolean; approvalQueued: boolean }> };
    };
    expect(listJson.data.items[0]?.sealed).toBe(true);
    expect(listJson.data.items[0]?.isReversed).toBe(false);
    expect(listJson.data.items[0]?.approvalQueued).toBe(false);

    const detailRes = await getJournalDetail(
      new NextRequest(`http://localhost:3001/api/workspaces/${TENANT_ID}/ledger/journals/${posted.journalId}`),
      { params: Promise.resolve({ tenantId: TENANT_ID, journalId: posted.journalId }) },
    );
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      data: {
        journal: { id: string; sealed: boolean };
        entries: Array<{ direction: string; amountMinor: string; accountCode: string }>;
        seal: { balanced: boolean; totalDebitMinor: string; totalCreditMinor: string } | null;
        reversalStatus: { isReversed: boolean; approvalQueued: boolean };
      };
    };
    expect(detailJson.data.entries).toHaveLength(2);
    expect(detailJson.data.seal?.balanced).toBe(true);
    expect(detailJson.data.seal?.totalDebitMinor).toBe("5000");
    expect(detailJson.data.reversalStatus.isReversed).toBe(false);
  });

  it("P0-5: GET transfers/[transferId] returns camelCase events DTO", async () => {
    const batch = getBatchPort();
    const cash = await ensureSystemAccount(batch, {
      tenantId: TENANT_ID,
      code: "platform_cash_clearing:USD",
      name: "Cash Clearing",
      accountType: "asset",
      currency: "USD",
      allowNegative: true,
    });
    const pair = buildWalletLedgerPairStatements({
      tenantId: TENANT_ID,
      walletId: WALLET_ID,
      currency: "USD",
    });
    await batch.executeBatch(pair.statements);
    await postJournalBatch(batch, {
      tenantId: TENANT_ID,
      journalType: "funding",
      currency: "USD",
      referenceType: "seed",
      referenceId: "seed-tr",
      idempotencyKey: "http-p05-fund",
      description: "Opening",
      correlationId: CORR_ID,
      lines: [
        { accountId: cash.id, direction: "debit", amountMinor: 5000n, currency: "USD" },
        { accountId: pair.ids.availableAccountId, direction: "credit", amountMinor: 5000n, currency: "USD" },
      ],
    });
    let tr = await createDraftTransfer(batch, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_ID,
      sourceAvailableAccountId: pair.ids.availableAccountId,
      sourceHeldAccountId: pair.ids.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 1000n,
      currency: "USD",
      idempotencyKey: "http-p05-tr",
      makerUserId: USER_OWNER,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(batch, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "submit",
      actorId: USER_OWNER,
      correlationId: CORR_ID,
    });

    const { GET: getTransfer } = await import(
      "@/app/api/workspaces/[tenantId]/transfers/[transferId]/route"
    );
    const res = await getTransfer(
      new NextRequest(`http://localhost:3001/api/workspaces/${TENANT_ID}/transfers/${tr.id}`),
      { params: Promise.resolve({ tenantId: TENANT_ID, transferId: tr.id }) },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: {
        events: Array<{
          fromStatus: string | null;
          toStatus: string;
          aggregateVersion: number;
          actorUserId: string | null;
          occurredAt: string;
        }>;
      };
    };
    expect(json.data.events).toHaveLength(2);
    expect(json.data.events[1]?.fromStatus).toBe("draft");
    expect(json.data.events[1]?.toStatus).toBe("initiated");
    expect(json.data.events[1]?.aggregateVersion).toBe(2);
    expect(json.data.events[1]?.actorUserId).toBe(USER_OWNER);
    expect(json.data.events[1]?.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("P0-6: POST webhooks/demo-crm-won returns flat accountId alongside account", async () => {
    const { POST: demoWon } = await import(
      "@/app/api/workspaces/[tenantId]/webhooks/demo-crm-won/route"
    );
    const res = await demoWon(
      new NextRequest(`http://localhost:3001/api/workspaces/${TENANT_ID}/webhooks/demo-crm-won`, {
        method: "POST",
        headers: {
          origin: "http://localhost:3001",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          companyName: "HTTP Bridge Test Co",
          eventId: "evt_01JFX9Q8A2K3M4N5P6Q7R8S9H1",
        }),
      }),
      { params: Promise.resolve({ tenantId: TENANT_ID }) },
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      data: { accountId: string; account: { id: string } };
    };
    expect(json.data.accountId).toBeTruthy();
    expect(json.data.accountId).toBe(json.data.account.id);
  });

  it("P1-7b: POST /api/webhooks/crm verifies previous_secret_ciphertext across distinct key versions during overlap window", async () => {
    const batch = getBatchPort();
    const epId = randomUUID();
    const prevSecret = "whsec_prev_rotation_secret_12345";
    const currSecret = "whsec_curr_rotation_secret_12345";
    const kp = createStaticKeyProvider({ 1: KEK, 2: KEK });
    const prevCt = await sealSecret(
      prevSecret,
      { tenantId: TENANT_ID, endpointId: epId, keyVersion: 1 },
      kp,
    );
    const currCt = await sealSecret(
      currSecret,
      { tenantId: TENANT_ID, endpointId: epId, keyVersion: 2 },
      kp,
    );
    const now = Date.now();
    await batch.executeBatch([
      {
        sql: `INSERT INTO webhook_endpoints (
                id, tenant_id, name, url, events_json,
                signing_secret_ciphertext, signing_secret_key_version,
                previous_secret_ciphertext, previous_secret_key_version, previous_secret_expires_at,
                secret_prefix, is_active, created_by_user_id, created_at, updated_at
              ) VALUES (?, ?, 'CRM', 'http://localhost:3000/api/webhooks/fintech', '["crm.deal.closed_won"]',
                        ?, 2, ?, 1, ?, 'whsec_cu', 1, ?, ?, ?)`,
        params: [epId, TENANT_ID, currCt, prevCt, now + 86_400_000, USER_OWNER, now, now],
      },
    ]);

    const eventId = "evt_01JFX9Q8A2K3M4N5P6Q7R8S9R1";
    const ts = String(Math.floor(now / 1000));
    const rawBody = JSON.stringify({
      event_id: eventId,
      event_type: "crm.deal.closed_won",
      schema_version: "1",
      occurred_at: new Date(now).toISOString(),
      source: "crm",
      tenant_id: CRM_TENANT_ID,
      crm_tenant_id: CRM_TENANT_ID,
      aggregate_type: "crm_deal",
      aggregate_id: "77777777-7777-4777-8777-777777777777",
      aggregate_version: 1,
      correlation_id: CORR_ID,
      data: {
        crm_deal_id: "77777777-7777-4777-8777-777777777777",
        crm_company_id: "66666666-6666-4666-8666-666666666666",
        company_name: "Rotation Overlap LLC",
        company_domain: "rotation.example",
        primary_contact_id: null,
        contract_value_minor: "5000000",
        currency: "USD",
        minor_unit_exponent: 2,
        crm_owner_user_id: null,
        closed_at: new Date(now).toISOString(),
      },
    });
    const prevSig = `sha256=${await hmacSha256Hex(prevSecret, `${ts}.${rawBody}`)}`;

    const { POST: inboundCrm } = await import("@/app/api/webhooks/crm/route");
    const res = await inboundCrm(
      new NextRequest("http://localhost:3001/api/webhooks/crm", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-endpoint-id": epId,
          "x-webhook-id": eventId,
          "x-signature-timestamp": ts,
          "x-signature-256": prevSig,
        },
        body: rawBody,
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { status: string } };
    expect(json.data.status).toBe("applied");
  });
});
