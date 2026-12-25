import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { assertD1SafeParams } from "@/db/batch";
import { loadTenantOverview } from "@/app/api/workspaces/[tenantId]/overview/route";
import { searchTenantEntities } from "@/app/api/workspaces/[tenantId]/search/route";
import { runSandboxDemoCrmWon } from "@/app/api/workspaces/[tenantId]/webhooks/demo-crm-won/route";

const TENANT_A = "10000000-0000-4000-8000-000000000001";
const TENANT_B = "20000000-0000-4000-8000-000000000002";
const USER_A = "30000000-0000-4000-8000-000000000001";
const CORR_ID = "44444444-4444-4444-8444-444444444444";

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
      `INSERT INTO "tenants" ("id","name","slug","created_at","updated_at") VALUES (?, 'Acme Treasury', 'acme', ?, ?)`,
    )
    .run(TENANT_A, now, now);
  client
    .prepare(
      `INSERT INTO "tenants" ("id","name","slug","created_at","updated_at") VALUES (?, 'Globex Corp', 'globex', ?, ?)`,
    )
    .run(TENANT_B, now, now);
  client
    .prepare(
      `INSERT INTO "user" ("id","name","email","email_verified","created_at","updated_at") VALUES (?, 'Owner', 'owner@acme.test', 1, ?, ?)`,
    )
    .run(USER_A, now, now);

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

describe("Wave A Live Overview, Search & Demo Bridge APIs", () => {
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

  it("returns zeroed live overview for empty tenant and aggregates live DB records after demo-crm-won", async () => {
    const empty = await loadTenantOverview(batch, TENANT_A);
    expect(empty.kpis.liquidityByCurrency).toEqual([]);
    expect(empty.kpis.pendingApprovalsCount).toBe(0);
    expect(empty.kpis.openExceptionsCount).toBe(0);
    expect(empty.kpis.ledgerSealHealthy).toBe(true);
    expect(empty.crmSync.linkedAccounts).toHaveLength(0);

    // Trigger real CRM deal.closed_won onboarding flow into TENANT_A
    const first = await runSandboxDemoCrmWon({
      batch,
      fintechTenantId: TENANT_A,
      correlationId: CORR_ID,
      rawInput: {
        companyName: "Northwind Logistics Ltd",
        currency: "USD",
        contractValueMinor: "5000000",
        eventId: "evt_01JFX9Q8A2K3M4N5P6Q7R8S9D1",
      },
    });
    expect(first.outcome.status).toBe("applied");
    expect(first.account?.display_name).toBe("Northwind Logistics Ltd");

    // Replaying same eventId is idempotent (duplicate)
    const dup = await runSandboxDemoCrmWon({
      batch,
      fintechTenantId: TENANT_A,
      correlationId: CORR_ID,
      rawInput: {
        companyName: "Northwind Logistics Ltd",
        currency: "USD",
        contractValueMinor: "5000000",
        eventId: "evt_01JFX9Q8A2K3M4N5P6Q7R8S9D1",
      },
    });
    expect(dup.outcome.status).toBe("duplicate");
    expect(dup.account?.id).toBe(first.account?.id);

    // Live overview reflects new account, USD wallet, KYB draft, and CRM link
    const live = await loadTenantOverview(batch, TENANT_A);
    expect(live.wallets).toHaveLength(1);
    expect(live.kpis.liquidityByCurrency[0]?.currency).toBe("USD");
    expect(live.crmSync.linkedAccounts).toHaveLength(1);
    expect(live.kybReview.items).toHaveLength(1);

    // Cross-tenant isolation: TENANT_B stays completely empty!
    const otherOverview = await loadTenantOverview(batch, TENANT_B);
    expect(otherOverview.wallets).toHaveLength(0);
    expect(otherOverview.crmSync.linkedAccounts).toHaveLength(0);
  });

  it("scopes Command-K search strictly to tenantId and escapes LIKE wildcards", async () => {
    await runSandboxDemoCrmWon({
      batch,
      fintechTenantId: TENANT_A,
      correlationId: CORR_ID,
      rawInput: {
        companyName: "Meridian Freight Corp",
        crmDealId: "88888888-8888-4888-8888-888888888881",
        crmCompanyId: "66666666-6666-4666-8666-666666666661",
        eventId: "evt_01JFX9Q8A2K3M4N5P6Q7R8S9D2",
      },
    });

    const hitA = await searchTenantEntities(batch, TENANT_A, "Meridian");
    expect(hitA.accounts).toHaveLength(1);
    expect(hitA.kyb).toHaveLength(1);

    const missB = await searchTenantEntities(batch, TENANT_B, "Meridian");
    expect(missB.accounts).toHaveLength(0);
    expect(missB.kyb).toHaveLength(0);

    // Wildcard `%` must not match everything
    const wildcard = await searchTenantEntities(batch, TENANT_A, "%");
    expect(wildcard.accounts).toHaveLength(0);
  });
});
