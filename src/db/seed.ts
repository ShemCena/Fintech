// Idempotent Sandbox Seed (`npm run db:seed` / `npx tsx src/db/seed.ts`)
// Seeds 2 isolated tenants (acme-treasury, globex-treasury), 4 Acme users (pw: Password123!),
// business accounts, USD/EUR/GBP wallets funded via balanced opening journals,
// static transfer limits, KYB cases, 1 settled transfer, and 1 pending_approval transfer.

import fs from "node:fs";
import path from "node:path";
import { hashPassword } from "better-auth/crypto";
import { createNodeSqliteAdapter } from "@/db/adapters/node-sqlite";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { toSafeDbInt } from "@/lib/codecs";
import { getEnv } from "@/lib/env";
import { getCurrencyMeta } from "@/lib/money";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import {
  buildCreateApprovalRequestStatement,
  buildUpsertTransferLimitStatement,
  computeApprovalPayloadHash,
} from "@/modules/risk-and-approvals";

const SEED_NOW_MS = 1_766_620_800_000; // Deterministic timestamp for idempotency

const IDS = {
  tenantAcme: "10000000-0000-4000-8000-000000000001",
  tenantGlobex: "20000000-0000-4000-8000-000000000002",

  userOwner: "30000000-0000-4000-8000-000000000001",
  userFinance: "30000000-0000-4000-8000-000000000002",
  userChecker: "30000000-0000-4000-8000-000000000003",
  userViewer: "30000000-0000-4000-8000-000000000004",

  faAcmeOps: "40000000-0000-4000-8000-000000000001",
  faAcmeVendor: "40000000-0000-4000-8000-000000000002",
  faGlobexOps: "40000000-0000-4000-8000-000000000003",

  walletAcmeUsd: "50000000-0000-4000-8000-000000000001",
  walletAcmeEur: "50000000-0000-4000-8000-000000000002",
  walletAcmeGbp: "50000000-0000-4000-8000-000000000003",
  walletAcmeVendorUsd: "50000000-0000-4000-8000-000000000004",
  walletGlobexUsd: "50000000-0000-4000-8000-000000000005",

  kybAcmeOps: "60000000-0000-4000-8000-000000000001",
  kybAcmeVendor: "60000000-0000-4000-8000-000000000002",

  trSettled: "70000000-0000-4000-8000-000000000001",
  trPending: "70000000-0000-4000-8000-000000000002",
  approvalPending: "80000000-0000-4000-8000-000000000001",
} as const;

