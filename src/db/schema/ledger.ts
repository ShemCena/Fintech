import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { tenants } from "./auth";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991;

export const ledgerAccountTypeValues = [
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense",
] as const;

export const normalBalanceValues = ["debit", "credit"] as const;
export const ledgerAccountStatusValues = ["active", "frozen", "closed"] as const;

export const journalTypeValues = [
  "funding",
  "transfer",
  "hold",
  "release",
  "settlement",
  "fee",
  "reversal",
  "adjustment",
] as const;

export const entryDirectionValues = ["debit", "credit"] as const;
export const holdStatusValues = [
  "active",
  "captured",
  "released",
  "expired",
] as const;

export const ledgerAccounts = sqliteTable(
  "ledger_accounts",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    walletId: text("wallet_id"),
    code: text("code").notNull(),
    name: text("name").notNull(),
    accountType: text("account_type", { enum: ledgerAccountTypeValues }).notNull(),
    normalBalance: text("normal_balance", { enum: normalBalanceValues }).notNull(),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    allowNegative: integer("allow_negative", { mode: "boolean" })
      .notNull()
      .default(false),
    status: text("status", { enum: ledgerAccountStatusValues })
      .notNull()
      .default("active"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("ledger_accounts_tenant_code_uidx").on(t.tenantId, t.code),
    index("ledger_accounts_tenant_wallet_idx").on(t.tenantId, t.walletId),
    index("ledger_accounts_tenant_type_ccy_idx").on(
      t.tenantId,
      t.accountType,
      t.currency,
    ),
    check(
      "la_currency_re_chk",
      sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`),
    ),
    check("la_exp_chk", sql.raw(`"minor_unit_exponent" IN (0, 2, 3)`)),
    check(
      "la_normal_bal_chk",
      sql.raw(
        `("account_type" IN ('asset','expense') AND "normal_balance" = 'debit') OR ("account_type" IN ('liability','equity','revenue') AND "normal_balance" = 'credit')`,
      ),
    ),
    check("la_status_chk", sql.raw(`"status" IN ('active','frozen','closed')`)),
  ],
);

export const ledgerJournals = sqliteTable(
  "ledger_journals",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    journalType: text("journal_type", { enum: journalTypeValues }).notNull(),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    referenceType: text("reference_type").notNull(),
    referenceId: text("reference_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    reversesJournalId: text("reverses_journal_id"),
    description: text("description").notNull(),
    actorUserId: text("actor_user_id"),
    correlationId: text("correlation_id").notNull(),
    postedAt: integer("posted_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("ledger_journals_tenant_idem_uidx").on(
      t.tenantId,
      t.idempotencyKey,
    ),
    uniqueIndex("ledger_journals_reverses_uidx")
      .on(t.reversesJournalId)
      .where(sql`${t.reversesJournalId} IS NOT NULL`),
    index("ledger_journals_tenant_ref_idx").on(
      t.tenantId,
      t.referenceType,
      t.referenceId,
    ),
    index("ledger_journals_tenant_posted_idx").on(
      t.tenantId,
      sql`${t.postedAt} DESC`,
      sql`${t.id} DESC`,
    ),
    check(
      "lj_currency_re_chk",
      sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`),
    ),
    check("lj_exp_chk", sql.raw(`"minor_unit_exponent" IN (0, 2, 3)`)),
    check(
      "lj_type_chk",
      sql.raw(
        `"journal_type" IN ('funding','transfer','hold','release','settlement','fee','reversal','adjustment')`,
      ),
    ),
    check(
      "lj_reversal_ref_chk",
      sql.raw(
        `("journal_type" = 'reversal' AND "reverses_journal_id" IS NOT NULL) OR ("journal_type" != 'reversal' AND "reverses_journal_id" IS NULL)`,
      ),
    ),
  ],
);

