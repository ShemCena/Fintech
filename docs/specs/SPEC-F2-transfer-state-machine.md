# SPEC-F2 — Transfer State Machine, Holds & Authorization/Settlement Separation

> **Status:** Phase 1 Technical Spec (Ready for F2 Build)
> **Owner:** `@fintech-ledger-qa`
> **Decisions:** `FD-002`, `FD-004`, `FD-005` (`docs/wiki/decisions.md`)
> **Cross-Spec Links:** `SPEC-F1-ledger-schema-and-invariants.md`, `SPEC-F0-providers-and-approvals.md`, `SPEC-SEC-03-maker-checker-hook.md`
> **Module:** `src/modules/transfers-payouts/`

---

## 1. Expanded State Machine (Auth vs. Settlement Explicitly Separated)

```text
draft ──submit──► initiated ──requires_approval──► pending_approval ──approve──► authorized ──dispatch──► processing ──provider_settled──► settled (terminal)
  │                   │                                   │                          │                       │      └──provider_failed───► failed  (terminal)
  │                   └──auto_authorize───────────────────┼──────────────────────────┘                       │
  │                                                       ├──reject────────────► cancelled (terminal)        └──request_cancel──► cancellation_pending
  └──cancel───────────────────────────────────────────────┼──edit (reset draft)                              │                         ├──cancel_confirmed──► cancelled (terminal)
                                                          └──cancel────────────► cancelled (terminal)        │                         └──already_settled───► settled   (terminal)
                                                                                                             │                         └──cancel_rejected───► processing
```

**Why separated:**
- **`authorized` ≠ `settled`:** At `authorized`, funds are **reserved in `wallet:<id>:held`** and maker-checker approval is bound to `payloadHash`, **but money has not left the platform**.
- **`processing`:** Request dispatched to `PayoutProvider` — outcome is **in-flight/uncertain**. Never release a hold while in `processing` or `cancellation_pending` (prevents double-refund if the rail actually settles!).
- **`settled`:** Final irrevocable clearing leg moves funds from `wallet:<id>:held` to `payout_clearing:<C>`. Post-settlement corrections require a **separate compensating reversal journal** (F4 handles rail chargebacks/returns `returned`).

---

## 2. Exact Drizzle SQLite / D1 Schema (`src/db/schema/transfers.ts`)

