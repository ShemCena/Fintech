# SPEC-F0-providers-and-approvals: Mock Provider Ports, Static Limits & Lean Maker-Checker

> Status: Phase 1 Spec (Draft for F2 build) · Date: 2026-12-25  
> Governs: `c:\Users\USER\Desktop\Fintech` (`kyc-kyb-onboarding`, `risk-and-approvals`, `transfers-payouts`)  
> Locked Decisions: `FD-002`, `FD-004`, `FD-006`  
> Cross-Specs: [SPEC-F0-topology-and-contracts.md](SPEC-F0-topology-and-contracts.md), `SPEC-F2-transfer-state-machine.md`, `SPEC-SEC-03-maker-checker-hook.md`

---

## 1. Scope & F2 vs F4 Boundary

F0–F3 run strictly in **Sandbox Mode** (`SANDBOX_MODE = true`, zero real customer funds, zero external KYC/bank vendor SDKs). Real providers, dynamic multi-factor risk scoring, velocity rule DSLs, and jurisdiction-specific AML integrations remain gated at **F4**.

---

## 2. `KybProvider` Port Interface & Deterministic Mock

### 2.1 TypeScript Port (`src/modules/kyc-kyb-onboarding/ports.ts`)

```ts
export type KybNormalizedStatus =
  | "submitted"
  | "under_review"
  | "approved"
  | "action_required"
  | "rejected";

export type KybReasonCode =
  | "none"
  | "doc_expired"
  | "doc_mismatch"
  | "ubo_incomplete"
  | "sanctions_hit_review"
  | "policy_ineligible"
  | "sandbox_override";

export interface SubmitKybInput {
  applicationId: string;
  tenantId: string;
  fintechAccountId: string;
  idempotencyKey: string;
  legalName: string;
  countryCode: string; // ISO 3166-1 alpha-2
  registrationRefEncryptedId: string; // Opaque pointer — never raw tax ID in logs/CRM
  beneficialOwnerCount: number;
}

export interface KybProviderResult {
  providerName: string;
  providerRef: string;
  status: KybNormalizedStatus;
  tier: "unverified" | "basic" | "verified" | "enhanced";
  reasonCode: KybReasonCode;
  checkedAtIso: string;
}

export interface KybProvider {
  readonly name: string;
  submitApplication(input: SubmitKybInput): Promise<KybProviderResult>;
  getStatus(providerRef: string): Promise<KybProviderResult>;
}
```

### 2.2 `MockKybProvider` Deterministic Fault-Injection Rules

Triggered deterministically by case-insensitive suffix/tag inside `legalName` (sandbox only; disabled when `SANDBOX_MODE !== true`):

| `legalName` Marker | Returned Status | Tier | `reasonCode` |
|---|---|---|---|
| *(default / no marker)* | `approved` | `verified` | `none` |
| `[REVIEW]` | `under_review` | `unverified` | `none` |
| `[DOC_EXPIRED]` | `action_required` | `basic` | `doc_expired` |
| `[UBO_MISSING]` | `action_required` | `unverified` | `ubo_incomplete` |
| `[SANCTIONS]` | `rejected` | `unverified` | `sanctions_hit_review` |
| `[REJECT]` | `rejected` | `unverified` | `policy_ineligible` |
| `[TIMEOUT]` | Throws `ProviderTimeoutError` (retryable) | — | — |

Idempotency rule: repeat calls with identical `idempotencyKey` return the exact same `providerRef` and initial result.

---

## 3. `PayoutProvider` Port Interface & Deterministic Mock

Aligned verbatim with `SPEC-F2-transfer-state-machine.md` (`draft -> initiated -> pending_approval -> authorized -> processing -> settled|failed|cancellation_pending->cancelled`).

### 3.1 TypeScript Port (`src/modules/transfers-payouts/ports.ts`)