export const ledgerEntries = sqliteTable(
  "ledger_entries",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    journalId: text("journal_id")
      .notNull()
      .references(() => ledgerJournals.id, { onDelete: "restrict" }),
    accountId: text("account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    entrySeq: integer("entry_seq").notNull(),
    direction: text("direction", { enum: entryDirectionValues }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("ledger_entries_journal_seq_uidx").on(t.journalId, t.entrySeq),
    index("ledger_entries_tenant_acct_idx").on(
      t.tenantId,
      t.accountId,
      sql`${t.createdAt} DESC`,
    ),
    index("ledger_entries_journal_ccy_idx").on(t.journalId, t.currency),
    check("le_seq_nonneg_chk", sql.raw(`"entry_seq" >= 0`)),
    check("le_dir_chk", sql.raw(`"direction" IN ('debit','credit')`)),
    check(
      "le_amount_bounds_chk",
      sql.raw(`"amount_minor" > 0 AND "amount_minor" <= ${MAX_SAFE}`),
    ),
    check(
      "le_currency_re_chk",
      sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`),
    ),
    check("le_exp_chk", sql.raw(`"minor_unit_exponent" IN (0, 2, 3)`)),
  ],
);

export const ledgerJournalSeals = sqliteTable(
  "ledger_journal_seals",
  {
    journalId: text("journal_id")
      .primaryKey()
      .references(() => ledgerJournals.id, { onDelete: "restrict" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    currency: text("currency").notNull(),
    expectedEntryCount: integer("expected_entry_count").notNull(),
    totalDebitMinor: integer("total_debit_minor").notNull(),
    totalCreditMinor: integer("total_credit_minor").notNull(),
    sealedAt: integer("sealed_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  () => [
    check("ljs_entry_count_chk", sql.raw(`"expected_entry_count" >= 2`)),
    check(
      "ljs_balanced_chk",
      sql.raw(`"total_debit_minor" = "total_credit_minor"`),
    ),
    check(
      "ljs_sum_bounds_chk",
      sql.raw(`"total_debit_minor" > 0 AND "total_debit_minor" <= ${MAX_SAFE}`),
    ),
    check(
      "ljs_currency_re_chk",
      sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`),
    ),
  ],
);

export const ledgerAccountBalances = sqliteTable(
  "ledger_account_balances",
  {
    accountId: text("account_id")
      .primaryKey()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    allowNegative: integer("allow_negative", { mode: "boolean" })
      .notNull()
      .default(false),
    debitTotalMinor: integer("debit_total_minor").notNull().default(0),
    creditTotalMinor: integer("credit_total_minor").notNull().default(0),
    balanceMinor: integer("balance_minor").notNull().default(0),
    lastJournalId: text("last_journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    index("lab_tenant_ccy_idx").on(t.tenantId, t.currency),
    check(
      "lab_debit_bounds_chk",
      sql.raw(`"debit_total_minor" >= 0 AND "debit_total_minor" <= ${MAX_SAFE}`),
    ),
    check(
      "lab_credit_bounds_chk",
      sql.raw(`"credit_total_minor" >= 0 AND "credit_total_minor" <= ${MAX_SAFE}`),
    ),
    check("lab_bal_bounds_chk", sql.raw(`abs("balance_minor") <= ${MAX_SAFE}`)),
    check(
      "lab_nonneg_chk",
      sql.raw(`"allow_negative" = 1 OR "balance_minor" >= 0`),
    ),
  ],
);

export const ledgerHolds = sqliteTable(
  "ledger_holds",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    walletId: text("wallet_id").notNull(),
    transferId: text("transfer_id"),
    availableAccountId: text("available_account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    heldAccountId: text("held_account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    status: text("status", { enum: holdStatusValues }).notNull().default("active"),
    holdJournalId: text("hold_journal_id")
      .notNull()
      .references(() => ledgerJournals.id, { onDelete: "restrict" }),
    releaseJournalId: text("release_journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    captureJournalId: text("capture_journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    version: integer("version").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("ledger_holds_hold_journal_uidx").on(t.holdJournalId),
    index("ledger_holds_tenant_wallet_status_idx").on(
      t.tenantId,
      t.walletId,
      t.status,
    ),
    index("ledger_holds_tenant_transfer_idx").on(t.tenantId, t.transferId),
    check(
      "lh_amount_bounds_chk",
      sql.raw(`"amount_minor" > 0 AND "amount_minor" <= ${MAX_SAFE}`),
    ),
    check(
      "lh_status_chk",
      sql.raw(`"status" IN ('active','captured','released','expired')`),
    ),
    check(
      "lh_resolution_chk",
      sql.raw(
        `("status" = 'active' AND "release_journal_id" IS NULL AND "capture_journal_id" IS NULL) OR ("status" = 'captured' AND "capture_journal_id" IS NOT NULL AND "release_journal_id" IS NULL) OR ("status" IN ('released','expired') AND "release_journal_id" IS NOT NULL AND "capture_journal_id" IS NULL)`,
      ),
    ),
  ],
);
