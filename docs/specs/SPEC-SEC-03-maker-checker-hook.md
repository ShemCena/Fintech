# SPEC-SEC-03 — Lean Maker-Checker Contract (F2) & F4 Risk Extension Hook

| Metadata | Value |
|---|---|
| **Status** | Phase 1 Technical Specification (Implementation-Ready) |
| **Owner** | `fintech-security-ux` |
| **Decisions** | `FD-002`, `FD-003`, `FD-004` |
| **Scope** | Lean F2 Sandbox (`risk-and-approvals`) + Clean F4 Dynamic-Risk Seam |
| **Cross-Specs** | `SPEC-F0-providers-and-approvals.md`, `SPEC-F2-transfer-state-machine.md`, `SPEC-SEC-01-auth-rbac-mfa.md` |

> **Hard Runtime Constraints:** All multi-statement D1 mutations execute inside `db.batch([...])` exclusively — **never** `db.transaction()`. Monetary amounts use `Money` (`bigint` + `minorUnitExponent`) in domain logic and `INTEGER` bounded by `CHECK (abs(amount_minor) <= 9007199254740991)` in D1 (`toSafeDbInt` / `fromDbInt`).

---

## 1. Design Boundary (Lean F2 vs. Deferred F4)

| Capability | F2 Sandbox (Adopt Now) | F4 Live-Money Gate (Deferred) |
|---|---|---|
| **Separation of duties** | Hard `maker_user_id !== checker_user_id` (no override flag!) | Multi-quorum (`2-of-N` tiered approvals) |
| **Trigger policy** | Flat `tenant_transfer_limits.approval_threshold_minor` per `(tenant_id, currency)` + mandatory for all `ledger:reverse` adjustments | Dynamic multi-factor risk engine (beneficiary age, velocity windows, geo/sanctions, customer tier) |
| **Tamper invalidation** | Canonical SHA-256 `payload_hash` + `transfer_version` bound at approval creation; any edit transitions approval to `invalidated` | Same invariant preserved unchanged |
| **Step-up auth** | Calls `requireRecentAuth(actor, { maxAgeSeconds: 300 })` (`SPEC-SEC-01`) | Mandatory MFA enforcement (`MFA_ENFORCED=true`) |
| **Decision audit** | Append-only `approval_decisions` + `audit_logs` | Signed tamper-evident approval receipts |

---

## 2. Canonical Payload Hash (Prevents Approval Bait-and-Switch)

```ts
// Deterministic canonical JSON (sorted keys, no whitespace, minor units as base-10 string)
export interface ApprovalSubjectPayload {
  subjectType: "transfer" | "ledger_reversal";
  subjectId: string;
  subjectVersion: number;
  tenantId: string;
  sourceAccountId: string;
  destinationAccountId: string;
  currency: string;          // ISO 4217 uppercase ("USD" | "EUR" | "GBP" | "JPY" | "KWD")
  amountMinor: string;       // base-10 canonical string from Money.amountMinor.toString()
  minorUnitExponent: number; // 0 | 2 | 3
  purposeCode?: string | null;
}

export async function computePayloadHash(payload: ApprovalSubjectPayload): Promise<string> {
  const canonical = JSON.stringify({
    amountMinor: payload.amountMinor,
    currency: payload.currency,
    destinationAccountId: payload.destinationAccountId,
    minorUnitExponent: payload.minorUnitExponent,
    purposeCode: payload.purposeCode ?? null,
    sourceAccountId: payload.sourceAccountId,
    subjectId: payload.subjectId,
    subjectType: payload.subjectType,
    subjectVersion: payload.subjectVersion,
    tenantId: payload.tenantId,
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
```

- **Invariant:** If **any** field changes (amount, currency, destination, source, purpose, or version), `computePayloadHash()` diverges and the existing approval MUST be rejected with `409 APPROVAL_PAYLOAD_MISMATCH` and marked `invalidated`.

---

