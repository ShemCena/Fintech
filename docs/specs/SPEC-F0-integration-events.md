# SPEC-F0-integration-events: Outbox/Inbox, `IntegrationEvent<T>` & Delivery Contracts

> Status: Phase 1 Spec (Draft for F0/F3 build) · Date: 2026-12-25  
> Governs: `c:\Users\USER\Desktop\Fintech` (`webhooks-events`, `crm-sync-bridge`) & shared contract consumed by `AutoApply`  
> Locked Decisions: `FD-001`, `FD-002`, `FD-005`  
> Cross-Specs: [SPEC-F0-topology-and-contracts.md](SPEC-F0-topology-and-contracts.md), [SPEC-CRM-M4-seam.md](SPEC-CRM-M4-seam.md), `SPEC-SEC-02-crypto-egress-redaction.md`

---

## 1. Canonical `IntegrationEvent<T>` Envelope (`contracts/v1/envelope.ts`)

Every event crossing between **AutoApply Fintech** and **AutoApply CRM** uses this strict Zod envelope (`z.strictObject`). Unexpected keys are rejected (`400 VALIDATION_ERROR`) — never silently persisted.

```ts
import { z } from "zod";

export const uuidSchema = z.string().uuid();
export const isoDateTimeSchema = z.string().datetime({ offset: true });
export const minorUnitsStringSchema = z.string().regex(/^(0|[1-9][0-9]{0,15})$/); // <= safe bigint string, non-negative
export const signedMinorUnitsStringSchema = z.string().regex(/^-?(0|[1-9][0-9]{0,15})$/);
export const currencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);

export const eventSourceSchema = z.enum(["fintech", "crm"]);

export const aggregateTypeSchema = z.enum([
  "fintech_account",
  "kyc_application",
  "account_volume",
  "account_milestone",
  "crm_deal",
  "crm_company",
]);

export function createIntegrationEventSchema<T extends z.ZodTypeAny>(
  eventType: string,
  dataSchema: T,
) {
  return z.strictObject({
    event_id: z.string().regex(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/), // ULID-prefixed
    event_type: z.literal(eventType),
    schema_version: z.literal("1"),
    occurred_at: isoDateTimeSchema,
    source: eventSourceSchema,
    tenant_id: uuidSchema,             // Emitter tenant UUID
    crm_tenant_id: uuidSchema,         // Always bound to CRM workspace UUID
    aggregate_type: aggregateTypeSchema,
    aggregate_id: z.string().min(1).max(128),
    aggregate_version: z.number().int().positive(), // Monotonic per (source, aggregate_type, aggregate_id)
    correlation_id: uuidSchema,
    data: dataSchema,
  });
}
```

**Money Field Rule:** Every amount is serialized as a string of integer minor units paired with uppercase ISO 4217 `currency` and `minor_unit_exponent` (`0|2|3`). Amounts never travel as JSON numbers.

---

## 2. Exact Event Catalog (`v1`)

### 2.1 Fintech → CRM (`source: "fintech"`, Zero PAN/CVV/SSN/Bank Acct/Docs)

| `event_type` | `aggregate_type` | Trigger |
|---|---|---|
| `fintech.account.created` | `fintech_account` | Draft or active Fintech account created (e.g., from `crm.deal.closed_won`) |
| `fintech.account.status_changed` | `fintech_account` | Status transitions among `draft\|pending\|active\|frozen\|closed` |
| `fintech.kyc.status_changed` | `kyc_application` | KYB/KYC state changes (`draft\|submitted\|under_review\|approved\|action_required\|rejected`) |
| `fintech.volume.rolled_up` | `account_volume` | Daily/period settled volume recomputation |
| `fintech.milestone.reached` | `account_milestone` | First deposit, first payout, or volume threshold reached |

**Payload Zod Schemas (`contracts/v1/events-fintech.ts`):**

