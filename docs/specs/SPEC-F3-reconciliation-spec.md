# SPEC-F3 — 3-Level Reconciliation & Exception Queue

> **Status:** Phase 1 Technical Spec (Ready for F3 Build)
> **Owner:** `@fintech-ledger-qa`
> **Decisions:** `FD-002`, `FD-004`, `FD-006` (`docs/wiki/decisions.md`)
> **Module:** `src/modules/reconciliation-audit/`
> **Cross-Spec Links:** `SPEC-F1-ledger-schema-and-invariants.md`, `SPEC-F2-transfer-state-machine.md`

---

## 1. Reconciliation Principles (Non-Negotiable)

1. **Read-only detection, never auto-fix:** Reconciliation NEVER modifies `ledger_journals`, `ledger_entries`, `ledger_account_balances`, or `transfers`. Any mismatch inserts a row into `reconciliation_exceptions` for operator review and explicit compensating reversal (or projection rebuild command).
2. **Idempotent runs:** Running reconciliation twice on unchanged state produces consistent metrics and deduplicates open exceptions via `fingerprint` (`UNIQUE WHERE status IN ('open','investigating')`).
3. **Tenant-scoped:** Every run and exception carries `tenant_id`; cross-tenant queries return `404`.
4. **D1-safe queries:** Keep invariant checks index-backed and bounded by `tenant_id` (and cursor-paginated over accounts if `> 500` accounts) so Worker CPU/D1 row-read budgets stay predictable.

---

## 2. Three Reconciliation Levels

| Level | Scope | Phase | Source vs. Comparison |
|---|---|---|---|
| **L1 — Internal Ledger Integrity** | Every journal & entry inside Fintech D1 | **F3 (Full)** | Structural & zero-sum invariants on `ledger_journals`, `ledger_entries`, `ledger_journal_seals` |
| **L2 — Ledger-to-Projection Check** | Cached balances & holds vs. immutable ledger | **F3 (Full)** | `ledger_account_balances` & `ledger_holds` vs. `SUM(sealed ledger_entries)` |
| **L3 — External Settlement Match** | Platform transfers vs. provider settlement feed | **F3 (Mocked Port Stub) / F4 (Live Parsers)** | `transfers (status IN ('processing','cancellation_pending','settled','failed'))` vs. `SettlementSource.listSettlements()` |

---

## 3. Exact Drizzle SQLite / D1 Schema (`src/db/schema/reconciliation.ts`)