```ts
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { ledgerAccounts, ledgerHolds, ledgerJournals } from "./ledger";
import { tenants } from "./workspace";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991;

export const transferStatusValues = [
  "draft",
  "initiated",
  "pending_approval",
  "authorized",
  "processing",
  "cancellation_pending",
  "settled",
  "failed",
  "cancelled",
] as const;

export const transferKindValues = ["internal", "external_payout"] as const;

export const transfers = sqliteTable(
  "transfers",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: transferKindValues }).notNull(),
    status: text("status", { enum: transferStatusValues }).notNull().default("draft"),
    sourceWalletId: text("source_wallet_id").notNull(),
    sourceAvailableAccountId: text("source_available_account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    sourceHeldAccountId: text("source_held_account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    destinationWalletId: text("destination_wallet_id"), // set for internal transfers
    destinationAccountId: text("destination_account_id").references(() => ledgerAccounts.id, {
      onDelete: "restrict",
    }), // internal dst or payout_clearing:<CCY>
    externalBeneficiaryRef: text("external_beneficiary_ref"), // tokenized ref ONLY (zero PAN/IBAN/routing)
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    // SHA-256 hex of canonical {kind, sourceWalletId, destination*, amountMinor, currency, minorUnitExponent, memo}
    payloadHash: text("payload_hash").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    // Risk & Maker-Checker binding
    requiresApproval: integer("requires_approval", { mode: "boolean" }).notNull().default(false),
    makerUserId: text("maker_user_id").notNull(),
    approvalId: text("approval_id"), // FK to approval_requests.id when requiresApproval=true
    approvedPayloadHash: text("approved_payload_hash"), // must equal payloadHash to authorize/dispatch
    // Ledger links
    holdId: text("hold_id").references(() => ledgerHolds.id, { onDelete: "restrict" }),
    holdJournalId: text("hold_journal_id").references(() => ledgerJournals.id, { onDelete: "restrict" }),
    settlementJournalId: text("settlement_journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    releaseJournalId: text("release_journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    // Provider settlement fields (full settlement_records table deferred to F4)
    providerName: text("provider_name"), // "mock" in F2
    providerTransferRef: text("provider_transfer_ref"),
    providerSettlementRef: text("provider_settlement_ref"),
    failureCode: text("failure_code"),
    failureReason: text("failure_reason"), // sanitized, zero raw PII/secrets
    memo: text("memo"),
    // Optimistic concurrency + event ordering
    version: integer("version").notNull().default(1),
    aggregateVersion: integer("aggregate_version").notNull().default(1),
    authorizedAt: integer("authorized_at", { mode: "timestamp_ms" }),
    dispatchedAt: integer("dispatched_at", { mode: "timestamp_ms" }),
    settledAt: integer("settled_at", { mode: "timestamp_ms" }),
    failedAt: integer("failed_at", { mode: "timestamp_ms" }),
    cancelledAt: integer("cancelled_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("transfers_tenant_idem_uidx").on(t.tenantId, t.idempotencyKey),
    uniqueIndex("transfers_provider_ref_uidx")
      .on(t.providerName, t.providerTransferRef)
      .where(sql`${t.providerTransferRef} IS NOT NULL`),
    index("transfers_tenant_status_created_idx").on(t.tenantId, t.status, sql`${t.createdAt} DESC`),
    index("transfers_tenant_src_wallet_idx").on(t.tenantId, t.sourceWalletId),
    check("tr_amount_bounds_chk", sql.raw(`"amount_minor" > 0 AND "amount_minor" <= ${MAX_SAFE}`)),
    check("tr_payload_hash_chk", sql.raw(`length("payload_hash") = 64`)),
    check("tr_kind_chk", sql.raw(`"kind" IN ('internal','external_payout')`)),
    check(
      "tr_status_chk",
      sql.raw(`"status" IN ('draft','initiated','pending_approval','authorized','processing','cancellation_pending','settled','failed','cancelled')`),
    ),
    check(
      "tr_dest_chk",
      sql.raw(`("kind" = 'internal' AND "destination_wallet_id" IS NOT NULL AND "external_beneficiary_ref" IS NULL) OR ("kind" = 'external_payout' AND "external_beneficiary_ref" IS NOT NULL)`),
    ),
    check("tr_version_chk", sql.raw(`"version" >= 1 AND "aggregate_version" >= 1`)),
    check(
      "tr_settled_chk",
      sql.raw(`"status" != 'settled' OR ("settlement_journal_id" IS NOT NULL AND "settled_at" IS NOT NULL)`),
    ),
  ],
);

// Append-only Transition Audit Log
export const transferEvents = sqliteTable(
  "transfer_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    transferId: text("transfer_id")
      .notNull()
      .references(() => transfers.id, { onDelete: "restrict" }),
    fromStatus: text("from_status", { enum: transferStatusValues }), // null on creation
    toStatus: text("to_status", { enum: transferStatusValues }).notNull(),
    aggregateVersion: integer("aggregate_version").notNull(),
    actorType: text("actor_type", { enum: ["user", "system", "provider_webhook"] }).notNull(),
    actorId: text("actor_id"),
    reason: text("reason"),
    journalId: text("journal_id").references(() => ledgerJournals.id, { onDelete: "restrict" }),
    correlationId: text("correlation_id").notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("transfer_events_agg_ver_uidx").on(t.transferId, t.aggregateVersion),
    index("transfer_events_tenant_tr_idx").on(t.tenantId, t.transferId, sql`${t.aggregateVersion} ASC`),
  ],
);
```