function buildBalancedJournalStatements(params: {
  journalId: string;
  tenantId: string;
  journalType: "funding" | "settlement";
  currency: string;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  description: string;
  actorUserId: string;
  correlationId: string;
  debitAccountId: string;
  creditAccountId: string;
  debitAccountNormal: "debit" | "credit";
  creditAccountNormal: "debit" | "credit";
  amountMinor: bigint;
  postedAtMs: number;
}): BatchableStatement[] {
  const exp = getCurrencyMeta(params.currency).minorUnitExponent;
  const amt = toSafeDbInt(params.amountMinor, "amount_minor");
  const debitDelta = params.debitAccountNormal === "debit" ? amt : -amt;
  const creditDelta = params.creditAccountNormal === "credit" ? amt : -amt;

  return [
    {
      sql: `INSERT INTO "ledger_journals" (
              "id", "tenant_id", "journal_type", "currency", "minor_unit_exponent",
              "reference_type", "reference_id", "idempotency_key", "reverses_journal_id",
              "description", "actor_user_id", "correlation_id", "posted_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      params: [
        params.journalId,
        params.tenantId,
        params.journalType,
        params.currency,
        exp,
        params.referenceType,
        params.referenceId,
        params.idempotencyKey,
        params.description,
        params.actorUserId,
        params.correlationId,
        params.postedAtMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_entries" (
              "id", "tenant_id", "journal_id", "account_id", "entry_seq",
              "direction", "amount_minor", "currency", "minor_unit_exponent", "created_at"
            ) VALUES (?, ?, ?, ?, 0, 'debit', ?, ?, ?, ?)`,
      params: [
        `${params.journalId}-dr`,
        params.tenantId,
        params.journalId,
        params.debitAccountId,
        amt,
        params.currency,
        exp,
        params.postedAtMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_entries" (
              "id", "tenant_id", "journal_id", "account_id", "entry_seq",
              "direction", "amount_minor", "currency", "minor_unit_exponent", "created_at"
            ) VALUES (?, ?, ?, ?, 1, 'credit', ?, ?, ?, ?)`,
      params: [
        `${params.journalId}-cr`,
        params.tenantId,
        params.journalId,
        params.creditAccountId,
        amt,
        params.currency,
        exp,
        params.postedAtMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_journal_seals" (
              "journal_id", "tenant_id", "currency", "expected_entry_count",
              "total_debit_minor", "total_credit_minor", "sealed_at"
            ) VALUES (?, ?, ?, 2, ?, ?, ?)`,
      params: [
        params.journalId,
        params.tenantId,
        params.currency,
        amt,
        amt,
        params.postedAtMs,
      ],
    },
    {
      sql: `UPDATE "ledger_account_balances"
            SET "debit_total_minor" = "debit_total_minor" + ?,
                "balance_minor" = "balance_minor" + ?,
                "last_journal_id" = ?,
                "updated_at" = ?
            WHERE "account_id" = ? AND "tenant_id" = ?`,
      params: [
        amt,
        debitDelta,
        params.journalId,
        params.postedAtMs,
        params.debitAccountId,
        params.tenantId,
      ],
    },
    {
      sql: `UPDATE "ledger_account_balances"
            SET "credit_total_minor" = "credit_total_minor" + ?,
                "balance_minor" = "balance_minor" + ?,
                "last_journal_id" = ?,
                "updated_at" = ?
            WHERE "account_id" = ? AND "tenant_id" = ?`,
      params: [
        amt,
        creditDelta,
        params.journalId,
        params.postedAtMs,
        params.creditAccountId,
        params.tenantId,
      ],
    },
  ];
}

function buildLedgerAccountSeedStatements(params: {
  id: string;
  tenantId: string;
  walletId: string | null;
  code: string;
  name: string;
  accountType: "asset" | "liability" | "equity";
  currency: string;
}): BatchableStatement[] {
  const normalBalance =
    params.accountType === "asset" ? "debit" : "credit";
  const exp = getCurrencyMeta(params.currency).minorUnitExponent;
  return [
    {
      sql: `INSERT OR IGNORE INTO "ledger_accounts" (
              "id", "tenant_id", "wallet_id", "code", "name",
              "account_type", "normal_balance", "currency", "minor_unit_exponent",
              "allow_negative", "status", "created_at", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, ?)`,
      params: [
        params.id,
        params.tenantId,
        params.walletId,
        params.code,
        params.name,
        params.accountType,
        normalBalance,
        params.currency,
        exp,
        SEED_NOW_MS,
        SEED_NOW_MS,
      ],
    },
    {
      sql: `INSERT OR IGNORE INTO "ledger_account_balances" (
              "account_id", "tenant_id", "currency", "minor_unit_exponent",
              "allow_negative", "debit_total_minor", "credit_total_minor",
              "balance_minor", "last_journal_id", "updated_at"
            ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, NULL, ?)`,
      params: [params.id, params.tenantId, params.currency, exp, SEED_NOW_MS],
    },
  ];
}

