# SPEC-F0 — Cloudflare D1 vs. Node 24 `node:sqlite` Parity Test Harness

> **Status:** Phase 1 Technical Spec (Mandatory Before F1 Completes)
> **Owner:** `@fintech-ledger-qa`
> **Decisions:** `FD-001`, `FD-002` (`docs/wiki/decisions.md`)
> **Verified Baseline:** `drizzle-orm@0.45.4`, `Node v24.13.0`, AutoApply `src/db/index.ts`

---

## 1. Empirically Verified Divergence Matrix

| Divergence | Local `node:sqlite` (`sqlite-proxy`) | Real Cloudflare D1 (`workerd` / Binding) | Why Naive Tests Lie |
|---|---|---|---|
| **Transaction API** | `sqlite-proxy` runs `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`. AutoApply `src/db/index.ts:80` promotes `BEGIN` → `BEGIN IMMEDIATE`. | `drizzle-orm/d1` (`session.js:61-72`) emits raw `begin`/`commit`/`rollback`/`savepoint` — **D1 explicitly REJECTS these statements!** Only `env.DB.batch([...])` runs atomically. | Tests calling `db.transaction()` pass 100% on `node:sqlite` and crash in production D1. |
| **JS `BigInt` Bindings** | `node:sqlite` accepts `bigint` params on insert, then throws `RangeError [ERR_OUT_OF_RANGE]` on read `> 2^53 - 1` unless `stmt.setReadBigInts(true)` is set. | D1 binding **does NOT support JS `BigInt`** params; safe JS integer range is `±9007199254740991`. | Tests inserting `BigInt` pass locally and fail type/serialization in D1. |
| **In-Batch Control Flow** | `tx.run()` lets JS read `SELECT` results or `changes` mid-transaction before issuing the next statement. | `db.batch([...])` is a single round-trip array; **Statement 2 cannot branch on Statement 1's output in JS**. | Read-then-write logic outside `batch()` introduces TOCTOU double-spend races. |
| **Error Shapes** | Node `SQLITE_CONSTRAINT_*` (`err.code` string). | D1 wraps errors as `Error("D1_ERROR: UNIQUE constraint failed: ...")` (no `err.code` property guaranteed). | Error matchers checking only `err.code` miss D1 constraint errors. |

---

## 2. Mandatory Repository Port (`DbBatchPort`)

Every Fintech repository writes multi-statement mutations exclusively through a single driver-agnostic batch port — **never** `db.transaction()`.

```ts
import type { SQLiteInsertBase, SQLiteUpdateBase, SQLiteDeleteBase } from "drizzle-orm/sqlite-core";

export type BatchableStatement =
  | { sql: string; params: (string | number | Uint8Array | null)[] };

export interface BatchResultItem {
  changes: number;
  lastInsertRowid: number | null;
}

export interface DbBatchPort {
  readonly driver: "node-sqlite" | "d1";
  /** Executes all statements atomically; aborts and rolls back ALL on any constraint/trigger failure. */
  executeBatch(statements: readonly BatchableStatement[]): Promise<readonly BatchResultItem[]>;
  /** Read-only query helpers (never pass native bigint in params). */
  queryAll<T>(sqlText: string, params?: readonly (string | number | Uint8Array | null)[]): Promise<T[]>;
  queryFirst<T>(sqlText: string, params?: readonly (string | number | Uint8Array | null)[]): Promise<T | null>;
}
```

### Driver Rules
- **`d1` adapter:** Validates every param has `typeof p !== "bigint"` (throws immediately if violated, matching prod), maps statements to `env.DB.prepare(s.sql).bind(...s.params)`, calls `await env.DB.batch(prepared)`.
- **`node-sqlite` adapter:** Validates every param has `typeof p !== "bigint"` (**exact same guard as D1!**), wraps `statements` inside `client.exec("BEGIN IMMEDIATE;") ... COMMIT / ROLLBACK`, sets `PRAGMA foreign_keys = ON;` and `PRAGMA busy_timeout = 5000;`.
- **Error normalizer (`src/lib/db-errors.ts`):** Always inspect **both** `err.code` AND `err.message` chain (`D1_ERROR`, `UNIQUE constraint failed`, `CHECK constraint failed`, `LEDGER_IMMUTABLE`, `SEAL_UNBALANCED_JOURNAL`, `TRANSFER_EVENTS_IMMUTABLE`, `lab_nonneg_chk`).

---

## 3. Automated ESLint Static Guard (`eslint.config.mjs`)

Add to the Fintech repo's `eslint.config.mjs` from Day 1 (F0):