Immutability triggers (add to F2 migration):
```sql
CREATE TRIGGER trg_te_no_update BEFORE UPDATE ON transfer_events
BEGIN SELECT RAISE(ABORT, 'TRANSFER_EVENTS_IMMUTABLE'); END;
CREATE TRIGGER trg_te_no_delete BEFORE DELETE ON transfer_events
BEGIN SELECT RAISE(ABORT, 'TRANSFER_EVENTS_IMMUTABLE'); END;
```

---

## 3. Complete Transition Matrix (Ledger Effects & Guards)

| From | Action | To | Precondition / Guard | Atomic Ledger Journal Posted in Same `db.batch()` | Hold Effect |
|---|---|---|---|---|---|
| *(none)* | `createDraft` | `draft` | Currency enabled, valid `Money`, `idempotency_key` unique | None | None |
| `draft` | `editDraft` | `draft` | Only allowed in `draft`! Recomputes `payloadHash` (`version+1`). (Also resets `pending_approval`/`authorized`? See §4) | None | None |
| `draft` | `submit` | `initiated` | Checks `tenant_transfer_limits` (`per_tx`, `daily`) | None | None |
| `initiated` | `routeApproval` (over threshold) | `pending_approval` | `approval_threshold_minor` exceeded or policy requires approval | None (creates `approval_requests` row bound to `payloadHash`) | None |
| `initiated` | `autoAuthorize` (under threshold) | `authorized` | No approval required; wallet `status = 'active'` | **HOLD:** DR `available`, CR `held` | Insert `ledger_holds` (`active`) |
| `pending_approval` | `approve` | `authorized` | `checkerUserId !== makerUserId`, `approvedPayloadHash === payloadHash`, approval not expired | **HOLD:** DR `available`, CR `held` | Insert `ledger_holds` (`active`) |
| `pending_approval` | `reject` | `cancelled` | `checkerUserId !== makerUserId` (or maker self-cancel) | None | None |
| `draft` / `pending_approval` | `cancel` | `cancelled` | No hold active | None | None |
| `authorized` | `cancel` | `cancelled` | Before provider dispatch | **RELEASE:** DR `held`, CR `available` | `active -> released` |
| `authorized` | `dispatch` (internal) | `settled` | `approvedPayloadHash === payloadHash` (if approval required) | **SETTLEMENT:** DR `src:held`, CR `dst:available` | `active -> captured` |
| `authorized` | `dispatch` (external) | `processing` | Record `providerName`, persist `dispatchedAt` + enqueue outbox/provider call | None (hold stays `active`!) | Unchanged (`active`) |
| `processing` | `providerSettled` | `settled` | Verified provider event / poll; `providerSettlementRef` set | **SETTLEMENT:** DR `src:held`, CR `payout_clearing:<C>` | `active -> captured` |
| `processing` | `providerFailed` | `failed` | Verified terminal failure from provider | **RELEASE:** DR `src:held`, CR `src:available` | `active -> released` |
| `processing` | `requestCancel` | `cancellation_pending` | Sends `provider.cancelPayout()` — **does NOT release hold!** | None | Unchanged (`active`) |
| `cancellation_pending` | `cancelConfirmed` | `cancelled` | Provider confirmed cancellation | **RELEASE:** DR `src:held`, CR `src:available` | `active -> released` |
| `cancellation_pending` | `cancelRejected` | `processing` | Provider refused cancel (still in flight) | None | Unchanged (`active`) |
| `cancellation_pending` | `alreadySettled` | `settled` | Provider settled before cancel landed | **SETTLEMENT:** DR `src:held`, CR `payout_clearing:<C>` | `active -> captured` |

**Every illegal transition** (e.g., `settled -> cancelled`, `processing -> cancelled`, `draft -> settled`, `authorized -> initiated`) **must fail with `409 INVALID_TRANSFER_TRANSITION`**.

