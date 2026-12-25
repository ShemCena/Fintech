# SPEC-F1 — Double-Entry Ledger Schema & Accounting Invariants

> **Status:** Phase 1 Technical Spec (Ready for F1 Build)
> **Owner:** `@fintech-ledger-qa`
> **Decisions:** `FD-001`, `FD-002`, `FD-004`, `FD-006` (`docs/wiki/decisions.md`)
> **Module:** `src/modules/double-entry-ledger/` (+ `accounts-wallets` FK seam)
> **Target DB:** Cloudflare D1 (prod) / Node 24 `node:sqlite` via `sqlite-proxy` (local/CI)
> **ORM:** `drizzle-orm@^0.45.4` (`drizzle-orm/sqlite-core`), migrations in `src/db/migrations/`

---

## 1. Accounting Model & Invariants (Non-Negotiable)

| # | Invariant | Enforcement Layer |
|---|---|---|
| I-1 | **Single currency per account & per journal (F0–F3):** All entries in a journal share one ISO 4217 currency matching every referenced `ledger_accounts.currency`. Mixed-currency journals fail with `MIXED_CURRENCY_NOT_SUPPORTED`. | `BEFORE INSERT` triggers on `ledger_entries` & `ledger_journal_seals` + domain guard |
| I-2 | **Positive minor units only:** `ledger_entries.amount_minor` is strictly `> 0` and `<= 9007199254740991` (`Number.MAX_SAFE_INTEGER`). Direction is carried explicitly by `direction IN ('debit','credit')`. | DB `CHECK` constraint + `toSafeDbInt()` codec |
| I-3 | **Strict zero-sum balance per `(journal_id, currency)`:** Every sealed journal has `>= 2` entries and `SUM(debit) === SUM(credit)` with integer-only sums (`typeof(sum) = 'integer'`). | `BEFORE INSERT` trigger on `ledger_journal_seals` (inside the same `db.batch()`) |
| I-4 | **Append-only immutability:** `ledger_journals`, `ledger_entries`, and `ledger_journal_seals` reject all `UPDATE` and `DELETE` operations. Once sealed, no further `ledger_entries` may be inserted for that `journal_id`. | SQLite `BEFORE UPDATE` / `BEFORE DELETE` / post-seal `BEFORE INSERT` triggers |
| I-5 | **Reversals are compensating journals:** Corrections never mutate prior rows. A reversal inserts a new journal (`journal_type = 'reversal'`, `reverses_journal_id = <orig>`) flipping `debit <-> credit` identically. `reverses_journal_id` is `UNIQUE` (blocks double-reversal). | `UNIQUE` partial index + domain verifier |
| I-6 | **Tenant isolation at DB layer:** Every entry's `tenant_id` must match both its `ledger_journals.tenant_id` and its `ledger_accounts.tenant_id`. | `BEFORE INSERT` trigger on `ledger_entries` |
| I-7 | **Non-negative wallet available balance (atomic rollback):** Accounts with `allow_negative = 0` cannot drop below `0`. Updating `ledger_account_balances` inside `db.batch()` triggers a DB `CHECK` abort (rolling back the entire batch — never rely on `changes === 0` alone in D1 `batch()`). | DB `CHECK (allow_negative = 1 OR balance_minor >= 0)` |
| I-8 | **Derived projection only:** `ledger_account_balances` is strictly a read projection rebuilt deterministically from sealed `ledger_entries`. Source of truth is always sealed `ledger_entries`. | Verified by Reconciliation L2 (`SPEC-F3-reconciliation-spec.md`) |

### Chart of Accounts Convention (Normal Balance & Hold Accounting)

Normal balance sign rule:
- **`asset` / `expense`** → `normal_balance = 'debit'` → `signed_delta = (direction === 'debit' ? +amount : -amount)`
- **`liability` / `equity` / `revenue`** → `normal_balance = 'credit'` → `signed_delta = (direction === 'credit' ? +amount : -amount)`

Every customer wallet in currency `C` pairs **two liability accounts** (both `allow_negative = 0`):
- `wallet:<walletId>:available` — spendable funds
- `wallet:<walletId>:held` — reserved funds for `authorized` / `processing` / `cancellation_pending` transfers

