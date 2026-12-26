import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fintechToCrmEventSchema } from "@contracts/v1";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { assertD1SafeParams } from "@/db/batch";
import {
  createMockKybProvider,
  ProviderTimeoutError,
} from "@/lib/providers/kyb";
import { createMockPayoutProvider } from "@/lib/providers/payout";
import {
  createAccount,
  createWallet,
  getAccountWithWallets,
  updateAccountStatus,
} from "@/modules/accounts-wallets";
import type { FintechActor } from "@/modules/auth-rbac";
import {
  submitKybApplication,
  transitionKybApplication,
} from "@/modules/kyc-kyb-onboarding";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_TENANT_ID = "99999999-9999-4999-8999-999999999999";
const CRM_TENANT_ID = "11111111-1111-4111-8111-111111111111";
const CRM_COMPANY_ID = "66666666-6666-4666-8666-666666666666";
const CRM_DEAL_ID = "77777777-7777-4777-8777-777777777777";
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CORR_ID = "44444444-4444-4444-8444-444444444444";

const actor: FintechActor = {
  userId: USER_ID,
  tenantId: TENANT_ID,
  membershipId: "mem-test-1",
  name: "Owner",
  role: "OWNER",
  sessionId: "sess-test-1",
  twoFactorEnabled: false,
  lastStepUpAtMs: Date.now(),
  revokedAtMs: null,
};

function createTestDb(): { client: DatabaseSync; batch: DbBatchPort } {
  const client = new DatabaseSync(":memory:");
  client.exec("PRAGMA foreign_keys = ON;");
  const m0 = readFileSync(
    resolve(process.cwd(), "src/db/migrations/0000_f0_f1_core.sql"),
    "utf8",
  );
  const m1 = readFileSync(
    resolve(process.cwd(), "src/db/migrations/0001_f2_f3_domain.sql"),
    "utf8",
  );
  client.exec(m0);
  client.exec(m1);

  const now = Date.now();
  client
    .prepare(
      `INSERT INTO "tenants" ("id", "name", "slug", "created_at", "updated_at") VALUES (?, ?, ?, ?, ?)`,
    )
    .run(TENANT_ID, "Acme Treasury", "acme-treasury", now, now);
  client
    .prepare(
      `INSERT INTO "tenants" ("id", "name", "slug", "created_at", "updated_at") VALUES (?, ?, ?, ?, ?)`,
    )
    .run(OTHER_TENANT_ID, "Other Tenant", "other-tenant", now, now);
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
        const results = [];
        for (const s of statements) {
          const safe = assertD1SafeParams(s.params);
          const info = client.prepare(s.sql).run(...safe);
          results.push({
            changes: Number(info.changes),
            lastInsertRowid: Number(info.lastInsertRowid),
          });
        }
        client.exec("COMMIT;");
        return results;
      } catch (err) {
        client.exec("ROLLBACK;");
        throw err;
      }
    },
    async queryAll<T>(sqlText: string, params: readonly unknown[] = []) {
      const safe = assertD1SafeParams(params);
      return client.prepare(sqlText).all(...safe) as unknown as T[];
    },
    async queryFirst<T>(sqlText: string, params: readonly unknown[] = []) {
      const safe = assertD1SafeParams(params);
      return (client.prepare(sqlText).get(...safe) as unknown as T) ?? null;
    },
  };

  return { client, batch };
}