```ts
export const fintechAccountStatusSchema = z.enum([
  "draft",
  "pending",
  "active",
  "frozen",
  "closed",
]);

export const kycStatusSchema = z.enum([
  "draft",
  "submitted",
  "under_review",
  "approved",
  "action_required",
  "rejected",
]);

export const kycTierSchema = z.enum(["unverified", "basic", "verified", "enhanced"]);

export const fintechAccountCreatedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema.nullable(),
  crm_deal_id: uuidSchema.nullable(),
  external_source: z.literal("fintech"),
  status: fintechAccountStatusSchema,
  primary_currency: currencyCodeSchema,
  minor_unit_exponent: z.number().int().min(0).max(3),
  masked_payout_hint: z.string().regex(/^[A-Z]{2,10} ••[0-9]{4}$/).nullable().optional(),
  opened_at: isoDateTimeSchema.nullable(),
});

export const fintechAccountStatusChangedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  previous_status: fintechAccountStatusSchema,
  status: fintechAccountStatusSchema,
  reason_code: z.enum([
    "kyc_approved",
    "manual_hold",
    "compliance_review",
    "user_requested_close",
    "reinstated",
    "sandbox_simulation",
  ]),
  changed_at: isoDateTimeSchema,
});

export const fintechKycStatusChangedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  application_id: uuidSchema,
  kyc_status: kycStatusSchema,
  kyc_tier: kycTierSchema,
  reason_code: z.enum([
    "none",
    "doc_expired",
    "doc_mismatch",
    "ubo_incomplete",
    "sanctions_hit_review",
    "policy_ineligible",
    "sandbox_override",
  ]).nullable(),
  updated_at: isoDateTimeSchema,
});

export const fintechVolumeRolledUpDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  period_key: z.string().regex(/^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$/), // YYYY-MM or YYYY-MM-DD
  period_start: isoDateTimeSchema,
  period_end: isoDateTimeSchema,
  currency: currencyCodeSchema,
  minor_unit_exponent: z.number().int().min(0).max(3),
  settled_volume_minor: minorUnitsStringSchema,
  settled_payout_volume_minor: minorUnitsStringSchema,
  tx_count: z.number().int().nonnegative(),
  computed_at: isoDateTimeSchema,
});

export const fintechMilestoneReachedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  milestone_code: z.enum([
    "first_deposit",
    "first_payout",
    "volume_10k_usd_eq",
    "volume_100k_usd_eq",
    "volume_1m_usd_eq",
  ]),
  currency: currencyCodeSchema,
  minor_unit_exponent: z.number().int().min(0).max(3),
  amount_minor: minorUnitsStringSchema,
  reached_at: isoDateTimeSchema,
});
```

**Sample `fintech.kyc.status_changed` JSON:**
```json
{
  "event_id": "evt_01JFX9Q8A2K3M4N5P6Q7R8S9T0",
  "event_type": "fintech.kyc.status_changed",
  "schema_version": "1",
  "occurred_at": "2026-12-25T19:40:00.000Z",
  "source": "fintech",
  "tenant_id": "22222222-2222-4222-8222-222222222222",
  "crm_tenant_id": "11111111-1111-4111-8111-111111111111",
  "aggregate_type": "kyc_application",
  "aggregate_id": "33333333-3333-4333-8333-333333333333",
  "aggregate_version": 3,
  "correlation_id": "44444444-4444-4444-8444-444444444444",
  "data": {
    "fintech_account_id": "55555555-5555-4555-8555-555555555555",
    "crm_company_id": "66666666-6666-4666-8666-666666666666",
    "application_id": "33333333-3333-4333-8333-333333333333",
    "kyc_status": "approved",
    "kyc_tier": "verified",
    "reason_code": "none",
    "updated_at": "2026-12-25T19:40:00.000Z"
  }
}
```

### 2.2 CRM → Fintech (`source: "crm"`)

```ts
export const crmDealClosedWonDataSchema = z.strictObject({
  crm_deal_id: uuidSchema,
  crm_company_id: uuidSchema,
  company_name: z.string().min(1).max(200),
  company_domain: z.string().max(253).nullable(),
  primary_contact_id: uuidSchema.nullable(), // Opaque ref only — no raw PII needed in event
  contract_value_minor: minorUnitsStringSchema,
  currency: currencyCodeSchema,
  minor_unit_exponent: z.number().int().min(0).max(3),
  crm_owner_user_id: uuidSchema.nullable(),
  closed_at: isoDateTimeSchema,
});

export const crmCompanyUpdatedDataSchema = z.strictObject({
  crm_company_id: uuidSchema,
  name: z.string().min(1).max(200),
  domain: z.string().max(253).nullable(),
  website_url: z.string().url().max(500).nullable(),
  industry: z.string().max(120).nullable(),
  updated_at: isoDateTimeSchema,
});
```

