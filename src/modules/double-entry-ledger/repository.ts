import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { toPositiveSafeDbInt, toSafeDbInt } from "@/lib/codecs";
import {
  getCurrencyMeta,
  type CurrencyCode,
  type MinorUnitExponent,
} from "@/lib/money";

export type LedgerAccountType =
  | "asset"
  | "liability"
  | "equity"
  | "revenue"
  | "expense";

export type NormalBalance = "debit" | "credit";

export type JournalType =
  | "funding"
  | "transfer"
  | "hold"
  | "release"
  | "settlement"
  | "fee"
  | "reversal"
  | "adjustment";

export type EntryDirection = "debit" | "credit";

export interface LedgerAccountRow {
  id: string;
  tenant_id: string;
  wallet_id: string | null;
  code: string;
  name: string;
  account_type: LedgerAccountType;
  normal_balance: NormalBalance;
  currency: CurrencyCode;
  minor_unit_exponent: MinorUnitExponent;
  allow_negative: number;
  status: "active" | "frozen" | "closed";
  created_at: number;
  updated_at: number;
}

export interface LedgerAccountBalanceRow {
  account_id: string;
  tenant_id: string;
  currency: CurrencyCode;
  minor_unit_exponent: MinorUnitExponent;
  allow_negative: number;
  debit_total_minor: number;
  credit_total_minor: number;
  balance_minor: number;
  last_journal_id: string | null;
  updated_at: number;
}

export interface LedgerJournalRow {
  id: string;
  tenant_id: string;
  journal_type: JournalType;
  currency: CurrencyCode;
  minor_unit_exponent: MinorUnitExponent;
  reference_type: string;
  reference_id: string;
  idempotency_key: string;
  reverses_journal_id: string | null;
  description: string;
  actor_user_id: string | null;
  correlation_id: string;
  posted_at: number;
}

export interface LedgerEntryRow {
  id: string;
  tenant_id: string;
  journal_id: string;
  account_id: string;
  entry_seq: number;
  direction: EntryDirection;
  amount_minor: number;
  currency: CurrencyCode;
  minor_unit_exponent: MinorUnitExponent;
  created_at: number;
}