```ts
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { tenants } from "./workspace";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991;

export const reconLevelValues = ["L1_ledger", "L2_projection", "L3_external"] as const;
export const reconRunStatusValues = ["running", "clean", "exceptions_found", "failed"] as const;
export const reconSeverityValues = ["critical", "high", "medium", "low"] as const;
export const reconExceptionStatusValues = [
  "open",
  "investigating",
  "resolved",
  "waived",
] as const;

export const reconExceptionCodeValues = [
  "UNSEALED_JOURNAL",
  "UNBALANCED_JOURNAL",
  "ENTRY_COUNT_INVALID",
  "MIXED_CURRENCY_JOURNAL",
  "ORPHAN_SEAL",
  "DUPLICATE_REVERSAL",
  "BALANCE_PROJECTION_DRIFT",
  "HOLD_PROJECTION_DRIFT",
  "STALE_ACTIVE_HOLD",
  "STUCK_IN_FLIGHT_TRANSFER",
  "EXTERNAL_MISSING_INTERNAL",
  "INTERNAL_MISSING_EXTERNAL",
  "EXTERNAL_AMOUNT_MISMATCH",
  "EXTERNAL_STATUS_MISMATCH",
] as const;

export const reconciliationRuns = sqliteTable(
  "reconciliation_runs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    level: text("level", { enum: reconLevelValues }).notNull(),
    status: text("status", { enum: reconRunStatusValues }).notNull().default("running"),
    triggeredBy: text("triggered_by").notNull(), // "cron" or userId
    windowStart: integer("window_start", { mode: "timestamp_ms" }),
    windowEnd: integer("window_end", { mode: "timestamp_ms" }),
    checkedCount: integer("checked_count").notNull().default(0),
    exceptionCount: integer("exception_count").notNull().default(0),
    errorSummary: text("error_summary"),
    correlationId: text("correlation_id").notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("recon_runs_tenant_started_idx").on(t.tenantId, sql`${t.startedAt} DESC`),
    index("recon_runs_tenant_level_idx").on(t.tenantId, t.level, t.status),
  ],
);

export const reconciliationExceptions = sqliteTable(
  "reconciliation_exceptions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    runId: text("run_id")
      .notNull()
      .references(() => reconciliationRuns.id, { onDelete: "restrict" }),
    level: text("level", { enum: reconLevelValues }).notNull(),
    code: text("code", { enum: reconExceptionCodeValues }).notNull(),
    severity: text("severity", { enum: reconSeverityValues }).notNull(),
    entityType: text("entity_type").notNull(), // "journal" | "account" | "hold" | "transfer" | "external_settlement"
    entityId: text("entity_id").notNull(),
    currency: text("currency"),
    expectedMinor: integer("expected_minor"),
    actualMinor: integer("actual_minor"),
    deltaMinor: integer("delta_minor"),
    // Deterministic SHA-256 of (tenantId, level, code, entityType, entityId) to dedupe open items
    fingerprint: text("fingerprint").notNull(),
    detailsJson: text("details_json", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}), // sanitized metadata only — zero PII/bank secrets
    status: text("status", { enum: reconExceptionStatusValues }).notNull().default("open"),
    assignedUserId: text("assigned_user_id"),
    resolutionNote: text("resolution_note"),
    resolutionJournalId: text("resolution_journal_id"), // optional compensating journal
    resolvedByUserId: text("resolved_by_user_id"),
    firstDetectedAt: integer("first_detected_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    lastDetectedAt: integer("last_detected_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("recon_exc_open_fingerprint_uidx")
      .on(t.fingerprint)
      .where(sql`${t.status} IN ('open','investigating')`),
    index("recon_exc_tenant_status_sev_idx").on(t.tenantId, t.status, t.severity),
    index("recon_exc_tenant_run_idx").on(t.tenantId, t.runId),
    check("re_fp_len_chk", sql.raw(`length("fingerprint") = 64`)),
    check(
      "re_minor_bounds_chk",
      sql.raw(
        `("expected_minor" IS NULL OR abs("expected_minor") <= ${MAX_SAFE}) AND ("actual_minor" IS NULL OR abs("actual_minor") <= ${MAX_SAFE}) AND ("delta_minor" IS NULL OR abs("delta_minor") <= ${MAX_SAFE})`,
      ),
    ),
    check(
      "re_resolved_chk",
      sql.raw(
        `"status" NOT IN ('resolved','waived') OR ("resolution_note" IS NOT NULL AND "resolved_by_user_id" IS NOT NULL AND "resolved_at" IS NOT NULL)`,
      ),
    ),
  ],
);
```

---

## 4. Exact Invariant SQL Queries

### Level 1 — Internal Ledger Integrity

```sql
-- L1a: Unsealed journals (critical — indicates bypassed batch or crash mid-script)
SELECT j.id AS entity_id, j.currency
FROM ledger_journals j
LEFT JOIN ledger_journal_seals s ON s.journal_id = j.id
WHERE j.tenant_id = ? AND s.journal_id IS NULL;

-- L1b: Unbalanced / <2 entries / mixed currency journals
SELECT e.journal_id AS entity_id,
       COUNT(*) AS entry_count,
       COUNT(DISTINCT e.currency) AS ccy_count,
       COALESCE(SUM(CASE WHEN e.direction = 'debit' THEN e.amount_minor ELSE 0 END), 0) AS debit_sum,
       COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_minor ELSE 0 END), 0) AS credit_sum
FROM ledger_entries e
WHERE e.tenant_id = ?
GROUP BY e.journal_id
HAVING entry_count < 2
    OR ccy_count != 1
    OR debit_sum != credit_sum;
```

### Level 2 — Ledger-to-Projection Check