**Sample `crm.deal.closed_won` handling rule:** Fintech creates an idempotent draft `fintech_account` + `onboarding_application` keyed by `(crm_tenant_id, crm_deal_id)` (never duplicates on replay). If `company_domain` matches an existing active account in the same `crm_tenant_id`, link only if `crm_company_id` matches; otherwise emit `CONFLICT` quarantine event for operator review.

---

## 3. Signed HTTP Transport & Verification Order

**Required Request Headers (both directions):**

| Header | Value |
|---|---|
| `Content-Type` | `application/json; charset=utf-8` |
| `X-Webhook-Id` | Exact copy of `event.event_id` (used for replay dedupe) |
| `X-Signature-Timestamp` | Unix epoch seconds as integer string |
| `X-Signature-256` | `sha256=<lowercase hex HMAC-SHA256(secret, "${timestamp}.${rawBody}")>` |
| `Idempotency-Key` | Exact copy of `event.event_id` (preserved verbatim on retries!) |
| `X-Correlation-Id` | Exact copy of `event.correlation_id` |

**Inbound Verification Order (Fail-Fast, Zero JSON Parse Before Auth):**
1. Enforce `Content-Length <= 262144` (`256 KiB`) and read raw text bytes (`rawBody`); reject oversize (`413`).
2. Require `X-Webhook-Id`, `X-Signature-Timestamp`, `X-Signature-256`; validate timestamp within `±300s` (`401 TIMESTAMP_EXPIRED`).
3. Lookup active `webhook_endpoints` row (or Service Binding partner config) by endpoint ID / source binding. Decrypt current `signing_secret_ciphertext` (and `previous_signing_secret_ciphertext` if `previous_secret_expires_at > now`) via Web Crypto AES-256-GCM (`SPEC-SEC-02-crypto-egress-redaction.md`).
4. Compute expected HMAC-SHA256 over `${timestamp}.${rawBody}` and compare with constant-time `timingSafeEqualHex` against current (or unexpired previous) secret. Mismatch → `401 SIGNATURE_INVALID` + redacted `auth.denied` audit.
5. Parse JSON and validate against `IntegrationEvent<T>` Zod `.strict()` schema (`400 VALIDATION_ERROR` on unknown fields, bad types, or float amounts).
6. **Tenant Binding Guard:** Verify `event.crm_tenant_id === endpoint.tenant_id` (CRM side) or bound partner mapping (Fintech side). Mismatch → `404 NOT_FOUND`.
7. Execute atomic `db.batch()`:
   - Insert into `inbox_events` (`UNIQUE(tenant_id, source, event_id)`). If duplicate exists, return `200 { status: "duplicate", event_id }` with **zero side effects**.
   - Check `sync_aggregate_cursors` (`last_applied_version` for `(tenant_id, source, aggregate_type, aggregate_id)`):
     - If `event.aggregate_version <= last_applied_version`: mark inbox row `ignored_stale`, return `200 { status: "ignored_stale" }`.
     - If `event.aggregate_version > last_applied_version + 1`: **still apply** snapshot/event (for self-healing progress) AND record a `version_gap_detected` warning log + `reconciliation_exceptions` row (severity `warning`) for operator visibility.
     - Otherwise (`=== last + 1`): apply mutation, upsert `last_applied_version`, mark inbox row `applied`, insert `audit_logs` row.

**Outbound Egress Rules (per `FD-005`):**
- Production CRM ↔ Fintech uses **Cloudflare Service Binding** (zero public internet hop).
- External/fallback HTTPS targets require explicit exact-origin allowlist (`https://` only, no embedded credentials, `redirect: "error"`, 5s timeout). Node test runtime pins resolved IP via `src/lib/ssrf.ts`.

---

## 4. Drizzle SQLite/D1 Schemas (`outbox_events`, `inbox_events`, `sync_aggregate_cursors`, `webhook_endpoints`, `webhook_deliveries`)

All tables follow `FD-002` (`integer(..., { mode: "timestamp_ms" })`, `json_valid(...)` checks, `db.batch()`-only mutations).