## 3. Drizzle SQLite/D1 DDL (`risk-and-approvals`)

```ts
// src/db/schema/approvals.ts (Fintech)
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991;

export const approvalRequestStatusValues = [
  "pending",
  "approved",
  "rejected",
  "invalidated",
  "expired",
  "cancelled",
] as const;

export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull(),
    subjectType: text("subject_type", {
      enum: ["transfer", "ledger_reversal"],
    }).notNull(),
    subjectId: text("subject_id").notNull(),
    subjectVersion: integer("subject_version").notNull(),
    payloadHash: text("payload_hash").notNull(), // 64-char SHA-256 hex
    currency: text("currency").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    makerUserId: text("maker_user_id").notNull(),
    checkerUserId: text("checker_user_id"),
    requiredRoleScope: text("required_role_scope").notNull().default("OWNER|ADMIN|FINANCE|COMPLIANCE"),
    reason: text("reason").notNull(),
    decisionNote: text("decision_note"),
    policyVersion: text("policy_version").notNull().default("flat-v1"),
    status: text("status", { enum: approvalRequestStatusValues })
      .notNull()
      .default("pending"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("approval_active_subject_uniq")
      .on(t.tenantId, t.subjectType, t.subjectId)
      .where(sql`${t.status} = 'pending'`),
    index("approval_queue_idx").on(t.tenantId, t.status, sql`${t.createdAt} DESC`),
    check("approval_amount_safe_int", sql`${t.amountMinor} > 0 AND ${t.amountMinor} <= ${MAX_SAFE}`),
    check("approval_exponent_check", sql`${t.minorUnitExponent} IN (0, 2, 3)`),
    check("approval_hash_len_check", sql`length(${t.payloadHash}) = 64`),
    check(
      "approval_sod_check",
      sql`${t.checkerUserId} IS NULL OR ${t.checkerUserId} <> ${t.makerUserId}`,
    ),
    check(
      "approval_currency_iso_check",
      sql`length(${t.currency}) = 3 AND ${t.currency} = upper(${t.currency})`,
    ),
  ],
);
```

- **Defense in depth:** Even if application code had a bug, the SQLite `CHECK` constraint `approval_sod_check` guarantees **`checker_user_id <> maker_user_id`** inside D1 itself!

---

## 4. `ApprovalPolicy` Extension Seam (F4 Plug-In Point)

```ts
export interface PolicyEvaluationContext {
  tenantId: string;
  actorUserId: string;
  subjectType: "transfer" | "ledger_reversal";
  currency: string;
  amountMinor: bigint;
  minorUnitExponent: number;
  dailySettledMinor: bigint;
  destinationAccountAgeSeconds?: number; // populated in F4
  recentVelocityCount?: number;          // populated in F4
}

export type PolicyDecision =
  | { outcome: "allow_auto"; policyVersion: string }
  | { outcome: "require_approval"; policyVersion: string; reason: string; ttlSeconds: number }
  | { outcome: "deny_limit_exceeded"; policyVersion: string; code: "PER_TX_LIMIT_EXCEEDED" | "DAILY_LIMIT_EXCEEDED" };

export interface ApprovalPolicy {
  readonly policyVersion: string;
  evaluate(ctx: PolicyEvaluationContext): Promise<PolicyDecision>;
}
```

- **F2 Default Implementation (`FlatLimitApprovalPolicy`, `policyVersion: "flat-v1"`):**
  1. If `subjectType === "ledger_reversal"` → always `require_approval` (`ttlSeconds: 86400`, reason `"MANUAL_REVERSAL_REQUIRES_DUAL_CONTROL"`).
  2. Look up `tenant_transfer_limits` row for `(tenantId, currency)` (`per_tx_limit_minor`, `daily_limit_minor`, `approval_threshold_minor`). Missing row → fail-closed (`deny_limit_exceeded`, `PER_TX_LIMIT_EXCEEDED`).
  3. If `amountMinor > perTxLimitMinor` → `deny_limit_exceeded` (`PER_TX_LIMIT_EXCEEDED`).
  4. If `dailySettledMinor + amountMinor > dailyLimitMinor` → `deny_limit_exceeded` (`DAILY_LIMIT_EXCEEDED`).
  5. If `amountMinor >= approvalThresholdMinor` → `require_approval` (`ttlSeconds: 86400`, reason `"ABOVE_APPROVAL_THRESHOLD"`).
  6. Otherwise → `allow_auto`.