export async function runSandboxSeed(batch: DbBatchPort): Promise<void> {
  const passwordHash = await hashPassword("Password123!");

  // 1. Tenants
  await batch.executeBatch([
    {
      sql: `INSERT OR IGNORE INTO "tenants" ("id","slug","name","status","default_currency","created_at","updated_at")
            VALUES (?, 'acme-treasury', 'Acme Treasury', 'active', 'USD', ?, ?)`,
      params: [IDS.tenantAcme, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "tenants" ("id","slug","name","status","default_currency","created_at","updated_at")
            VALUES (?, 'globex-treasury', 'Globex Treasury', 'active', 'USD', ?, ?)`,
      params: [IDS.tenantGlobex, SEED_NOW_MS, SEED_NOW_MS],
    },
  ]);

  // 2. Users + Better Auth credential accounts + Memberships
  const users: Array<{
    id: string;
    name: string;
    email: string;
    role: "OWNER" | "FINANCE" | "COMPLIANCE" | "VIEWER";
    tenantId: string;
  }> = [
    {
      id: IDS.userOwner,
      name: "Acme Owner",
      email: "owner@acme.test",
      role: "OWNER",
      tenantId: IDS.tenantAcme,
    },
    {
      id: IDS.userFinance,
      name: "Acme Finance",
      email: "finance@acme.test",
      role: "FINANCE",
      tenantId: IDS.tenantAcme,
    },
    {
      id: IDS.userChecker,
      name: "Acme Checker",
      email: "checker@acme.test",
      role: "COMPLIANCE",
      tenantId: IDS.tenantAcme,
    },
    {
      id: IDS.userViewer,
      name: "Acme Viewer",
      email: "viewer@acme.test",
      role: "VIEWER",
      tenantId: IDS.tenantAcme,
    },
  ];

  const userStmts: BatchableStatement[] = [];
  for (const u of users) {
    userStmts.push(
      {
        sql: `INSERT OR IGNORE INTO "user" ("id","name","email","email_verified","two_factor_enabled","created_at","updated_at")
              VALUES (?, ?, ?, 1, 0, ?, ?)`,
        params: [u.id, u.name, u.email, SEED_NOW_MS, SEED_NOW_MS],
      },
      {
        sql: `INSERT OR IGNORE INTO "account" ("id","account_id","provider_id","user_id","password","created_at","updated_at")
              VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
        params: [`acc-${u.id}`, u.id, u.id, passwordHash, SEED_NOW_MS, SEED_NOW_MS],
      },
      {
        sql: `INSERT OR IGNORE INTO "memberships" ("id","tenant_id","user_id","role","status","created_at","updated_at")
              VALUES (?, ?, ?, ?, 'active', ?, ?)`,
        params: [`mem-${u.id}`, u.tenantId, u.id, u.role, SEED_NOW_MS, SEED_NOW_MS],
      },
      {
        sql: `INSERT OR IGNORE INTO "user_security_state" ("user_id","two_factor_enabled","updated_at")
              VALUES (?, 0, ?)`,
        params: [u.id, SEED_NOW_MS],
      },
    );
  }
  await batch.executeBatch(userStmts);

  // 3. Business accounts & multi-currency wallets
  await batch.executeBatch([
    {
      sql: `INSERT OR IGNORE INTO "fintech_accounts" ("id","tenant_id","display_name","status","kyc_status","kyc_tier","aggregate_version","created_at","updated_at")
            VALUES (?, ?, 'Acme Operating', 'active', 'approved', 'verified', 1, ?, ?)`,
      params: [IDS.faAcmeOps, IDS.tenantAcme, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "fintech_accounts" ("id","tenant_id","display_name","status","kyc_status","kyc_tier","aggregate_version","created_at","updated_at")
            VALUES (?, ?, 'Acme Vendor Reserve', 'pending', 'under_review', 'basic', 1, ?, ?)`,
      params: [IDS.faAcmeVendor, IDS.tenantAcme, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "fintech_accounts" ("id","tenant_id","display_name","status","kyc_status","kyc_tier","aggregate_version","created_at","updated_at")
            VALUES (?, ?, 'Globex Operating', 'active', 'approved', 'verified', 1, ?, ?)`,
      params: [IDS.faGlobexOps, IDS.tenantGlobex, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "wallets" ("id","tenant_id","fintech_account_id","currency","minor_unit_exponent","status","created_at","updated_at")
            VALUES (?, ?, ?, 'USD', 2, 'active', ?, ?)`,
      params: [IDS.walletAcmeUsd, IDS.tenantAcme, IDS.faAcmeOps, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "wallets" ("id","tenant_id","fintech_account_id","currency","minor_unit_exponent","status","created_at","updated_at")
            VALUES (?, ?, ?, 'EUR', 2, 'active', ?, ?)`,
      params: [IDS.walletAcmeEur, IDS.tenantAcme, IDS.faAcmeOps, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "wallets" ("id","tenant_id","fintech_account_id","currency","minor_unit_exponent","status","created_at","updated_at")
            VALUES (?, ?, ?, 'GBP', 2, 'active', ?, ?)`,
      params: [IDS.walletAcmeGbp, IDS.tenantAcme, IDS.faAcmeOps, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "wallets" ("id","tenant_id","fintech_account_id","currency","minor_unit_exponent","status","created_at","updated_at")
            VALUES (?, ?, ?, 'USD', 2, 'active', ?, ?)`,
      params: [IDS.walletAcmeVendorUsd, IDS.tenantAcme, IDS.faAcmeVendor, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "wallets" ("id","tenant_id","fintech_account_id","currency","minor_unit_exponent","status","created_at","updated_at")
            VALUES (?, ?, ?, 'USD', 2, 'active', ?, ?)`,
      params: [IDS.walletGlobexUsd, IDS.tenantGlobex, IDS.faGlobexOps, SEED_NOW_MS, SEED_NOW_MS],
    },
  ]);

  // 4. Chart-of-accounts (cash assets + paired :available / :held wallet liabilities)
  const laStmts: BatchableStatement[] = [
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-cash-usd",
      tenantId: IDS.tenantAcme,
      walletId: null,
      code: "asset:settlement:USD",
      name: "Acme Cash Settlement (USD)",
      accountType: "asset",
      currency: "USD",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-cash-eur",
      tenantId: IDS.tenantAcme,
      walletId: null,
      code: "asset:settlement:EUR",
      name: "Acme Cash Settlement (EUR)",
      accountType: "asset",
      currency: "EUR",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-cash-gbp",
      tenantId: IDS.tenantAcme,
      walletId: null,
      code: "asset:settlement:GBP",
      name: "Acme Cash Settlement (GBP)",
      accountType: "asset",
      currency: "GBP",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-ops-usd-avail",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeUsd,
      code: `wallet:${IDS.walletAcmeUsd}:available`,
      name: "Acme Ops USD Available",
      accountType: "liability",
      currency: "USD",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-ops-usd-held",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeUsd,
      code: `wallet:${IDS.walletAcmeUsd}:held`,
      name: "Acme Ops USD Held",
      accountType: "liability",
      currency: "USD",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-ops-eur-avail",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeEur,
      code: `wallet:${IDS.walletAcmeEur}:available`,
      name: "Acme Ops EUR Available",
      accountType: "liability",
      currency: "EUR",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-ops-eur-held",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeEur,
      code: `wallet:${IDS.walletAcmeEur}:held`,
      name: "Acme Ops EUR Held",
      accountType: "liability",
      currency: "EUR",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-ops-gbp-avail",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeGbp,
      code: `wallet:${IDS.walletAcmeGbp}:available`,
      name: "Acme Ops GBP Available",
      accountType: "liability",
      currency: "GBP",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-ops-gbp-held",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeGbp,
      code: `wallet:${IDS.walletAcmeGbp}:held`,
      name: "Acme Ops GBP Held",
      accountType: "liability",
      currency: "GBP",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-vendor-usd-avail",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeVendorUsd,
      code: `wallet:${IDS.walletAcmeVendorUsd}:available`,
      name: "Acme Vendor USD Available",
      accountType: "liability",
      currency: "USD",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-acme-vendor-usd-held",
      tenantId: IDS.tenantAcme,
      walletId: IDS.walletAcmeVendorUsd,
      code: `wallet:${IDS.walletAcmeVendorUsd}:held`,
      name: "Acme Vendor USD Held",
      accountType: "liability",
      currency: "USD",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-globex-cash-usd",
      tenantId: IDS.tenantGlobex,
      walletId: null,
      code: "asset:settlement:USD",
      name: "Globex Cash Settlement (USD)",
      accountType: "asset",
      currency: "USD",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-globex-ops-usd-avail",
      tenantId: IDS.tenantGlobex,
      walletId: IDS.walletGlobexUsd,
      code: `wallet:${IDS.walletGlobexUsd}:available`,
      name: "Globex Ops USD Available",
      accountType: "liability",
      currency: "USD",
    }),
    ...buildLedgerAccountSeedStatements({
      id: "la-globex-ops-usd-held",
      tenantId: IDS.tenantGlobex,
      walletId: IDS.walletGlobexUsd,
      code: `wallet:${IDS.walletGlobexUsd}:held`,
      name: "Globex Ops USD Held",
      accountType: "liability",
      currency: "USD",
    }),
  ];
  await batch.executeBatch(laStmts);

  // 5. Idempotent balanced opening funding journals (DR cash asset / CR wallet liability)
  const fundingSpecs = [
    {
      journalId: "jrn-seed-acme-usd",
      tenantId: IDS.tenantAcme,
      currency: "USD",
      debit: "la-acme-cash-usd",
      credit: "la-acme-ops-usd-avail",
      amount: 25_000_000n, // $250,000.00
      desc: "Sandbox opening funding (Acme Operating USD)",
      userId: IDS.userOwner,
    },
    {
      journalId: "jrn-seed-acme-eur",
      tenantId: IDS.tenantAcme,
      currency: "EUR",
      debit: "la-acme-cash-eur",
      credit: "la-acme-ops-eur-avail",
      amount: 10_000_000n, // €100,000.00
      desc: "Sandbox opening funding (Acme Operating EUR)",
      userId: IDS.userOwner,
    },
    {
      journalId: "jrn-seed-acme-gbp",
      tenantId: IDS.tenantAcme,
      currency: "GBP",
      debit: "la-acme-cash-gbp",
      credit: "la-acme-ops-gbp-avail",
      amount: 7_500_000n, // £75,000.00
      desc: "Sandbox opening funding (Acme Operating GBP)",
      userId: IDS.userOwner,
    },
    {
      journalId: "jrn-seed-acme-vendor-usd",
      tenantId: IDS.tenantAcme,
      currency: "USD",
      debit: "la-acme-cash-usd",
      credit: "la-acme-vendor-usd-avail",
      amount: 2_500_000n, // $25,000.00
      desc: "Sandbox opening funding (Acme Vendor USD)",
      userId: IDS.userOwner,
    },
    {
      journalId: "jrn-seed-globex-usd",
      tenantId: IDS.tenantGlobex,
      currency: "USD",
      debit: "la-globex-cash-usd",
      credit: "la-globex-ops-usd-avail",
      amount: 5_000_000n, // $50,000.00
      desc: "Sandbox opening funding (Globex Operating USD)",
      userId: IDS.userOwner,
    },
  ];

  for (const f of fundingSpecs) {
    const existing = await batch.queryFirst<{ id: string }>(
      `SELECT "id" FROM "ledger_journals" WHERE "id" = ? LIMIT 1`,
      [f.journalId],
    );
    if (!existing) {
      await batch.executeBatch(
        buildBalancedJournalStatements({
          journalId: f.journalId,
          tenantId: f.tenantId,
          journalType: "funding",
          currency: f.currency,
          referenceType: "seed_funding",
          referenceId: f.journalId,
          idempotencyKey: `seed:${f.journalId}`,
          description: f.desc,
          actorUserId: f.userId,
          correlationId: `seed-${f.journalId}`,
          debitAccountId: f.debit,
          creditAccountId: f.credit,
          debitAccountNormal: "debit",
          creditAccountNormal: "credit",
          amountMinor: f.amount,
          postedAtMs: SEED_NOW_MS,
        }),
      );
    }
  }

  // 6. Static transfer limits (SPEC-F0-providers-and-approvals §4)
  await batch.executeBatch([
    buildUpsertTransferLimitStatement({
      id: "lim-acme-usd",
      tenantId: IDS.tenantAcme,
      currency: "USD",
      perTxLimitMinor: 10_000_000n,
      dailyLimitMinor: 25_000_000n,
      approvalThresholdMinor: 1_000_000n,
      updatedByUserId: IDS.userOwner,
      nowMs: SEED_NOW_MS,
    }),
    buildUpsertTransferLimitStatement({
      id: "lim-acme-eur",
      tenantId: IDS.tenantAcme,
      currency: "EUR",
      perTxLimitMinor: 10_000_000n,
      dailyLimitMinor: 25_000_000n,
      approvalThresholdMinor: 1_000_000n,
      updatedByUserId: IDS.userOwner,
      nowMs: SEED_NOW_MS,
    }),
    buildUpsertTransferLimitStatement({
      id: "lim-acme-gbp",
      tenantId: IDS.tenantAcme,
      currency: "GBP",
      perTxLimitMinor: 10_000_000n,
      dailyLimitMinor: 25_000_000n,
      approvalThresholdMinor: 1_000_000n,
      updatedByUserId: IDS.userOwner,
      nowMs: SEED_NOW_MS,
    }),
    buildUpsertTransferLimitStatement({
      id: "lim-acme-jpy",
      tenantId: IDS.tenantAcme,
      currency: "JPY",
      perTxLimitMinor: 15_000_000n,
      dailyLimitMinor: 37_500_000n,
      approvalThresholdMinor: 1_500_000n,
      updatedByUserId: IDS.userOwner,
      nowMs: SEED_NOW_MS,
    }),
    buildUpsertTransferLimitStatement({
      id: "lim-acme-kwd",
      tenantId: IDS.tenantAcme,
      currency: "KWD",
      perTxLimitMinor: 30_000_000n,
      dailyLimitMinor: 75_000_000n,
      approvalThresholdMinor: 3_000_000n,
      updatedByUserId: IDS.userOwner,
      nowMs: SEED_NOW_MS,
    }),
    buildUpsertTransferLimitStatement({
      id: "lim-globex-usd",
      tenantId: IDS.tenantGlobex,
      currency: "USD",
      perTxLimitMinor: 5_000_000n,
      dailyLimitMinor: 15_000_000n,
      approvalThresholdMinor: 500_000n,
      updatedByUserId: IDS.userOwner,
      nowMs: SEED_NOW_MS,
    }),
  ]);

  // 7. KYB applications
  await batch.executeBatch([
    {
      sql: `INSERT OR IGNORE INTO "kyb_applications" (
              "id","tenant_id","fintech_account_id","legal_name","country_code",
              "beneficial_owner_count","status","tier","provider_name","provider_ref",
              "version","submitted_at","decided_at","created_at","updated_at"
            ) VALUES (?, ?, ?, 'Acme Treasury Inc.', 'US', 2, 'approved', 'verified', 'mock-kyb', 'kyb_seed_acme_ops', 2, ?, ?, ?, ?)`,
      params: [IDS.kybAcmeOps, IDS.tenantAcme, IDS.faAcmeOps, SEED_NOW_MS, SEED_NOW_MS, SEED_NOW_MS, SEED_NOW_MS],
    },
    {
      sql: `INSERT OR IGNORE INTO "kyb_applications" (
              "id","tenant_id","fintech_account_id","legal_name","country_code",
              "beneficial_owner_count","status","tier","provider_name","provider_ref",
              "version","submitted_at","created_at","updated_at"
            ) VALUES (?, ?, ?, 'Acme Vendor Reserve LLC', 'US', 1, 'under_review', 'basic', 'mock-kyb', 'kyb_seed_acme_vendor', 1, ?, ?, ?)`,
      params: [IDS.kybAcmeVendor, IDS.tenantAcme, IDS.faAcmeVendor, SEED_NOW_MS, SEED_NOW_MS, SEED_NOW_MS],
    },
  ]);

  // 8. Transfers: 1 settled internal USD transfer ($5,000.00) + 1 pending_approval payout ($15,000.00)
  const existingSettled = await batch.queryFirst<{ id: string }>(
    `SELECT "id" FROM "transfers" WHERE "id" = ? LIMIT 1`,
    [IDS.trSettled],
  );
  if (!existingSettled) {
    const settledHash = await computeApprovalPayloadHash({
      subjectType: "transfer",
      subjectId: IDS.trSettled,
      subjectVersion: 1,
      tenantId: IDS.tenantAcme,
      sourceAccountId: IDS.walletAcmeUsd,
      destinationAccountId: IDS.walletAcmeVendorUsd,
      currency: "USD",
      amountMinor: "500000",
      minorUnitExponent: 2,
      purposeCode: "Vendor float top-up",
    });
    await batch.executeBatch([
      ...buildBalancedJournalStatements({
        journalId: "jrn-seed-tr-settled",
        tenantId: IDS.tenantAcme,
        journalType: "settlement",
        currency: "USD",
        referenceType: "transfer",
        referenceId: IDS.trSettled,
        idempotencyKey: `seed:settle:${IDS.trSettled}`,
        description: "Settled internal vendor float top-up",
        actorUserId: IDS.userFinance,
        correlationId: "seed-tr-settled",
        debitAccountId: "la-acme-ops-usd-avail",
        creditAccountId: "la-acme-vendor-usd-avail",
        debitAccountNormal: "credit",
        creditAccountNormal: "credit",
        amountMinor: 500_000n,
        postedAtMs: SEED_NOW_MS,
      }),
      {
        sql: `INSERT INTO "transfers" (
                "id","tenant_id","kind","status","source_wallet_id",
                "source_available_account_id","source_held_account_id",
                "destination_wallet_id","destination_account_id","external_beneficiary_ref",
                "amount_minor","currency","minor_unit_exponent","payload_hash","idempotency_key",
                "requires_approval","maker_user_id","settlement_journal_id","memo",
                "version","aggregate_version","settled_at","created_at","updated_at"
              ) VALUES (?, ?, 'internal', 'settled', ?, 'la-acme-ops-usd-avail', 'la-acme-ops-usd-held',
                        ?, 'la-acme-vendor-usd-avail', NULL, 500000, 'USD', 2, ?, 'seed-idem-tr-settled',
                        0, ?, 'jrn-seed-tr-settled', 'Vendor float top-up', 2, 2, ?, ?, ?)`,
        params: [
          IDS.trSettled,
          IDS.tenantAcme,
          IDS.walletAcmeUsd,
          IDS.walletAcmeVendorUsd,
          settledHash,
          IDS.userFinance,
          SEED_NOW_MS,
          SEED_NOW_MS,
          SEED_NOW_MS,
        ],
      },
      {
        sql: `INSERT INTO "transfer_events" (
                "id","tenant_id","transfer_id","from_status","to_status","aggregate_version",
                "actor_type","actor_id","reason","journal_id","correlation_id","occurred_at"
              ) VALUES ('evt-seed-tr-settled-1', ?, ?, NULL, 'settled', 2, 'user', ?, 'Seeded settled transfer', 'jrn-seed-tr-settled', 'seed-tr-settled', ?)`,
        params: [IDS.tenantAcme, IDS.trSettled, IDS.userFinance, SEED_NOW_MS],
      },
    ]);
  }

  const existingPending = await batch.queryFirst<{ id: string }>(
    `SELECT "id" FROM "transfers" WHERE "id" = ? LIMIT 1`,
    [IDS.trPending],
  );
  if (!existingPending) {
    const pendingHash = await computeApprovalPayloadHash({
      subjectType: "transfer",
      subjectId: IDS.trPending,
      subjectVersion: 1,
      tenantId: IDS.tenantAcme,
      sourceAccountId: IDS.walletAcmeUsd,
      destinationAccountId: "tok_settle_async_acme_supplier",
      currency: "USD",
      amountMinor: "1500000",
      minorUnitExponent: 2,
      purposeCode: "Q4 supplier payout",
    });
    const auditStmt = await buildAuditInsertStatement({
      id: "aud-seed-pending-approval",
      tenantId: IDS.tenantAcme,
      actorUserId: IDS.userFinance,
      actorRole: "FINANCE",
      action: "approval.requested",
      entityType: "approval_request",
      entityId: IDS.approvalPending,
      diffSummary: {
        subjectType: "transfer",
        subjectId: IDS.trPending,
        amountMinor: "1500000",
        currency: "USD",
      },
      correlationId: "seed-tr-pending",
      createdAtMs: SEED_NOW_MS,
    });
    await batch.executeBatch([
      {
        sql: `INSERT INTO "transfers" (
                "id","tenant_id","kind","status","source_wallet_id",
                "source_available_account_id","source_held_account_id",
                "destination_wallet_id","destination_account_id","external_beneficiary_ref",
                "amount_minor","currency","minor_unit_exponent","payload_hash","idempotency_key",
                "requires_approval","maker_user_id","approval_id","memo",
                "version","aggregate_version","created_at","updated_at"
              ) VALUES (?, ?, 'external_payout', 'pending_approval', ?, 'la-acme-ops-usd-avail', 'la-acme-ops-usd-held',
                        NULL, NULL, 'tok_settle_async_acme_supplier', 1500000, 'USD', 2, ?, 'seed-idem-tr-pending',
                        1, ?, ?, 'Q4 supplier payout', 1, 1, ?, ?)`,
        params: [
          IDS.trPending,
          IDS.tenantAcme,
          IDS.walletAcmeUsd,
          pendingHash,
          IDS.userFinance,
          IDS.approvalPending,
          SEED_NOW_MS,
          SEED_NOW_MS,
        ],
      },
      {
        sql: `INSERT INTO "transfer_events" (
                "id","tenant_id","transfer_id","from_status","to_status","aggregate_version",
                "actor_type","actor_id","reason","journal_id","correlation_id","occurred_at"
              ) VALUES ('evt-seed-tr-pending-1', ?, ?, NULL, 'pending_approval', 1, 'user', ?, 'Above $10,000 approval threshold', NULL, 'seed-tr-pending', ?)`,
        params: [IDS.tenantAcme, IDS.trPending, IDS.userFinance, SEED_NOW_MS],
      },
      buildCreateApprovalRequestStatement({
        id: IDS.approvalPending,
        tenantId: IDS.tenantAcme,
        subjectType: "transfer",
        subjectId: IDS.trPending,
        subjectVersion: 1,
        payloadHash: pendingHash,
        currency: "USD",
        amountMinor: 1_500_000n,
        minorUnitExponent: 2,
        makerUserId: IDS.userFinance,
        reason: "ABOVE_APPROVAL_THRESHOLD",
        policyVersion: "flat-v1",
        ttlSeconds: 86_400 * 30,
        nowMs: Date.now(),
      }),
      auditStmt,
    ]);
  }
}

async function main(): Promise<void> {
  const envLocalPath = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envLocalPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envLocalPath);
  }
  const env = getEnv();
  const adapter = createNodeSqliteAdapter(env.DATABASE_URL);
  try {
    await runSandboxSeed(adapter.port);
    console.log("OK — Sandbox seed applied idempotently (acme-treasury, globex-treasury).");
  } finally {
    adapter.close();
  }
}

const isDirectEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("src/db/seed.ts");

if (isDirectEntry) {
  main().catch((err) => {
    console.error("Seed failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