```js
{
  files: ["src/**/*.{ts,tsx}"],
  ignores: ["src/db/adapters/node-sqlite.ts"],
  rules: {
    "no-restricted-syntax": [
      "error",
      {
        selector: "CallExpression[callee.property.name='transaction']",
        message:
          "db.transaction() is banned (FD-002): drizzle-orm/d1 emits raw BEGIN/COMMIT which Cloudflare D1 rejects. Use DbBatchPort.executeBatch().",
      },
      {
        selector: "Literal[value=/\\b(BEGIN\\s+IMMEDIATE|SAVEPOINT|RELEASE\\s+SAVEPOINT)\\b/i]",
        message:
          "Raw SQL BEGIN IMMEDIATE / SAVEPOINT is banned outside src/db/adapters/node-sqlite.ts (FD-002).",
      },
    ],
  },
}
```

---

## 4. Dual-Driver Vitest Parity Matrix

Run the **identical** test suite (`tests/parity/*.parity.test.ts`) against both drivers in CI:

```ts
// tests/parity/harness.ts
export interface ParityDriverFixture {
  name: "node-sqlite" | "miniflare-d1";
  port: DbBatchPort;
  rawExec: (sql: string) => Promise<void>; // trigger/immutability tests only
  reset: () => Promise<void>;
  dispose: () => Promise<void>;
}
```

| Driver | Package / Runtime | CI Trigger |
|---|---|---|
| `node-sqlite` | Built-in Node 24 `DatabaseSync` (`:memory:` + temp WAL file) | Every `npm test` (sub-second feedback) |
| `miniflare-d1` | `miniflare` / `@cloudflare/vitest-pool-workers` with real `src/db/migrations/*.sql` applied | Every `npm run test:parity` & CI PR gate |

> **Package pin note:** Use the exact `miniflare` version compatible with `wrangler` installed at F0 scaffold; verify D1 migration SQL applies cleanly via `wrangler d1 migrations apply --local` as a smoke check.

---

## 5. Seven Mandatory Parity Test Cases (F0–F2 Gate)

| # | Test Case | Exact Assertion (Must Pass identically on BOTH Drivers) |
|---|---|---|
| P1 | **Raw `BEGIN` / `SAVEPOINT` rejection on D1** | `miniflare-d1` rejects `BEGIN IMMEDIATE` and `SAVEPOINT sp1`; `executeBatch()` succeeds atomically |
| P2 | **Unbalanced seal rolls back entire batch** | Batch inserting `[idempotency_key, journal, debit_entry(100), credit_entry(99), seal(100,100)]` aborts (`SEAL_CREDIT_TOTAL_MISMATCH` / `SEAL_UNBALANCED_JOURNAL`) and leaves `0` rows in `idempotency_keys`, `ledger_journals`, `ledger_entries`, `ledger_journal_seals` |
| P3 | **`BigInt` bind & `INTEGER` overflow** | Passing `100n` directly into `DbBatchPort` throws before driver hit; raw SQL inserting `9007199254740993` into `ledger_entries.amount_minor` fails `le_amount_bounds_chk`; `9007199254740991` succeeds and reads back as `9007199254740991n` via `fromDbInt()` |
| P4 | **Concurrent Idempotency Replay (`N = 20`)** | `Promise.all` of 20 identical `(tenantId, operation, idempotencyKey, requestHash)` batches creates **exactly 1** journal, **1** hold, **1** balance delta, **1** outbox row; all 20 callers resolve with identical stored response; reusing same key with a different `requestHash` returns `409 Conflict` |
| P5 | **Concurrent Double-Spend Race (`N = 20`)** | Wallet seeded with `5000` cents (`$50.00`); `Promise.all` of 20 independent `$10.00` hold batches results in **exactly 5** committed holds (`1000` each), **15** aborted batches (`lab_nonneg_chk`), final `available = 0`, `held = 5000`, `0` orphan journals |
| P6 | **Immutability Triggers** | Direct SQL `UPDATE` and `DELETE` on `ledger_journals`, `ledger_entries`, `ledger_journal_seals`, and `transfer_events` abort on both drivers; inserting into `ledger_entries` after sealing aborts (`LEDGER_SEALED`) |
| P7 | **Error-Shape Normalization** | `isUniqueConstraintError`, `isCheckConstraintError`, `isLedgerImmutableError`, `isInsufficientFundsError` return `true` identically for both `node-sqlite` errors and `miniflare-d1` `D1_ERROR` strings |

---

## 6. Binary Acceptance Criteria

| # | Gate | Pass Criterion |
|---|---|---|
| H1 | Static Guard | ESLint fails if any file under `src/` (outside `src/db/adapters/node-sqlite.ts`) calls `.transaction()` or embeds `BEGIN IMMEDIATE`/`SAVEPOINT` |
| H2 | Dual-Driver Green | `npm run test:parity` executes P1–P7 against **both** `node-sqlite` and `miniflare-d1` with exit code `0` |
| H3 | Migration Parity | All `src/db/migrations/*.sql` (including custom triggers) apply cleanly with zero warnings on both drivers |
| H4 | Zero Auto-Retry Masking | Harness verifies aborted batches never silently leave partial rows (`SELECT COUNT(*) = 0` check after every forced abort) |
