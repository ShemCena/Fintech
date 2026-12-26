import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import type { CurrencyCode, MinorUnitExponent } from "@/lib/money";

export type FintechAccountStatus = "pending" | "active" | "frozen" | "closed";
export type WalletStatus = "active" | "frozen" | "closed";
export type AccountKycStatus =
  | "not_started"
  | "draft"
  | "submitted"
  | "under_review"
  | "approved"
  | "action_required"
  | "rejected";

export interface FintechAccountRecord {
  id: string;
  tenantId: string;
  crmTenantId: string | null;
  crmCompanyId: string | null;
  crmDealId: string | null;
  displayName: string;
  status: FintechAccountStatus;
  kycStatus: AccountKycStatus;
  kycTier: string;
  aggregateVersion: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface WalletRecord {
  id: string;
  tenantId: string;
  fintechAccountId: string;
  currency: CurrencyCode;
  minorUnitExponent: MinorUnitExponent;
  status: WalletStatus;
  availableBalanceMinor: number;
  heldBalanceMinor: number;
  createdAtMs: number;
  updatedAtMs: number;
}

interface RawAccountRow {
  id: string;
  tenant_id: string;
  crm_tenant_id: string | null;
  crm_company_id: string | null;
  crm_deal_id: string | null;
  display_name: string;
  status: FintechAccountStatus;
  kyc_status: AccountKycStatus;
  kyc_tier: string;
  aggregate_version: number;
  created_at: number;
  updated_at: number;
}

interface RawWalletRow {
  id: string;
  tenant_id: string;
  fintech_account_id: string;
  currency: CurrencyCode;
  minor_unit_exponent: MinorUnitExponent;
  status: WalletStatus;
  available_balance_minor: number | null;
  held_balance_minor: number | null;
  created_at: number;
  updated_at: number;
}

function mapAccount(row: RawAccountRow): FintechAccountRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    crmTenantId: row.crm_tenant_id,
    crmCompanyId: row.crm_company_id,
    crmDealId: row.crm_deal_id,
    displayName: row.display_name,
    status: row.status,
    kycStatus: row.kyc_status,
    kycTier: row.kyc_tier,
    aggregateVersion: row.aggregate_version,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

function mapWallet(row: RawWalletRow): WalletRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    fintechAccountId: row.fintech_account_id,
    currency: row.currency,
    minorUnitExponent: row.minor_unit_exponent,
    status: row.status,
    availableBalanceMinor: row.available_balance_minor ?? 0,
    heldBalanceMinor: row.held_balance_minor ?? 0,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

export async function findAccountById(
  batch: DbBatchPort,
  tenantId: string,
  accountId: string,
): Promise<FintechAccountRecord | null> {
  const row = await batch.queryFirst<RawAccountRow>(
    `SELECT "id", "tenant_id", "crm_tenant_id", "crm_company_id", "crm_deal_id",
            "display_name", "status", "kyc_status", "kyc_tier",
            "aggregate_version", "created_at", "updated_at"
     FROM "fintech_accounts"
     WHERE "tenant_id" = ? AND "id" = ?
     LIMIT 1`,
    [tenantId, accountId],
  );
  return row ? mapAccount(row) : null;
}

export async function findAccountByCrmDeal(
  batch: DbBatchPort,
  crmTenantId: string,
  crmDealId: string,
): Promise<FintechAccountRecord | null> {
  const row = await batch.queryFirst<RawAccountRow>(
    `SELECT "id", "tenant_id", "crm_tenant_id", "crm_company_id", "crm_deal_id",
            "display_name", "status", "kyc_status", "kyc_tier",
            "aggregate_version", "created_at", "updated_at"
     FROM "fintech_accounts"
     WHERE "crm_tenant_id" = ? AND "crm_deal_id" = ?
     LIMIT 1`,
    [crmTenantId, crmDealId],
  );
  return row ? mapAccount(row) : null;
}

export async function listAccounts(
  batch: DbBatchPort,
  tenantId: string,
  limit = 50,
  cursor?: { ts: number; id: string } | null,
  filters?: { q?: string; status?: FintechAccountStatus; kycStatus?: AccountKycStatus },
): Promise<FintechAccountRecord[]> {
  const capped = Math.min(Math.max(limit, 1), 100) + 1;
  const clauses: string[] = [`"tenant_id" = ?`];
  const args: (string | number)[] = [tenantId];

  if (filters?.status) {
    clauses.push(`"status" = ?`);
    args.push(filters.status);
  }
  if (filters?.kycStatus) {
    clauses.push(`"kyc_status" = ?`);
    args.push(filters.kycStatus);
  }
  if (filters?.q && filters.q.trim().length > 0) {
    const escaped = filters.q.trim().replace(/[\\%_]/g, "\\$&");
    const like = `%${escaped}%`;
    clauses.push(
      `("display_name" LIKE ? ESCAPE '\\' OR "id" LIKE ? ESCAPE '\\' OR COALESCE("crm_company_id",'') LIKE ? ESCAPE '\\')`,
    );
    args.push(like, like, like);
  }
  if (cursor) {
    clauses.push(`("created_at" < ? OR ("created_at" = ? AND "id" < ?))`);
    args.push(cursor.ts, cursor.ts, cursor.id);
  }
  args.push(capped);

  const rows = await batch.queryAll<RawAccountRow>(
    `SELECT "id", "tenant_id", "crm_tenant_id", "crm_company_id", "crm_deal_id",
            "display_name", "status", "kyc_status", "kyc_tier",
            "aggregate_version", "created_at", "updated_at"
     FROM "fintech_accounts"
     WHERE ${clauses.join(" AND ")}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT ?`,
    args,
  );
  return rows.map(mapAccount);
}

export function buildInsertAccountStatement(input: {
  id: string;
  tenantId: string;
  crmTenantId: string | null;
  crmCompanyId: string | null;
  crmDealId: string | null;
  displayName: string;
  status: FintechAccountStatus;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `INSERT INTO "fintech_accounts" (
            "id", "tenant_id", "crm_tenant_id", "crm_company_id", "crm_deal_id",
            "display_name", "status", "kyc_status", "kyc_tier",
            "aggregate_version", "created_at", "updated_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'not_started', 'none', 1, ?, ?)`,
    params: [
      input.id,
      input.tenantId,
      input.crmTenantId,
      input.crmCompanyId,
      input.crmDealId,
      input.displayName,
      input.status,
      input.nowMs,
      input.nowMs,
    ],
  };
}

export function buildUpdateAccountStatusStatement(input: {
  tenantId: string;
  accountId: string;
  previousVersion: number;
  nextStatus: FintechAccountStatus;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `UPDATE "fintech_accounts"
          SET "status" = ?,
              "aggregate_version" = "aggregate_version" + 1,
              "updated_at" = ?
          WHERE "tenant_id" = ? AND "id" = ? AND "aggregate_version" = ?`,
    params: [
      input.nextStatus,
      input.nowMs,
      input.tenantId,
      input.accountId,
      input.previousVersion,
    ],
  };
}

export function buildUpdateAccountKycStatement(input: {
  tenantId: string;
  accountId: string;
  kycStatus: AccountKycStatus;
  kycTier: string;
  activateOnApprove?: boolean;
  nowMs: number;
}): BatchableStatement {
  if (input.activateOnApprove && input.kycStatus === "approved") {
    return {
      sql: `UPDATE "fintech_accounts"
            SET "kyc_status" = ?,
                "kyc_tier" = ?,
                "status" = CASE WHEN "status" = 'pending' THEN 'active' ELSE "status" END,
                "aggregate_version" = "aggregate_version" + 1,
                "updated_at" = ?
            WHERE "tenant_id" = ? AND "id" = ?`,
      params: [
        input.kycStatus,
        input.kycTier,
        input.nowMs,
        input.tenantId,
        input.accountId,
      ],
    };
  }
  return {
    sql: `UPDATE "fintech_accounts"
          SET "kyc_status" = ?,
              "kyc_tier" = ?,
              "aggregate_version" = "aggregate_version" + 1,
              "updated_at" = ?
          WHERE "tenant_id" = ? AND "id" = ?`,
    params: [
      input.kycStatus,
      input.kycTier,
      input.nowMs,
      input.tenantId,
      input.accountId,
    ],
  };
}

/**
 * Seeds wallet + paired `:available`/`:held` liability ledger accounts and their
 * companion zero-initialized `ledger_account_balances` rows in ONE `db.batch()`.
 * (Direct SQL preserves the strict one-way DAG: accounts-wallets never imports double-entry-ledger.)
 */
export function buildCreateWalletWithLedgerStatements(input: {
  walletId: string;
  tenantId: string;
  fintechAccountId: string;
  currency: CurrencyCode;
  minorUnitExponent: MinorUnitExponent;
  availableLedgerAccountId: string;
  heldLedgerAccountId: string;
  nowMs: number;
}): BatchableStatement[] {
  const availCode = `wallet:${input.walletId}:available`;
  const heldCode = `wallet:${input.walletId}:held`;

  return [
    {
      sql: `INSERT INTO "wallets" (
              "id", "tenant_id", "fintech_account_id", "currency",
              "minor_unit_exponent", "status", "created_at", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      params: [
        input.walletId,
        input.tenantId,
        input.fintechAccountId,
        input.currency,
        input.minorUnitExponent,
        input.nowMs,
        input.nowMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_accounts" (
              "id", "tenant_id", "wallet_id", "code", "name",
              "account_type", "normal_balance", "currency", "minor_unit_exponent",
              "allow_negative", "status", "created_at", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, 'liability', 'credit', ?, ?, 0, 'active', ?, ?)`,
      params: [
        input.availableLedgerAccountId,
        input.tenantId,
        input.walletId,
        availCode,
        `Wallet ${input.currency} Available`,
        input.currency,
        input.minorUnitExponent,
        input.nowMs,
        input.nowMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_account_balances" (
              "account_id", "tenant_id", "currency", "minor_unit_exponent",
              "allow_negative", "debit_total_minor", "credit_total_minor",
              "balance_minor", "updated_at"
            ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?)`,
      params: [
        input.availableLedgerAccountId,
        input.tenantId,
        input.currency,
        input.minorUnitExponent,
        input.nowMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_accounts" (
              "id", "tenant_id", "wallet_id", "code", "name",
              "account_type", "normal_balance", "currency", "minor_unit_exponent",
              "allow_negative", "status", "created_at", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, 'liability', 'credit', ?, ?, 0, 'active', ?, ?)`,
      params: [
        input.heldLedgerAccountId,
        input.tenantId,
        input.walletId,
        heldCode,
        `Wallet ${input.currency} Held`,
        input.currency,
        input.minorUnitExponent,
        input.nowMs,
        input.nowMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_account_balances" (
              "account_id", "tenant_id", "currency", "minor_unit_exponent",
              "allow_negative", "debit_total_minor", "credit_total_minor",
              "balance_minor", "updated_at"
            ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?)`,
      params: [
        input.heldLedgerAccountId,
        input.tenantId,
        input.currency,
        input.minorUnitExponent,
        input.nowMs,
      ],
    },
  ];
}

export async function findWalletById(
  batch: DbBatchPort,
  tenantId: string,
  walletId: string,
): Promise<WalletRecord | null> {
  const row = await batch.queryFirst<RawWalletRow>(
    `SELECT w."id", w."tenant_id", w."fintech_account_id", w."currency",
            w."minor_unit_exponent", w."status",
            avail_bal."balance_minor" AS "available_balance_minor",
            held_bal."balance_minor" AS "held_balance_minor",
            w."created_at", w."updated_at"
     FROM "wallets" w
     LEFT JOIN "ledger_accounts" avail_la
       ON avail_la."tenant_id" = w."tenant_id"
      AND avail_la."code" = 'wallet:' || w."id" || ':available'
     LEFT JOIN "ledger_account_balances" avail_bal
       ON avail_bal."account_id" = avail_la."id"
     LEFT JOIN "ledger_accounts" held_la
       ON held_la."tenant_id" = w."tenant_id"
      AND held_la."code" = 'wallet:' || w."id" || ':held'
     LEFT JOIN "ledger_account_balances" held_bal
       ON held_bal."account_id" = held_la."id"
     WHERE w."tenant_id" = ? AND w."id" = ?
     LIMIT 1`,
    [tenantId, walletId],
  );
  return row ? mapWallet(row) : null;
}

export async function listWallets(
  batch: DbBatchPort,
  tenantId: string,
  fintechAccountId?: string,
): Promise<WalletRecord[]> {
  if (fintechAccountId) {
    const rows = await batch.queryAll<RawWalletRow>(
      `SELECT w."id", w."tenant_id", w."fintech_account_id", w."currency",
              w."minor_unit_exponent", w."status",
              avail_bal."balance_minor" AS "available_balance_minor",
              held_bal."balance_minor" AS "held_balance_minor",
              w."created_at", w."updated_at"
       FROM "wallets" w
       LEFT JOIN "ledger_accounts" avail_la
         ON avail_la."tenant_id" = w."tenant_id"
        AND avail_la."code" = 'wallet:' || w."id" || ':available'
       LEFT JOIN "ledger_account_balances" avail_bal
         ON avail_bal."account_id" = avail_la."id"
       LEFT JOIN "ledger_accounts" held_la
         ON held_la."tenant_id" = w."tenant_id"
        AND held_la."code" = 'wallet:' || w."id" || ':held'
       LEFT JOIN "ledger_account_balances" held_bal
         ON held_bal."account_id" = held_la."id"
       WHERE w."tenant_id" = ? AND w."fintech_account_id" = ?
       ORDER BY w."currency" ASC`,
      [tenantId, fintechAccountId],
    );
    return rows.map(mapWallet);
  }
  const rows = await batch.queryAll<RawWalletRow>(
    `SELECT w."id", w."tenant_id", w."fintech_account_id", w."currency",
            w."minor_unit_exponent", w."status",
            avail_bal."balance_minor" AS "available_balance_minor",
            held_bal."balance_minor" AS "held_balance_minor",
            w."created_at", w."updated_at"
     FROM "wallets" w
     LEFT JOIN "ledger_accounts" avail_la
       ON avail_la."tenant_id" = w."tenant_id"
      AND avail_la."code" = 'wallet:' || w."id" || ':available'
     LEFT JOIN "ledger_account_balances" avail_bal
       ON avail_bal."account_id" = avail_la."id"
     LEFT JOIN "ledger_accounts" held_la
       ON held_la."tenant_id" = w."tenant_id"
      AND held_la."code" = 'wallet:' || w."id" || ':held'
     LEFT JOIN "ledger_account_balances" held_bal
       ON held_bal."account_id" = held_la."id"
     WHERE w."tenant_id" = ?
     ORDER BY w."created_at" DESC, w."id" DESC
     LIMIT 100`,
    [tenantId],
  );
  return rows.map(mapWallet);
}

export function buildUpdateWalletStatusStatement(input: {
  tenantId: string;
  walletId: string;
  status: WalletStatus;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `UPDATE "wallets"
          SET "status" = ?, "updated_at" = ?
          WHERE "tenant_id" = ? AND "id" = ?`,
    params: [input.status, input.nowMs, input.tenantId, input.walletId],
  };
}