describe("accounts-wallets & kyc-kyb-onboarding (F1/F2)", () => {
  let client: DatabaseSync;
  let batch: DbBatchPort;

  beforeEach(() => {
    const ctx = createTestDb();
    client = ctx.client;
    batch = ctx.batch;
  });

  afterEach(() => {
    client.close();
  });

  it("creates account + wallet + paired :available/:held ledger rows + balance rows + valid CRM outbox event", async () => {
    const created = await createAccount({
      batch,
      actor,
      input: {
        displayName: "Northwind Treasury",
        crmTenantId: CRM_TENANT_ID,
        crmCompanyId: CRM_COMPANY_ID,
        crmDealId: CRM_DEAL_ID,
        primaryCurrency: "USD",
      },
      idempotencyKey: "idem-acct-create-001",
      correlationId: CORR_ID,
    });

    expect(created.replayed).toBe(false);
    expect(created.status).toBe(201);
    const walletId = created.data.wallets![0]!.id;

    // Verify paired ledger accounts + companion balance rows exist
    const ledgerCount = await batch.queryFirst<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM "ledger_accounts" WHERE "tenant_id" = ? AND "wallet_id" = ?`,
      [TENANT_ID, walletId],
    );
    const balCount = await batch.queryFirst<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM "ledger_account_balances" WHERE "tenant_id" = ?`,
      [TENANT_ID],
    );
    expect(ledgerCount?.cnt).toBe(2);
    expect(balCount?.cnt).toBe(2);

    // Outbox payload validates against contracts/v1!
    const outbox = await batch.queryFirst<{ payload_json: string }>(
      `SELECT "payload_json" FROM "outbox_events" WHERE "tenant_id" = ? LIMIT 1`,
      [TENANT_ID],
    );
    expect(outbox).not.toBeNull();
    const parsed = fintechToCrmEventSchema.safeParse(JSON.parse(outbox!.payload_json));
    expect(parsed.success).toBe(true);

    // Replay returns same DTO with zero duplicates
    const replay = await createAccount({
      batch,
      actor,
      input: {
        displayName: "Northwind Treasury",
        crmTenantId: CRM_TENANT_ID,
        crmCompanyId: CRM_COMPANY_ID,
        crmDealId: CRM_DEAL_ID,
        primaryCurrency: "USD",
      },
      idempotencyKey: "idem-acct-create-001",
      correlationId: CORR_ID,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.data.id).toBe(created.data.id);

    // Cross-tenant isolation (404)
    await expect(
      getAccountWithWallets(batch, OTHER_TENANT_ID, created.data.id),
    ).rejects.toThrow("Account not found");

    // Multi-currency EUR wallet addition
    const eurWallet = await createWallet({
      batch,
      actor,
      input: { fintechAccountId: created.data.id, currency: "EUR" },
      idempotencyKey: "idem-wallet-eur-001",
      correlationId: CORR_ID,
    });
    expect(eurWallet.data.currency).toBe("EUR");
    expect(eurWallet.data.availableBalanceMinor).toBe("0");

    // Freeze account transitions cleanly + emits status_changed outbox event
    const frozen = await updateAccountStatus({
      batch,
      actor,
      accountId: created.data.id,
      input: { status: "frozen", reasonCode: "manual_hold" },
      correlationId: CORR_ID,
    });
    expect(frozen.status).toBe("frozen");
  });

  it("T-PRV-01: deduplicates KYB drafts per CRM deal and emits valid fintech.kyc.status_changed", async () => {
    const acct = await createAccount({
      batch,
      actor,
      input: {
        displayName: "Acme Corp",
        crmTenantId: CRM_TENANT_ID,
        crmCompanyId: CRM_COMPANY_ID,
        crmDealId: CRM_DEAL_ID,
        primaryCurrency: "USD",
      },
      idempotencyKey: "idem-acct-kyb-001",
      correlationId: CORR_ID,
    });

    const first = await submitKybApplication({
      batch,
      actor,
      input: {
        fintechAccountId: acct.data.id,
        legalName: "Acme Corp [REVIEW]",
        countryCode: "US",
        beneficialOwnerCount: 2,
        crmTenantId: CRM_TENANT_ID,
        crmDealId: CRM_DEAL_ID,
        crmCompanyId: CRM_COMPANY_ID,
        submitImmediately: true,
      },
      idempotencyKey: "idem-kyb-001",
      correlationId: CORR_ID,
    });
    expect(first.data.status).toBe("under_review");

    // Different idempotency key for SAME CRM deal returns existing row (no duplicate)
    const dup = await submitKybApplication({
      batch,
      actor,
      input: {
        fintechAccountId: acct.data.id,
        legalName: "Acme Corp [REVIEW]",
        countryCode: "US",
        beneficialOwnerCount: 2,
        crmTenantId: CRM_TENANT_ID,
        crmDealId: CRM_DEAL_ID,
        crmCompanyId: CRM_COMPANY_ID,
        submitImmediately: true,
      },
      idempotencyKey: "idem-kyb-002",
      correlationId: CORR_ID,
    });
    expect(dup.replayed).toBe(true);
    expect(dup.data.id).toBe(first.data.id);

    // Transition under_review -> approved activates pending account & emits valid contract event
    const approved = await transitionKybApplication({
      batch,
      actor,
      applicationId: first.data.id,
      input: {
        status: "approved",
        tier: "verified",
        reasonCode: "none",
        rationale: "Verified beneficial ownership and registration documents cleanly.",
        docsVerified: true,
        uboVerified: true,
        sanctionsChecked: true,
      },
      correlationId: CORR_ID,
    });
    expect(approved.status).toBe("approved");

    const refreshedAcct = await getAccountWithWallets(batch, TENANT_ID, acct.data.id);
    expect(refreshedAcct.status).toBe("active");
    expect(refreshedAcct.kycStatus).toBe("approved");

    const kycEvents = await batch.queryAll<{ payload_json: string }>(
      `SELECT "payload_json" FROM "outbox_events" WHERE "event_type" = 'fintech.kyc.status_changed' ORDER BY "aggregate_version" ASC`,
    );
    expect(kycEvents).toHaveLength(2);
    for (const row of kycEvents) {
      expect(
        fintechToCrmEventSchema.safeParse(JSON.parse(row.payload_json)).success,
      ).toBe(true);
    }
  });

  it("T-PRV-02 / T-PRV-06 / T-PRV-07 / T-PRV-09: Mock KYB & Payout deterministic fault matrix and sandbox guard", async () => {
    const kyb = createMockKybProvider(true);
    const base = {
      applicationId: "33333333-3333-4333-8333-333333333333",
      tenantId: TENANT_ID,
      fintechAccountId: "55555555-5555-4555-8555-555555555555",
      countryCode: "US",
    };

    expect((await kyb.submitApplication({ ...base, idempotencyKey: "k1", legalName: "Clean LLC" })).status).toBe("approved");
    expect((await kyb.submitApplication({ ...base, idempotencyKey: "k2", legalName: "X [REVIEW]" })).status).toBe("under_review");
    expect((await kyb.submitApplication({ ...base, idempotencyKey: "k3", legalName: "X [DOC_EXPIRED]" })).reasonCode).toBe("doc_expired");
    expect((await kyb.submitApplication({ ...base, idempotencyKey: "k4", legalName: "X [UBO_MISSING]" })).reasonCode).toBe("ubo_incomplete");
    expect((await kyb.submitApplication({ ...base, idempotencyKey: "k5", legalName: "X [SANCTIONS]" })).reasonCode).toBe("sanctions_hit_review");
    expect((await kyb.submitApplication({ ...base, idempotencyKey: "k6", legalName: "X [REJECT]" })).status).toBe("rejected");
    await expect(
      kyb.submitApplication({ ...base, idempotencyKey: "k7", legalName: "X [TIMEOUT]" }),
    ).rejects.toBeInstanceOf(ProviderTimeoutError);

    // Sandbox fail-closed
    expect(() => createMockKybProvider(false)).toThrow();
    expect(() => createMockPayoutProvider(false)).toThrow();

    // Payout timeout idempotency + post-settlement cancel denial
    const payout = createMockPayoutProvider(true);
    await expect(
      payout.initiatePayout({
        transferId: "11111111-1111-4111-8111-111111111111",
        tenantId: TENANT_ID,
        idempotencyKey: "pay-timeout-1",
        currency: "USD",
        amountMinor: 5000n,
        minorUnitExponent: 2,
        beneficiaryToken: "tok_timeout_abc",
        referenceNote: "test",
      }),
    ).rejects.toBeInstanceOf(ProviderTimeoutError);

    const retried = await payout.initiatePayout({
      transferId: "11111111-1111-4111-8111-111111111111",
      tenantId: TENANT_ID,
      idempotencyKey: "pay-timeout-1",
      currency: "USD",
      amountMinor: 5000n,
      minorUnitExponent: 2,
      beneficiaryToken: "tok_timeout_abc",
      referenceNote: "test",
    });
    expect(retried.state).toBe("processing");

    const settled = await payout.initiatePayout({
      transferId: "22222222-2222-4222-8222-222222222222",
      tenantId: TENANT_ID,
      idempotencyKey: "pay-sync-1",
      currency: "USD",
      amountMinor: 1000n,
      minorUnitExponent: 2,
      beneficiaryToken: "tok_settle_sync_xyz",
      referenceNote: "sync",
    });
    expect(settled.state).toBe("settled");
    const cancelDenied = await payout.cancelPayout(settled.providerPayoutRef, "c-1");
    expect(cancelDenied.accepted).toBe(false);
    expect(cancelDenied.state).toBe("settled");
  });
});