---

## 4. CAS Concurrency & `payloadHash` Invalidation Guard

Because Cloudflare D1 `db.batch()` cannot inspect Statement 1's `changes` in JS before Statement 2, **protect every state transition with a trigger guard OR unique event row**:

- **`transfer_events_agg_ver_uidx (transfer_id, aggregate_version)`:**
  - Before calling `db.batch()`, read current `status`, `version`, `aggregateVersion`.
  - Include:
    1. `UPDATE transfers SET status = :to, version = version + 1, aggregate_version = aggregate_version + 1, ... WHERE id = :id AND tenant_id = :t AND status = :from AND version = :expectedVer;`
    2. `INSERT INTO transfer_events (..., from_status = :from, to_status = :to, aggregate_version = :expectedAggVer + 1, ...)`
  - If a concurrent writer already incremented `aggregate_version`, **Statement 2 hits `UNIQUE` constraint on `(transfer_id, aggregate_version)` and rolls back the entire `db.batch()`** (including any ledger journal, hold update, or outbox event!).
  - **Result:** 100% atomic CAS across D1 `batch()` without JS round-trips!
- **Edit-invalidates-approval rule (`FD-004`):**
  - Direct edits to `amountMinor`, `currency`, `destination*`, `externalBeneficiaryRef`, or `memo` are **rejected** in `authorized`/`processing`/`cancellation_pending`/`settled`/`failed`/`cancelled`.
  - Editing while in `pending_approval` atomically marks the existing `approval_requests` row `invalidated`, clears `approvedPayloadHash`, computes new `payloadHash`, and transitions back to `draft` (forces fresh submission & approval).

---

## 5. External Provider Dispatch Ordering (Zero Ghost Payouts)

1. Transition `authorized -> processing` **commits first** inside `db.batch()` (hold stays `active`, `outbox_events` gets `payout.dispatch_requested` with `idempotencyKey = transfer.idempotencyKey`).
2. Worker calls `PayoutProvider.initiatePayout({ idempotencyKey, ... })` **outside** the DB transaction.
3. On ambiguous timeout / `5xx`, transfer **remains `processing`**; retry worker re-invokes `initiatePayout` with the **exact same `idempotencyKey`** (never mint a fresh key!).
4. Never call `PayoutProvider` synchronously inside a DB transaction.

---

## 6. Deferred to F4 (Live Money Gate)

- Partial settlements, multi-hop correspondent clearing, automated retry rail routing.
- Post-settlement chargeback / return state (`settled -> returned` via compensating reversal).
- Full `settlement_records` table linking batches to BAI2/CAMT.053 statements.

---

## 7. Binary Acceptance Criteria

| # | Gate | Pass Criterion |
|---|---|---|
| T1 | Exhaustive Transition Test | Every `(from, to)` pair not listed in §3 returns `409 INVALID_TRANSFER_TRANSITION` |
| T2 | Auth vs. Settlement | After `authorized`, `wallet:available` decreased, `wallet:held` increased, `payout_clearing` untouched (`0`) |
| T3 | Cancel-in-Flight Safety | `processing -> cancellation_pending` leaves hold `active`; subsequent `alreadySettled` posts settlement cleanly with zero double-refund |
| T4 | Payload Edit Invalidation | Editing a `pending_approval` transfer resets to `draft` and invalidates prior approval; approving with stale `payloadHash` fails (`409`) |
| T5 | Concurrent CAS Race | `2` concurrent transitions on the same `version` result in exactly `1` commit and `1` atomic rollback via `transfer_events_agg_ver_uidx` (zero duplicate journals) |
| T6 | Maker ≠ Checker | Self-approval rejected (`403 SELF_APPROVAL_FORBIDDEN`) |
| T7 | Ambiguous Dispatch Retry | Simulated provider timeout keeps status `processing` and retries with identical `idempotencyKey` |