```ts
export type PayoutProviderState =
  | "processing"
  | "settled"
  | "failed"
  | "cancellation_pending"
  | "cancelled";

export interface InitiatePayoutInput {
  transferId: string;
  tenantId: string;
  idempotencyKey: string; // Passed directly to rail; preserved on timeout retry!
  currency: string;       // ISO 4217 uppercase
  amountMinor: bigint;    // Positive domain Money minor units
  minorUnitExponent: 0 | 2 | 3;
  beneficiaryToken: string; // Opaque tokenized ref (never raw IBAN/routing)
  referenceNote: string;
}

export interface PayoutStatusResult {
  providerName: string;
  providerPayoutRef: string;
  state: PayoutProviderState;
  providerSettlementRef: string | null;
  failureCode: "insufficient_rail_liquidity" | "invalid_beneficiary" | "compliance_blocked" | "network_timeout" | null;
  updatedAtIso: string;
}

export interface CancelPayoutResult {
  accepted: boolean; // false when already settled/irrevocable
  state: PayoutProviderState;
  reason: string;
}

export interface SettlementRecordDTO {
  providerSettlementRef: string;
  providerPayoutRef: string;
  currency: string;
  amountMinor: string; // String minor units
  settledAtIso: string;
}

export interface PayoutProvider {
  readonly name: string;
  initiatePayout(input: InitiatePayoutInput): Promise<PayoutStatusResult>;
  getPayoutStatus(providerPayoutRef: string): Promise<PayoutStatusResult>;
  cancelPayout(providerPayoutRef: string, idempotencyKey: string): Promise<CancelPayoutResult>;
  // Minimal L3 reconciliation stub for F3; real BAI2/CAMT.053/provider feeds in F4
  listSettlements(sinceIso: string, untilIso: string): Promise<SettlementRecordDTO[]>;
}
```

### 3.2 `MockPayoutProvider` Deterministic Scenarios

Triggered by `beneficiaryToken` prefix (sandbox only):

| Token Prefix | `initiatePayout` | `getPayoutStatus` | `cancelPayout` |
|---|---|---|---|
| `tok_settle_sync_` | `settled` + `providerSettlementRef` | `settled` | `{ accepted: false, state: "settled" }` |
| `tok_settle_async_` *(default)* | `processing` | `settled` (after manual sandbox advance or 2nd poll) | `{ accepted: true, state: "cancelled" }` before advance; `false` after |
| `tok_fail_liq_` | `failed` (`insufficient_rail_liquidity`) | `failed` | `{ accepted: false, state: "failed" }` |
| `tok_fail_ben_` | `failed` (`invalid_beneficiary`) | `failed` | `{ accepted: false, state: "failed" }` |
| `tok_cancel_pend_` | `processing` | `cancellation_pending` → `cancelled` on advance | `{ accepted: true, state: "cancellation_pending" }` |
| `tok_timeout_` | Throws `ProviderTimeoutError` on 1st call; returns existing `processing` record on retry **with same `idempotencyKey`** | `processing` | `{ accepted: true, state: "cancelled" }` |

---

## 4. Drizzle SQLite/D1 DDL (Onboarding, Static Limits & Lean Maker-Checker)

All money columns enforce `FD-002` (`INTEGER`, safe-int bound `CHECK (amount_minor >= 0 AND amount_minor <= 9007199254740991)`).