- **F4 Upgrade Path:** Swap in `RiskFactorApprovalPolicy` behind DI without changing `transfers-payouts`, `double-entry-ledger`, or `approval_requests`.

---

## 5. Approval Transition & Route Contracts

### 5.1 Atomic `db.batch()` Rules
- **Create request (on `initiate` returning `require_approval`):** Inside one `db.batch()`, CAS-update transfer `status: "initiated" -> "pending_approval"` (`version + 1`), insert `approval_requests` (`status: "pending"`, computed `payloadHash`), insert `transfer_events` + `audit_logs`.
- **Approve (`POST /api/v1/workspaces/:tenantId/approvals/:id/decision`):**
  1. Auth + `requirePermission("transfer:approve")` + `requireRecentAuth(actor, { maxAgeSeconds: 300 })`.
  2. Recompute `payloadHash` from live transfer/reversal row; compare via `timingSafeEqualHex`. Mismatch → `db.batch()` sets approval `status = "invalidated"`, returns `409 APPROVAL_PAYLOAD_MISMATCH`.
  3. Check `expiresAt > now`; expired → `status = "expired"`, returns `409 APPROVAL_EXPIRED`.
  4. Check `actor.userId !== row.makerUserId`; equal → returns `403 SELF_APPROVAL_FORBIDDEN` + `auth.denied` audit row.
  5. In one `db.batch()`, CAS-update `approval_requests` (`WHERE id = ? AND tenant_id = ? AND status = 'pending' AND payload_hash = ? AND maker_user_id <> ?`), CAS-update transfer (`status: 'pending_approval' -> 'authorized'`, `version + 1`), insert hold journal + `transfer_events` + `audit_logs`.
- **On any edit/cancel of a `pending_approval` transfer:** Same `db.batch()` marks any `pending` approval row for that `subjectId` as `invalidated` (never silently kept alive).

### 5.2 Zod Request Schema

```ts
export const decideApprovalSchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    expectedPayloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
```

---

## 6. Binary Acceptance Tests

| Test ID | Assertion (Pass/Fail) |
|---|---|
| `SEC03-T1` | Same user initiating and approving a transfer fails at **both** app guard (`403 SELF_APPROVAL_FORBIDDEN`) AND raw SQL (`approval_sod_check` constraint abort). |
| `SEC03-T2` | Editing `amount_minor` or `destination_account_id` on a `pending_approval` transfer transitions the approval to `invalidated`; stale `expectedPayloadHash` returns `409 APPROVAL_PAYLOAD_MISMATCH`. |
| `SEC03-T3` | Missing `tenant_transfer_limits` row for currency fails closed (`PER_TX_LIMIT_EXCEEDED`); `amount > per_tx` or `daily + amount > daily` rejects atomically. |
| `SEC03-T4` | Manual `ledger_reversal` below `approval_threshold_minor` still requires dual-control approval (`maker !== checker`). |
| `SEC03-T5` | Two concurrent checkers approving the same `pending` request result in exactly **1** `200` (`authorized` + 1 hold journal) and **1** `409 CONFLICT` (zero double-hold). |
| `SEC03-T6` | Expired approval (`expiresAt < now`) returns `409 APPROVAL_EXPIRED` and leaves transfer un-authorized; `INTEGRATION` API key calling approve returns `403`. |
| `SEC03-T7` | `VIEWER` and `OPS` calling `/approvals/:id/decision` return `403` + `auth.denied`; cross-tenant request returns `404`. |