```ts
// src/db/schema/webhooks.ts
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { tenants } from "./workspace";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const outboxStatusValues = [
  "pending",
  "dispatching",
  "delivered",
  "retry_scheduled",
  "dlq",
] as const;

export const inboxStatusValues = [
  "applied",
  "ignored_stale",
  "ignored_duplicate",
  "failed_quarantined",
] as const;

export const syncStateValues = [
  "connected",
  "syncing",
  "synced",
  "delayed",
  "failed",
  "disconnected",
] as const;

export const outboxEvents = sqliteTable(
  "outbox_events",
  {
    id: text("id").primaryKey(), // Matches event_id (evt_<ULID>)
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    destination: text("destination").notNull(), // "crm" | "fintech" | endpointId
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    aggregateVersion: integer("aggregate_version").notNull(),
    payloadJson: text("payload_json").notNull(), // Validated IntegrationEvent JSON
    correlationId: text("correlation_id").notNull(),
    status: text("status", { enum: outboxStatusValues }).notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(6),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    lastHttpStatus: integer("last_http_status"),
    lastErrorCode: text("last_error_code"), // Sanitized code only; never raw body/secret
    lockedAt: integer("locked_at", { mode: "timestamp_ms" }),
    deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check("outbox_status_check", sql.raw(`"status" IN ('pending','dispatching','delivered','retry_scheduled','dlq')`)),
    check("outbox_agg_version_check", sql.raw(`"aggregate_version" >= 1`)),
    check("outbox_payload_json_check", sql.raw(`json_valid("payload_json") AND json_type("payload_json") = 'object'`)),
    uniqueIndex("outbox_tenant_agg_version_uidx").on(t.tenantId, t.aggregateType, t.aggregateId, t.aggregateVersion),
    index("outbox_dispatch_poll_idx").on(t.status, t.nextAttemptAt, t.createdAt),
    index("outbox_tenant_status_idx").on(t.tenantId, t.status, sql`${t.createdAt} DESC`),
  ],
);

export const inboxEvents = sqliteTable(
  "inbox_events",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    source: text("source").notNull(), // "crm" | "fintech"
    eventId: text("event_id").notNull(), // evt_<ULID>
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    aggregateVersion: integer("aggregate_version").notNull(),
    payloadHash: text("payload_hash").notNull(), // SHA-256 hex (64 chars)
    correlationId: text("correlation_id").notNull(),
    status: text("status", { enum: inboxStatusValues }).notNull(),
    errorCode: text("error_code"),
    gapDetected: integer("gap_detected", { mode: "boolean" }).notNull().default(false),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check("inbox_status_check", sql.raw(`"status" IN ('applied','ignored_stale','ignored_duplicate','failed_quarantined')`)),
    check("inbox_payload_hash_check", sql.raw(`length("payload_hash") = 64`)),
    uniqueIndex("inbox_tenant_source_event_uidx").on(t.tenantId, t.source, t.eventId),
    index("inbox_tenant_received_idx").on(t.tenantId, sql`${t.receivedAt} DESC`, sql`${t.id} DESC`),
  ],
);

export const syncAggregateCursors = sqliteTable(
  "sync_aggregate_cursors",
  {
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    lastAppliedVersion: integer("last_applied_version").notNull(),
    lastEventId: text("last_event_id").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("sync_cursors_pk_uidx").on(t.tenantId, t.source, t.aggregateType, t.aggregateId),
    check("sync_cursors_version_check", sql.raw(`"last_applied_version" >= 1`)),
  ],
);

export const webhookDeliveries = sqliteTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    outboxEventId: text("outbox_event_id").notNull().references(() => outboxEvents.id, { onDelete: "cascade" }),
    endpointId: text("endpoint_id").notNull(),
    eventId: text("event_id").notNull(), // Preserved verbatim across retries!
    attemptNumber: integer("attempt_number").notNull(),
    httpStatus: integer("http_status"),
    durationMs: integer("duration_ms"),
    errorCode: text("error_code"), // Sanitized only
    attemptedAt: integer("attempted_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("webhook_deliveries_outbox_attempt_uidx").on(t.outboxEventId, t.attemptNumber),
    index("webhook_deliveries_tenant_event_idx").on(t.tenantId, t.eventId, sql`${t.attemptedAt} DESC`),
  ],
);
```