```ts
// src/db/schema/onboarding.ts
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth";
import { fintechAccounts } from "./accounts";
import { tenants } from "./workspace";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const onboardingApplications = sqliteTable(
  "onboarding_applications",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    fintechAccountId: text("fintech_account_id").notNull().references(() => fintechAccounts.id, { onDelete: "restrict" }),
    crmTenantId: text("crm_tenant_id"),
    crmDealId: text("crm_deal_id"),
    crmCompanyId: text("crm_company_id"),
    legalName: text("legal_name").notNull(),
    countryCode: text("country_code").notNull().default("US"),
    vaultRefId: text("vault_ref_id"), // Pointer to encrypted tax/doc vault; NEVER plaintext tax ID
    status: text("status").notNull().default("draft"),
    tier: text("tier").notNull().default("unverified"),
    reasonCode: text("reason_code"),
    providerName: text("provider_name"),
    providerRef: text("provider_ref"),
    version: integer("version").notNull().default(1),
    submittedAt: integer("submitted_at", { mode: "timestamp_ms" }),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check("onb_status_check", sql.raw(`"status" IN ('draft','submitted','under_review','approved','action_required','rejected')`)),
    check("onb_tier_check", sql.raw(`"tier" IN ('unverified','basic','verified','enhanced')`)),
    check("onb_country_check", sql.raw(`length("country_code") = 2 AND "country_code" GLOB '[A-Z][A-Z]'`)),
    uniqueIndex("onb_crm_deal_uidx")
      .on(t.crmTenantId, t.crmDealId)
      .where(sql`${t.crmTenantId} IS NOT NULL AND ${t.crmDealId} IS NOT NULL`),
    index("onb_tenant_status_idx").on(t.tenantId, t.status, sql`${t.createdAt} DESC`),
  ],
);

export const verificationChecks = sqliteTable(
  "verification_checks",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    applicationId: text("application_id").notNull().references(() => onboardingApplications.id, { onDelete: "cascade" }),
    checkType: text("check_type").notNull(), // "kyb_entity" | "ubo_screen" | "doc_verify"
    providerName: text("provider_name").notNull(),
    providerRef: text("provider_ref").notNull(),
    outcome: text("outcome").notNull(),
    reasonCode: text("reason_code"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check("ver_check_type", sql.raw(`"check_type" IN ('kyb_entity','ubo_screen','doc_verify')`)),
    index("ver_checks_app_idx").on(t.tenantId, t.applicationId, sql`${t.createdAt} DESC`),
  ],
);

// src/db/schema/risk-approvals.ts
export const tenantTransferLimits = sqliteTable(
  "tenant_transfer_limits",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    currency: text("currency").notNull(), // ISO 4217 uppercase
    perTxLimitMinor: integer("per_tx_limit_minor").notNull(),
    dailyLimitMinor: integer("daily_limit_minor").notNull(),
    approvalThresholdMinor: integer("approval_threshold_minor").notNull(),
    updatedByUserId: text("updated_by_user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check("limits_currency_check", sql.raw(`length("currency") = 3 AND "currency" GLOB '[A-Z][A-Z][A-Z]'`)),
    check("limits_per_tx_safe", sql.raw(`typeof("per_tx_limit_minor") = 'integer' AND "per_tx_limit_minor" >= 0 AND "per_tx_limit_minor" <= 9007199254740991`)),
    check("limits_daily_safe", sql.raw(`typeof("daily_limit_minor") = 'integer' AND "daily_limit_minor" >= "per_tx_limit_minor" AND "daily_limit_minor" <= 9007199254740991`)),
    check("limits_approval_safe", sql.raw(`typeof("approval_threshold_minor") = 'integer' AND "approval_threshold_minor" >= 0 AND "approval_threshold_minor" <= "per_tx_limit_minor"`)),
    uniqueIndex("limits_tenant_currency_uidx").on(t.tenantId, t.currency),
  ],
);

export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    subjectType: text("subject_type").notNull(), // "transfer" | "manual_reversal"
    subjectId: text("subject_id").notNull(),
    subjectVersion: integer("subject_version").notNull(),
    payloadHash: text("payload_hash").notNull(), // Canonical SHA-256 hex (64)
    currency: text("currency").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    status: text("status").notNull().default("pending"),
    makerUserId: text("maker_user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
    checkerUserId: text("checker_user_id").references(() => user.id, { onDelete: "restrict" }),
    decisionReason: text("decision_reason"),
    policyRuleId: text("policy_rule_id").notNull().default("static_threshold_v1"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check("appr_subject_type_check", sql.raw(`"subject_type" IN ('transfer','manual_reversal')`)),
    check("appr_status_check", sql.raw(`"status" IN ('pending','approved','rejected','invalidated','expired')`)),
    check("appr_payload_hash_check", sql.raw(`length("payload_hash") = 64`)),
    check("appr_amount_safe_check", sql.raw(`typeof("amount_minor") = 'integer' AND "amount_minor" > 0 AND "amount_minor" <= 9007199254740991`)),
    // Hard DB-level Maker != Checker invariant!
    check("appr_maker_checker_check", sql.raw(`"checker_user_id" IS NULL OR "checker_user_id" <> "maker_user_id"`)),
    index("appr_tenant_status_created_idx").on(t.tenantId, t.status, sql`${t.createdAt} DESC`),
    uniqueIndex("appr_active_subject_uidx")
      .on(t.tenantId, t.subjectType, t.subjectId)
      .where(sql`${t.status} = 'pending'`),
  ],
);
```

**Canonical `payloadHash` Computation:**
SHA-256 hex over canonical sorted JSON of `{ tenantId, subjectType, subjectId, currency, amountMinor: amountMinor.toString(), beneficiaryToken, sourceAccountId, destinationAccountId, referenceNote }`. Any edit to the transfer bumps `subject.version` and **atomically marks any `pending`/`approved` `approval_requests` row `invalidated`** in the same `db.batch()`, forcing re-approval.

**Default Sandbox Limits Seed (`tenant_transfer_limits`):**
- `USD` / `EUR` / `GBP`: `approvalThresholdMinor = 1_000_000` (`$10,000.00`), `perTxLimitMinor = 10_000_000` (`$100,000.00`), `dailyLimitMinor = 25_000_000` (`$250,000.00`).
- `JPY`: `approvalThresholdMinor = 1_500_000` (`¥1,500,000`), `perTxLimitMinor = 15_000_000`, `dailyLimitMinor = 37_500_000`.
- `KWD`: `approvalThresholdMinor = 3_000_000` (`KD 3,000.000`), `perTxLimitMinor = 30_000_000`, `dailyLimitMinor = 75_000_000`.