export interface LedgerHoldRow {
  id: string;
  tenant_id: string;
  wallet_id: string;
  transfer_id: string | null;
  available_account_id: string;
  held_account_id: string;
  amount_minor: number;
  currency: CurrencyCode;
  minor_unit_exponent: MinorUnitExponent;
  status: "active" | "captured" | "released" | "expired";
  hold_journal_id: string;
  release_journal_id: string | null;
  capture_journal_id: string | null;
  expires_at: number | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export function normalBalanceForAccountType(type: LedgerAccountType): NormalBalance {
  return type === "asset" || type === "expense" ? "debit" : "credit";
}

export function signedBalanceDelta(
  normalBalance: NormalBalance,
  direction: EntryDirection,
  amountMinor: bigint,
): bigint {
  return normalBalance === direction ? amountMinor : -amountMinor;
}

export interface CreateLedgerAccountInput {
  id: string;
  tenantId: string;
  walletId?: string | null;
  code: string;
  name: string;
  accountType: LedgerAccountType;
  currency: CurrencyCode;
  allowNegative?: boolean;
  nowMs?: number;
}

/**
 * Emits both `ledger_accounts` and its mandatory companion `ledger_account_balances`
 * row (`0` balance) so subsequent `UPDATE ...` balance legs trigger `lab_nonneg_chk`.
 */
export function buildCreateLedgerAccountStatements(
  input: CreateLedgerAccountInput,
): BatchableStatement[] {
  const meta = getCurrencyMeta(input.currency);
  const normalBalance = normalBalanceForAccountType(input.accountType);
  const allowNeg = input.allowNegative ? 1 : 0;
  const nowMs = input.nowMs ?? Date.now();

  return [
    {
      sql: `INSERT INTO "ledger_accounts" (
              "id", "tenant_id", "wallet_id", "code", "name",
              "account_type", "normal_balance", "currency", "minor_unit_exponent",
              "allow_negative", "status", "created_at", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      params: [
        input.id,
        input.tenantId,
        input.walletId ?? null,
        input.code,
        input.name,
        input.accountType,
        normalBalance,
        meta.code,
        meta.minorUnitExponent,
        allowNeg,
        nowMs,
        nowMs,
      ],
    },
    {
      sql: `INSERT INTO "ledger_account_balances" (
              "account_id", "tenant_id", "currency", "minor_unit_exponent",
              "allow_negative", "debit_total_minor", "credit_total_minor",
              "balance_minor", "last_journal_id", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, NULL, ?)`,
      params: [
        input.id,
        input.tenantId,
        meta.code,
        meta.minorUnitExponent,
        allowNeg,
        nowMs,
      ],
    },
  ];
}

export interface JournalLineSpec {
  accountId: string;
  normalBalance: NormalBalance;
  direction: EntryDirection;
  amountMinor: bigint;
  currency: CurrencyCode;
}

export interface BuildJournalStatementsInput {
  journalId: string;
  tenantId: string;
  journalType: JournalType;
  currency: CurrencyCode;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  reversesJournalId?: string | null;
  description: string;
  actorUserId?: string | null;
  correlationId: string;
  lines: readonly JournalLineSpec[];
  nowMs?: number;
}

/**
 * Builds deterministic D1 `batch()` statements:
 * journal -> entries -> zero-sum seal -> balance projection updates.
 */
export function buildJournalBatchStatements(
  input: BuildJournalStatementsInput,
): { statements: BatchableStatement[]; totalDebitMinor: bigint } {
  const meta = getCurrencyMeta(input.currency);
  const nowMs = input.nowMs ?? Date.now();

  if (input.lines.length < 2) {
    throw new Error("SEAL_MIN_ENTRIES: journal requires at least 2 entries");
  }

  let debitTotal = 0n;
  let creditTotal = 0n;
  const statements: BatchableStatement[] = [
    {
      sql: `INSERT INTO "ledger_journals" (
              "id", "tenant_id", "journal_type", "currency", "minor_unit_exponent",
              "reference_type", "reference_id", "idempotency_key",
              "reverses_journal_id", "description", "actor_user_id",
              "correlation_id", "posted_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        input.journalId,
        input.tenantId,
        input.journalType,
        meta.code,
        meta.minorUnitExponent,
        input.referenceType,
        input.referenceId,
        input.idempotencyKey,
        input.reversesJournalId ?? null,
        input.description,
        input.actorUserId ?? null,
        input.correlationId,
        nowMs,
      ],
    },
  ];

  // Aggregate projection updates per accountId inside this journal.
  const agg = new Map<string, { debit: bigint; credit: bigint; delta: bigint }>();

  input.lines.forEach((line, idx) => {
    if (line.currency !== meta.code) {
      throw new Error(
        `MIXED_CURRENCY_NOT_SUPPORTED: line ${idx} has ${line.currency}, expected ${meta.code}`,
      );
    }
    const safeAmt = toPositiveSafeDbInt(line.amountMinor, `lines[${idx}].amountMinor`);
    if (line.direction === "debit") {
      debitTotal += line.amountMinor;
    } else {
      creditTotal += line.amountMinor;
    }
    const delta = signedBalanceDelta(line.normalBalance, line.direction, line.amountMinor);
    const prev = agg.get(line.accountId) ?? { debit: 0n, credit: 0n, delta: 0n };
    agg.set(line.accountId, {
      debit: prev.debit + (line.direction === "debit" ? line.amountMinor : 0n),
      credit: prev.credit + (line.direction === "credit" ? line.amountMinor : 0n),
      delta: prev.delta + delta,
    });

    statements.push({
      sql: `INSERT INTO "ledger_entries" (
              "id", "tenant_id", "journal_id", "account_id", "entry_seq",
              "direction", "amount_minor", "currency", "minor_unit_exponent", "created_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        crypto.randomUUID(),
        input.tenantId,
        input.journalId,
        line.accountId,
        idx,
        line.direction,
        safeAmt,
        meta.code,
        meta.minorUnitExponent,
        nowMs,
      ],
    });
  });

  if (debitTotal !== creditTotal) {
    throw new Error(
      `SEAL_UNBALANCED_JOURNAL: debits (${debitTotal.toString()}) != credits (${creditTotal.toString()})`,
    );
  }

  const safeTotal = toPositiveSafeDbInt(debitTotal, "total_debit_minor");
  statements.push({
    sql: `INSERT INTO "ledger_journal_seals" (
            "journal_id", "tenant_id", "currency", "expected_entry_count",
            "total_debit_minor", "total_credit_minor", "sealed_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    params: [
      input.journalId,
      input.tenantId,
      meta.code,
      input.lines.length,
      safeTotal,
      safeTotal,
      nowMs,
    ],
  });

  for (const [accountId, totals] of agg.entries()) {
    statements.push({
      sql: `UPDATE "ledger_account_balances"
            SET "debit_total_minor" = "debit_total_minor" + ?,
                "credit_total_minor" = "credit_total_minor" + ?,
                "balance_minor" = "balance_minor" + ?,
                "last_journal_id" = ?,
                "updated_at" = ?
            WHERE "account_id" = ? AND "tenant_id" = ?`,
      params: [
        toSafeDbInt(totals.debit, "debit_total_minor"),
        toSafeDbInt(totals.credit, "credit_total_minor"),
        toSafeDbInt(totals.delta, "balance_minor"),
        input.journalId,
        nowMs,
        accountId,
        input.tenantId,
      ],
    });
  }

  return { statements, totalDebitMinor: debitTotal };
}

export async function findLedgerAccountById(
  port: DbBatchPort,
  tenantId: string,
  accountId: string,
): Promise<LedgerAccountRow | null> {
  return port.queryFirst<LedgerAccountRow>(
    `SELECT * FROM "ledger_accounts" WHERE "id" = ? AND "tenant_id" = ?`,
    [accountId, tenantId],
  );
}

export async function findLedgerAccountByCode(
  port: DbBatchPort,
  tenantId: string,
  code: string,
): Promise<LedgerAccountRow | null> {
  return port.queryFirst<LedgerAccountRow>(
    `SELECT * FROM "ledger_accounts" WHERE "code" = ? AND "tenant_id" = ?`,
    [code, tenantId],
  );
}

export async function findLedgerBalance(
  port: DbBatchPort,
  tenantId: string,
  accountId: string,
): Promise<LedgerAccountBalanceRow | null> {
  return port.queryFirst<LedgerAccountBalanceRow>(
    `SELECT * FROM "ledger_account_balances" WHERE "account_id" = ? AND "tenant_id" = ?`,
    [accountId, tenantId],
  );
}

export async function findJournalById(
  port: DbBatchPort,
  tenantId: string,
  journalId: string,
): Promise<LedgerJournalRow | null> {
  return port.queryFirst<LedgerJournalRow>(
    `SELECT * FROM "ledger_journals" WHERE "id" = ? AND "tenant_id" = ?`,
    [journalId, tenantId],
  );
}

export async function listJournalEntries(
  port: DbBatchPort,
  tenantId: string,
  journalId: string,
): Promise<LedgerEntryRow[]> {
  return port.queryAll<LedgerEntryRow>(
    `SELECT * FROM "ledger_entries" WHERE "tenant_id" = ? AND "journal_id" = ? ORDER BY "entry_seq" ASC`,
    [tenantId, journalId],
  );
}

export async function findHoldById(
  port: DbBatchPort,
  tenantId: string,
  holdId: string,
): Promise<LedgerHoldRow | null> {
  return port.queryFirst<LedgerHoldRow>(
    `SELECT * FROM "ledger_holds" WHERE "id" = ? AND "tenant_id" = ?`,
    [holdId, tenantId],
  );
}

export async function listJournalsCursor(
  port: DbBatchPort,
  params: {
    tenantId: string;
    limit: number;
    cursorPostedAt?: number;
    cursorId?: string;
  },
): Promise<LedgerJournalRow[]> {
  const safeLimit = Math.min(Math.max(1, params.limit), 100);
  if (params.cursorPostedAt !== undefined && params.cursorId) {
    return port.queryAll<LedgerJournalRow>(
      `SELECT * FROM "ledger_journals"
       WHERE "tenant_id" = ?
         AND ("posted_at" < ? OR ("posted_at" = ? AND "id" < ?))
       ORDER BY "posted_at" DESC, "id" DESC
       LIMIT ?`,
      [
        params.tenantId,
        params.cursorPostedAt,
        params.cursorPostedAt,
        params.cursorId,
        safeLimit + 1,
      ],
    );
  }
  return port.queryAll<LedgerJournalRow>(
    `SELECT * FROM "ledger_journals"
     WHERE "tenant_id" = ?
     ORDER BY "posted_at" DESC, "id" DESC
     LIMIT ?`,
    [params.tenantId, safeLimit + 1],
  );
}