| Event | Debit Leg | Credit Leg | Net Effect |
|---|---|---|---|
| Inbound Funding (settlement) | `platform_cash_clearing:<C>` (`asset`) | `wallet:<id>:available` (`liability`) | `+available`, `+cash_clearing` |
| Outbound Hold (`authorized`) | `wallet:<id>:available` (`liability`) | `wallet:<id>:held` (`liability`) | `-available`, `+held` (total liability unchanged) |
| Hold Release (`cancelled`/`failed`) | `wallet:<id>:held` (`liability`) | `wallet:<id>:available` (`liability`) | `+available`, `-held` |
| Payout Capture (`settled`) | `wallet:<id>:held` (`liability`) | `payout_clearing:<C>` (`asset`*) | `-held`, `-payout_clearing` |
| Direct Internal Transfer | `wallet:<src>:available` (`liability`) | `wallet:<dst>:available` (`liability`) | `-src`, `+dst` |
| Fee Assessment | `wallet:<id>:available` or `:held` | `platform_fee_revenue:<C>` (`revenue`) | `-wallet`, `+revenue` |

*\*If `payout_clearing:<C>` is tracked as an asset clearing account, a credit reduces it; if modeled as a settlement payable liability, it increases the payable until the bank statement settles it (chosen per tenant COA seed, documented identically in `accounts-wallets`).*

**Total wallet posted balance** = `balance(wallet:<id>:available) + balance(wallet:<id>:held)`. **Zero off-book hold math.**

---

## 2. Exact Drizzle SQLite / D1 Schema (`src/db/schema/ledger.ts`)

```ts
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { tenants } from "./workspace";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991; // Number.MAX_SAFE_INTEGER (2^53 - 1)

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

export const supportedCurrencyValues = ["USD", "EUR", "GBP", "JPY", "KWD"] as const;

// 1. Chart of Accounts (single-currency per account)
export const ledgerAccounts = sqliteTable(
  "ledger_accounts",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    walletId: text("wallet_id"), // nullable for system/clearing accounts; FK to wallets.id
    code: text("code").notNull(), // e.g. "wallet:w_123:available", "platform_cash_clearing:USD"
    name: text("name").notNull(),
    accountType: text("account_type", { enum: ledgerAccountTypeValues }).notNull(),
    normalBalance: text("normal_balance", { enum: normalBalanceValues }).notNull(),
    currency: text("currency").notNull(), // ISO 4217 uppercase 3-char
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
    index("ledger_accounts_tenant_type_ccy_idx").on(t.tenantId, t.accountType, t.currency),
    check("la_currency_re_chk", sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`)),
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

// 2. Journal Header (immutable)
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
    referenceType: text("reference_type").notNull(), // e.g. "transfer", "hold", "adjustment"
    referenceId: text("reference_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    reversesJournalId: text("reverses_journal_id"), // self-ref logically; unique if non-null
    description: text("description").notNull(),
    actorUserId: text("actor_user_id"), // nullable for system/worker postings
    correlationId: text("correlation_id").notNull(),
    postedAt: integer("posted_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("ledger_journals_tenant_idem_uidx").on(t.tenantId, t.idempotencyKey),
    uniqueIndex("ledger_journals_reverses_uidx")
      .on(t.reversesJournalId)
      .where(sql`${t.reversesJournalId} IS NOT NULL`),
    index("ledger_journals_tenant_ref_idx").on(t.tenantId, t.referenceType, t.referenceId),
    index("ledger_journals_tenant_posted_idx").on(t.tenantId, sql`${t.postedAt} DESC`, sql`${t.id} DESC`),
    check("lj_currency_re_chk", sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`)),
    check("lj_exp_chk", sql.raw(`"minor_unit_exponent" IN (0, 2, 3)`)),
    check(
      "lj_type_chk",
      sql.raw(`"journal_type" IN ('funding','transfer','hold','release','settlement','fee','reversal','adjustment')`),
    ),
    check(
      "lj_reversal_ref_chk",
      sql.raw(`("journal_type" = 'reversal' AND "reverses_journal_id" IS NOT NULL) OR ("journal_type" != 'reversal' AND "reverses_journal_id" IS NULL)`),
    ),
  ],
);

// 3. Journal Entries / Lines (immutable, positive minor units only)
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
    entrySeq: integer("entry_seq").notNull(), // 0, 1, 2... deterministic pre-assigned
    direction: text("direction", { enum: entryDirectionValues }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("ledger_entries_journal_seq_uidx").on(t.journalId, t.entrySeq),
    index("ledger_entries_tenant_acct_idx").on(t.tenantId, t.accountId, sql`${t.createdAt} DESC`),
    index("ledger_entries_journal_ccy_idx").on(t.journalId, t.currency),
    check("le_seq_nonneg_chk", sql.raw(`"entry_seq" >= 0`)),
    check("le_dir_chk", sql.raw(`"direction" IN ('debit','credit')`)),
    check("le_amount_bounds_chk", sql.raw(`"amount_minor" > 0 AND "amount_minor" <= ${MAX_SAFE}`)),
    check("le_currency_re_chk", sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`)),
    check("le_exp_chk", sql.raw(`"minor_unit_exponent" IN (0, 2, 3)`)),
  ],
);