---

## 5. `ApprovalPolicy` Hook & API Route Contracts

```ts
// F2 implements StaticThresholdApprovalPolicy; F4 plugs in dynamic multi-factor rules without modifying transfer state machine.
export interface ApprovalPolicy {
  evaluate(ctx: {
    tenantId: string;
    subjectType: "transfer" | "manual_reversal";
    currency: string;
    amountMinor: bigint;
    dailyCommittedMinor: bigint;
    makerUserId: string;
  }): Promise<
    | { decision: "deny"; code: "LIMIT_EXCEEDED"; reason: string }
    | { decision: "require_approval"; ruleId: string }
    | { decision: "allow" }
  >;
}
```

| Method & Route | Allowed Roles | Key Rules |
|---|---|---|
| `POST /api/workspaces/[tenantId]/onboarding` | `OWNER\|ADMIN\|OPS\|COMPLIANCE` | Requires `Idempotency-Key`; submits to `KybProvider`; emits `fintech.kyc.status_changed` to `outbox_events` inside `db.batch()` |
| `POST /api/workspaces/[tenantId]/onboarding/[appId]/transition` | `COMPLIANCE\|OWNER\|ADMIN` | Manual review action (`action_required -> submitted`, sandbox simulate approve/reject) |
| `GET \| PUT /api/workspaces/[tenantId]/limits` | `GET`: `OWNER\|ADMIN\|FINANCE\|OPS`; `PUT`: `OWNER\|ADMIN` | `PUT` requires `requireRecentAuth(300)` (`SPEC-SEC-01`) + audit log |
| `GET /api/workspaces/[tenantId]/approvals` | `OWNER\|ADMIN\|FINANCE\|COMPLIANCE` | Cursor-paginated queue |
| `POST /api/workspaces/[tenantId]/approvals/[approvalId]/decision` | `OWNER\|ADMIN\|FINANCE` | Requires `{ decision: "approved"\|"rejected", expectedPayloadHash, reason? }`, `checkerUserId !== makerUserId`, `requireRecentAuth(300)` (enforced mandatory at F4), CAS check on `payloadHash` + `status='pending'` |
| `POST /api/workspaces/[tenantId]/sandbox/mock-advance` | `OWNER\|ADMIN\|OPS` | Hard `404` when `SANDBOX_MODE !== true`; advances `MockPayoutProvider` async transfers or emits synthetic mock KYB webhook |

---

## 6. Binary Acceptance Criteria

| ID | Check | Pass Criterion |
|---|---|---|
| `T-PRV-01` | KYB Idempotent Deal Draft | Duplicate `crm.deal.closed_won` yields `1` `onboarding_applications` row (`onb_crm_deal_uidx`) and `0` errors. |
| `T-PRV-02` | Mock KYB Deterministic Matrix | All 7 markers (`default`, `[REVIEW]`, `[DOC_EXPIRED]`, `[UBO_MISSING]`, `[SANCTIONS]`, `[REJECT]`, `[TIMEOUT]`) produce exact expected status/tier/reasonCode. |
| `T-PRV-03` | Static Limit Enforcement | Transfer `> per_tx_limit_minor` or `dailyCommitted + amount > daily_limit_minor` returns `422 LIMIT_EXCEEDED` with `0` holds created. |
| `T-PRV-04` | Self-Approval Block (App + DB) | Maker attempting to approve own request fails `403 FORBIDDEN`; direct SQL `UPDATE` setting `checker_user_id = maker_user_id` aborts via `appr_maker_checker_check`. |
| `T-PRV-05` | Edit Invalidates Approval | Editing transfer `amountMinor` or `beneficiaryToken` after approval request creation bumps `version`, sets prior approval `invalidated`, and rejects stale `expectedPayloadHash` (`409 STALE_VERSION`). |
| `T-PRV-06` | Mock Payout Timeout Safety | `tok_timeout_` throws on attempt 1; retry with **same** `idempotencyKey` returns existing `processing` record (`1` payout created). |
| `T-PRV-07` | Post-Settlement Cancel Denied | `cancelPayout` on `tok_settle_sync_` returns `{ accepted: false, state: "settled" }`; hold is not erroneously released. |
| `T-PRV-08` | Limit Table Bounds | Direct SQL inserting `approval_threshold_minor > per_tx_limit_minor` or `> 9007199254740991` aborts via `CHECK`. |
| `T-PRV-09` | Sandbox Gate Fail-Closed | With `SANDBOX_MODE = false`, `/sandbox/mock-advance` returns `404` and mock providers throw startup config error. |