```sql
-- L2a: Cached ledger_account_balances vs. sealed ledger_entries
SELECT a.id AS account_id,
       a.currency,
       b.balance_minor AS actual_minor,
       COALESCE(SUM(
         CASE
           WHEN a.normal_balance = 'debit' AND e.direction = 'debit' THEN e.amount_minor
           WHEN a.normal_balance = 'debit' AND e.direction = 'credit' THEN -e.amount_minor
           WHEN a.normal_balance = 'credit' AND e.direction = 'credit' THEN e.amount_minor
           ELSE -e.amount_minor
         END
       ), 0) AS expected_minor
FROM ledger_accounts a
JOIN ledger_account_balances b ON b.account_id = a.id
LEFT JOIN ledger_entries e ON e.account_id = a.id
  AND EXISTS (SELECT 1 FROM ledger_journal_seals s WHERE s.journal_id = e.journal_id)
WHERE a.tenant_id = ?
GROUP BY a.id, a.currency, a.normal_balance, b.balance_minor
HAVING actual_minor != expected_minor;

-- L2b: Active holds sum vs. wallet:*:held balance projection
SELECT h.held_account_id AS account_id,
       h.currency,
       b.balance_minor AS actual_minor,
       COALESCE(SUM(h.amount_minor), 0) AS expected_minor
FROM ledger_holds h
JOIN ledger_account_balances b ON b.account_id = h.held_account_id
WHERE h.tenant_id = ? AND h.status = 'active'
GROUP BY h.held_account_id, h.currency, b.balance_minor
HAVING actual_minor != expected_minor;

-- L2c: Transfers stuck in processing / cancellation_pending past SLA (default 60 min in sandbox)
SELECT id AS transfer_id, status, currency, amount_minor
FROM transfers
WHERE tenant_id = ?
  AND status IN ('processing', 'cancellation_pending')
  AND updated_at < ?;
```

### Level 3 — External Settlement Port (`SettlementSource`, Mocked in F3)

```ts
export interface ExternalSettlementLine {
  providerName: string;
  providerTransferRef: string;
  providerSettlementRef: string;
  status: "settled" | "failed" | "pending";
  amountMinor: bigint;
  currency: CurrencyCode;
  settledAt: Date | null;
}

export interface SettlementSource {
  listSettlements(params: {
    tenantId: string;
    windowStart: Date;
    windowEnd: Date;
    cursor?: string;
  }): Promise<{ items: ExternalSettlementLine[]; nextCursor?: string }>;
}
```

Matching rules (F3 mock + F4 live):
1. External `settled` row with no matching `transfers` row → `EXTERNAL_MISSING_INTERNAL` (`critical`).
2. Internal `settled` transfer inside window missing from external feed → `INTERNAL_MISSING_EXTERNAL` (`high`).
3. Matched ref with `external.amountMinor !== transfer.amountMinor` or currency mismatch → `EXTERNAL_AMOUNT_MISMATCH` (`critical`).
4. Matched ref with `external.status !== transfer.status` (e.g. provider `settled`, internal still `processing`/`cancellation_pending`) → `EXTERNAL_STATUS_MISMATCH` (`high`).

---

## 5. Exception Resolution Workflow & RBAC

- **Allowed roles:** `OWNER`, `ADMIN`, `FINANCE`, `COMPLIANCE` (read + investigate); `OWNER`, `ADMIN`, `FINANCE` (resolve/waive; `critical` waivers require `OWNER` or `COMPLIANCE` note).
- **Transitions:** `open -> investigating -> resolved | waived`. Terminal states require `resolution_note` (`>= 10 chars`), `resolved_by_user_id`, `resolved_at`, and emit an `audit_logs` entry.
- **No silent dismissal:** Closing a `BALANCE_PROJECTION_DRIFT` requires either running the explicit projection-rebuild admin job (which recomputes from sealed `ledger_entries` only) or linking a compensating `resolution_journal_id`.

---

## 6. Deferred to F4 (Live Money Gate)

- Real bank/rail statement parsers (BAI2, CAMT.053, Stripe Balance Transactions, ACH return files).
- T+1 / T+2 settlement cut-off timing tolerance windows & automated fee/FX variance matching.
- Escalation paging (PagerDuty/Opsgenie) for `critical` exceptions.

---

## 7. Binary Acceptance Criteria

| # | Gate | Pass Criterion |
|---|---|---|
| R1 | Clean Run | Balanced ledger + matched projections + matching mocked settlements yield `status = 'clean'`, `exceptionCount = 0` |
| R2 | L1 Detection | Synthetic unsealed journal (inserted in test bypassing seal) triggers `UNSEALED_JOURNAL` (`critical`) |
| R3 | L2 Detection | Synthetic drift in `ledger_account_balances` triggers `BALANCE_PROJECTION_DRIFT` with exact `expectedMinor`, `actualMinor`, `deltaMinor` — ledger tables unchanged |
| R4 | Dedupe | Re-running reconciliation produces `0` duplicate open rows for same `fingerprint` |
| R5 | L3 Mock Stub | `MockSettlementSource` returning an amount mismatch triggers `EXTERNAL_AMOUNT_MISMATCH` (`critical`) |
| R6 | Resolution Audit | Attempting `resolved` without `resolutionNote` fails DB `CHECK` and returns `400` |