**Monotonic `aggregate_version` Allocation (Emitter):**
Maintain a small counter table `aggregate_versions(tenant_id, aggregate_type, aggregate_id, current_version)` updated inside the **same `db.batch()`** as the domain mutation and `outbox_events` insert. `UNIQUE(tenant_id, aggregate_type, aggregate_id, aggregate_version)` guarantees no duplicate versions under contention (loser retries with refreshed version).

---

## 5. Backoff Schedule, State Transitions & Idempotency-Preserving Retry

```text
Outbox: pending -> dispatching -> delivered (HTTP 2xx)
                              \-> retry_scheduled (HTTP 429/5xx/timeout/network) -> dispatching
                              \-> dlq (attempt >= max_attempts OR non-retryable 400/401/403/404/413)
Manual Operator Retry (OWNER|ADMIN|FINANCE): dlq -> pending (attempt_count preserved; SAME event_id & Idempotency-Key!)
```

- **Exponential Backoff (jitter ±20%):** Attempt 1: `30s` · Attempt 2: `2m` · Attempt 3: `10m` · Attempt 4: `30m` · Attempt 5: `2h` · Attempt 6: `dlq`.
- **Stale Lock Recovery:** Cron worker (every `1 min` in F3; Cloudflare Queues upgrade in F4) reclaims `dispatching` rows with `locked_at < now - 120s` back to `retry_scheduled`.
- **Non-Retryable `4xx`:** `400`, `401`, `403`, `404`, `413` move straight to `dlq` so bad signatures or schema drift surface immediately as `sync_state = "failed"` (triggering CRM `Attention` for `OWNER|ADMIN|FINANCE`).
- **Sync Lag Thresholds (honest 6-state UX):** `connected` (configured, 0 events yet) · `syncing` (`pending`/`dispatching` active) · `synced` (0 failed, oldest pending `< 5 min`) · `delayed` (`retry_scheduled` or oldest pending `>= 5 min`) · `failed` (`>= 1` row in `dlq`) · `disconnected` (no active endpoint/binding).

---

## 6. Binary Acceptance Criteria

| ID | Check | Pass Criterion |
|---|---|---|
| `T-EVT-01` | Strict Schema Rejection | Unknown key (e.g. `pan`, `ssn`, `account_number`) or JSON number for `settled_volume_minor` returns `400 VALIDATION_ERROR`; `0` rows written to `inbox_events`. |
| `T-EVT-02` | Raw-Body HMAC Order | Tampered single byte in whitespace/body fails HMAC (`401 SIGNATURE_INVALID`) before JSON parse. |
| `T-EVT-03` | Timestamp Skew Guard | `X-Signature-Timestamp` at `now - 301s` or `now + 301s` returns `401 TIMESTAMP_EXPIRED`. |
| `T-EVT-04` | Dual-Secret Rotation | Signed payload with unexpired `previous_signing_secret_ciphertext` returns `200`; expired previous secret returns `401`. |
| `T-EVT-05` | Replay Dedupe | Posting identical valid `event_id` twice returns `200` both times; `inbox_events` has exactly `1` row and side-effect table is unchanged on call #2. |
| `T-EVT-06` | Tenant Binding Isolation | Valid HMAC for tenant A containing `crm_tenant_id` of tenant B returns `404 NOT_FOUND`; `0` rows mutated in tenant B. |
| `T-EVT-07` | Out-of-Order `aggregate_version` | Applying version `3` then version `2` ignores version `2` (`status: "ignored_stale"`), leaving aggregate state at version `3`. |
| `T-EVT-08` | Version Gap Alarm | Applying version `1` then version `3` applies version `3`, sets `inbox_events.gap_detected = 1`, and writes a warning `reconciliation_exceptions` row. |
| `T-EVT-09` | Idempotency-Preserving Retry | Retrying a `dlq` row sends the **exact same** `event_id`, `X-Webhook-Id`, and `Idempotency-Key`, creating `attempt_number = prev + 1` in `webhook_deliveries`. |
| `T-EVT-10` | DLQ Non-Retryable 4xx | Simulated `401 SIGNATURE_INVALID` moves `outbox_events.status` straight to `dlq` on attempt 1 and sets `sync_state = "failed"`. |