// 4. Atomic Zero-Sum Batch Seal (final statement per journal inside db.batch())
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
  (t) => [
    check("ljs_entry_count_chk", sql.raw(`"expected_entry_count" >= 2`)),
    check("ljs_balanced_chk", sql.raw(`"total_debit_minor" = "total_credit_minor"`)),
    check("ljs_sum_bounds_chk", sql.raw(`"total_debit_minor" > 0 AND "total_debit_minor" <= ${MAX_SAFE}`)),
    check("ljs_currency_re_chk", sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`)),
  ],
);

// 5. Derived Read Projection (updated strictly inside the same db.batch() as journal + seal)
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
    allowNegative: integer("allow_negative", { mode: "boolean" }).notNull().default(false),
    debitTotalMinor: integer("debit_total_minor").notNull().default(0),
    creditTotalMinor: integer("credit_total_minor").notNull().default(0),
    balanceMinor: integer("balance_minor").notNull().default(0), // signed along normal_balance
    lastJournalId: text("last_journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    index("lab_tenant_ccy_idx").on(t.tenantId, t.currency),
    check("lab_debit_bounds_chk", sql.raw(`"debit_total_minor" >= 0 AND "debit_total_minor" <= ${MAX_SAFE}`)),
    check("lab_credit_bounds_chk", sql.raw(`"credit_total_minor" >= 0 AND "credit_total_minor" <= ${MAX_SAFE}`)),
    check("lab_bal_bounds_chk", sql.raw(`abs("balance_minor") <= ${MAX_SAFE}`)),
    check("lab_nonneg_chk", sql.raw(`"allow_negative" = 1 OR "balance_minor" >= 0`)),
  ],
);

// 6. Holds / Reservations (tracks lifecycle of funds reserved in wallet:<id>:held)
export const ledgerHolds = sqliteTable(
  "ledger_holds",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    walletId: text("wallet_id").notNull(),
    transferId: text("transfer_id"), // FK to transfers.id when created by transfer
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
    index("ledger_holds_tenant_wallet_status_idx").on(t.tenantId, t.walletId, t.status),
    index("ledger_holds_tenant_transfer_idx").on(t.tenantId, t.transferId),
    check("lh_amount_bounds_chk", sql.raw(`"amount_minor" > 0 AND "amount_minor" <= ${MAX_SAFE}`)),
    check("lh_status_chk", sql.raw(`"status" IN ('active','captured','released','expired')`)),
    check(
      "lh_resolution_chk",
      sql.raw(
        `("status" = 'active' AND "release_journal_id" IS NULL AND "capture_journal_id" IS NULL) OR ("status" = 'captured' AND "capture_journal_id" IS NOT NULL AND "release_journal_id" IS NULL) OR ("status" IN ('released','expired') AND "release_journal_id" IS NOT NULL AND "capture_journal_id" IS NULL)`,
      ),
    ),
  ],
);
```

---

## 3. SQLite / D1 Triggers (Custom Migration SQL)

Append verbatim to the F1 Drizzle migration file (after `CREATE TABLE` statements). Compatible with both Cloudflare D1 and Node 24 `node:sqlite`.

```sql
-- Immutability: ledger_journals
CREATE TRIGGER trg_lj_no_update BEFORE UPDATE ON ledger_journals
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journals cannot be updated'); END;

CREATE TRIGGER trg_lj_no_delete BEFORE DELETE ON ledger_journals
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journals cannot be deleted'); END;

-- Immutability: ledger_entries
CREATE TRIGGER trg_le_no_update BEFORE UPDATE ON ledger_entries
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_entries cannot be updated'); END;

CREATE TRIGGER trg_le_no_delete BEFORE DELETE ON ledger_entries
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_entries cannot be deleted'); END;

-- Immutability: ledger_journal_seals
CREATE TRIGGER trg_ljs_no_update BEFORE UPDATE ON ledger_journal_seals
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journal_seals cannot be updated'); END;

CREATE TRIGGER trg_ljs_no_delete BEFORE DELETE ON ledger_journal_seals
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journal_seals cannot be deleted'); END;

-- Guard entry insert: reject sealed journal, tenant mismatch, currency/exponent mismatch, closed account
CREATE TRIGGER trg_le_before_insert BEFORE INSERT ON ledger_entries
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM ledger_journal_seals WHERE journal_id = NEW.journal_id
  ) THEN RAISE(ABORT, 'LEDGER_SEALED: cannot append entry to sealed journal') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM ledger_journals j
    WHERE j.id = NEW.journal_id
      AND j.tenant_id = NEW.tenant_id
      AND j.currency = NEW.currency
      AND j.minor_unit_exponent = NEW.minor_unit_exponent
  ) THEN RAISE(ABORT, 'LEDGER_JOURNAL_MISMATCH: tenant/currency/exponent mismatch') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM ledger_accounts a
    WHERE a.id = NEW.account_id
      AND a.tenant_id = NEW.tenant_id
      AND a.currency = NEW.currency
      AND a.minor_unit_exponent = NEW.minor_unit_exponent
      AND a.status != 'closed'
  ) THEN RAISE(ABORT, 'LEDGER_ACCOUNT_MISMATCH: tenant/currency/exponent/status invalid') END;
END;

-- Atomic Zero-Sum Batch Seal Verification (runs as final insert inside db.batch())
CREATE TRIGGER trg_ljs_before_insert BEFORE INSERT ON ledger_journal_seals
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM ledger_journals j
    WHERE j.id = NEW.journal_id
      AND j.tenant_id = NEW.tenant_id
      AND j.currency = NEW.currency
  ) THEN RAISE(ABORT, 'SEAL_JOURNAL_MISMATCH') END;

  SELECT CASE WHEN (
    SELECT COUNT(*) FROM ledger_entries WHERE journal_id = NEW.journal_id
  ) < 2 THEN RAISE(ABORT, 'SEAL_MIN_ENTRIES') END;

  SELECT CASE WHEN (
    SELECT COUNT(*) FROM ledger_entries WHERE journal_id = NEW.journal_id
  ) != NEW.expected_entry_count THEN RAISE(ABORT, 'SEAL_ENTRY_COUNT_MISMATCH') END;

  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT currency) FROM ledger_entries WHERE journal_id = NEW.journal_id
  ) != 1 THEN RAISE(ABORT, 'MIXED_CURRENCY_NOT_SUPPORTED') END;

  SELECT CASE WHEN (
    SELECT typeof(SUM(CASE WHEN direction = 'debit' THEN amount_minor ELSE 0 END))
    FROM ledger_entries WHERE journal_id = NEW.journal_id
  ) != 'integer' THEN RAISE(ABORT, 'SEAL_DEBIT_SUM_OVERFLOW') END;

  SELECT CASE WHEN (
    SELECT typeof(SUM(CASE WHEN direction = 'credit' THEN amount_minor ELSE 0 END))
    FROM ledger_entries WHERE journal_id = NEW.journal_id
  ) != 'integer' THEN RAISE(ABORT, 'SEAL_CREDIT_SUM_OVERFLOW') END;

  SELECT CASE WHEN (
    SELECT COALESCE(SUM(CASE WHEN direction = 'debit' THEN amount_minor ELSE 0 END), 0)
    FROM ledger_entries WHERE journal_id = NEW.journal_id
  ) != NEW.total_debit_minor THEN RAISE(ABORT, 'SEAL_DEBIT_TOTAL_MISMATCH') END;

  SELECT CASE WHEN (
    SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_minor ELSE 0 END), 0)
    FROM ledger_entries WHERE journal_id = NEW.journal_id
  ) != NEW.total_credit_minor THEN RAISE(ABORT, 'SEAL_CREDIT_TOTAL_MISMATCH') END;

  SELECT CASE WHEN NEW.total_debit_minor != NEW.total_credit_minor
    THEN RAISE(ABORT, 'SEAL_UNBALANCED_JOURNAL') END;
END;

-- Reversal integrity: original journal must exist in same tenant & currency, and cannot reverse a reversal
CREATE TRIGGER trg_lj_reversal_guard BEFORE INSERT ON ledger_journals
WHEN NEW.journal_type = 'reversal'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM ledger_journals orig
    WHERE orig.id = NEW.reverses_journal_id
      AND orig.tenant_id = NEW.tenant_id
      AND orig.currency = NEW.currency
      AND orig.minor_unit_exponent = NEW.minor_unit_exponent
  ) THEN RAISE(ABORT, 'REVERSAL_ORIGINAL_INVALID') END;
END;
```

> **Note on Reversing a Reversal:** Policy decision for F1 — allow reversing a mistaken reversal only as an explicit `adjustment` journal with dual-approval, or keep `trg_lj_reversal_guard` disallowing chained reversals unless explicitly needed. To disallow chained reversals add `AND orig.journal_type != 'reversal'` above.

---

## 4. Exact `db.batch()` Posting Contract (`postJournalBatch`)

**Mandatory rule (`FD-002`):** Generate **all** UUIDs, `entrySeq`, `totalDebitMinor`, `totalCreditMinor`, and `requestHash` in TypeScript **before** calling `db.batch()`. Statement order inside one atomic `db.batch([...])`:

1. `INSERT INTO idempotency_keys (...)` (unique `(tenant_id, operation, idempotency_key)` — aborts batch on replay so handler returns cached response or `409`).
2. `INSERT INTO ledger_journals (...)`
3. `INSERT INTO ledger_entries (...)` × `N` (ordered `entrySeq = 0..N-1`)
4. `INSERT INTO ledger_journal_seals (...)` — verifies balance, entry count, currency, integer sum.
5. `UPDATE ledger_account_balances SET debit_total_minor = debit_total_minor + ?, credit_total_minor = credit_total_minor + ?, balance_minor = balance_minor + ?, last_journal_id = ?, updated_at = ? WHERE account_id = ? AND tenant_id = ?` × touched accounts — **`CHECK (allow_negative = 1 OR balance_minor >= 0)` rolls back the entire batch on insufficient funds.**
6. *(Optional caller-supplied atomic statements)* `INSERT/UPDATE ledger_holds`, `UPDATE transfers` (CAS `WHERE status = ? AND version = ?`), `INSERT transfer_events`, `INSERT outbox_events`, `INSERT audit_logs`.

> **D1 `batch()` Error Mapping:** Catch trigger message substrings (`LEDGER_IMMUTABLE`, `SEAL_UNBALANCED_JOURNAL`, `lab_nonneg_chk`, `SQLITE_CONSTRAINT_UNIQUE`) and map to typed `AppError` codes (`409` idempotency mismatch / double-reversal / conflict, `422` insufficient funds / unbalanced / currency mismatch, `400` invalid money input).

---

## 5. Deferred to F4 (Live Money Gate)

- `balance_snapshots` (daily/monthly materialized checkpoints) and `accounting_periods` (hard period close locks).
- Multi-leg `settlement_records` clearing-batch tables linked to bank statements (F2 uses `transfers.provider_settlement_ref` + `settled_at`).
- Cross-currency FX clearing journals (`fx_quotes`, `fx_clearing:<C>`, `fx_rounding_gain_loss`).

---

## 6. Binary Acceptance Criteria

| # | Gate | Pass Criterion |
|---|---|---|
| L1 | Immutability | Direct SQL `UPDATE`/`DELETE` on `ledger_journals`, `ledger_entries`, `ledger_journal_seals` aborts on both `node:sqlite` and Miniflare D1 |
| L2 | Seal Integrity | Unbalanced batch (`debit != credit`), 1-entry journal, mixed-currency entries, or post-seal entry append aborts and leaves `0` orphan rows |
| L3 | Reversal Uniqueness | Reversing same `journal_id` twice fails with `UNIQUE` constraint (`409`); reversing flips all legs identically |
| L4 | Non-Negative Wallet | `20` concurrent `$10` holds against a `$50` wallet result in exactly `5` succeeded holds, `15` aborted batches, `available = $0`, `held = $50` |
| L5 | Reproducible Balance | Recomputing `SUM(signed entries)` from sealed `ledger_entries` matches `ledger_account_balances.balance_minor` for 100% of accounts |
