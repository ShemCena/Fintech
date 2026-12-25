# SPEC-CRM-M4-seam: AutoApply CRM Additive Migration, Routes & Sync Seam

> Status: Phase 1 Spec (Draft for F3 / CRM M4 build) · Date: 2026-12-25  
> Governs: `c:\Users\USER\Desktop\AutoApply` (baseline commit `5fc49df`, branch `test`)  
> Locked Decisions: `FD-001`, `FD-005`, `FD-006`, AutoApply `D-006`–`D-008`  
> Cross-Specs: [SPEC-F0-integration-events.md](SPEC-F0-integration-events.md), `SPEC-SEC-01-auth-rbac-mfa.md`, `SPEC-SEC-02-crypto-egress-redaction.md`, `SPEC-UX-01-tokens-motion-sync-ui.md`

---

## 1. Ground-Truth Delta Inventory (`AutoApply@5fc49df`)

**Already present in CRM (keep unchanged):**
- `companies`, `contacts`, `deals` (`src/db/schema/{crm,pipeline}.ts`): nullable `external_source`, `external_id`, partial unique indexes `*_tenant_external_uidx`, `currency` (`GLOB '[A-Z][A-Z][A-Z]'`), integer minor-unit `*_cents` with `<= 9007199254740991` checks.
- `idempotency_keys` (`src/db/schema/idempotency.ts`): `(tenant_id, operation, idempotency_key)` + 64-char `request_hash`.
- `api_keys`, `webhook_endpoints` (`src/db/schema/integrations.ts`): `key_prefix`, unique `key_hash`, `scopes_json`, `signing_secret_hash`, `secret_prefix`.
- `audit_logs` (`src/db/schema/audit.ts`): append-only with immutability triggers.

**Gaps to close in CRM M4 (`0004_fintech_seam.sql` + routes):**
1. `webhook_endpoints` stores `signing_secret_hash` only — **cannot compute outbound HMAC-SHA256**. Add AES-256-GCM encrypted `signing_secret_ciphertext` + key version + dual-secret overlap columns.
2. Add `webhook_deliveries`, `outbox_events`, `inbox_events`, `sync_aggregate_cursors`, and read-only `external_account_summaries` tables.
3. Add `FINANCE` role (`enums.ts` + `permissions.ts`, **`csv:export: DENY`**) and integration audit actions.
4. Add `/api/workspaces/[tenantId]/integrations/*`, `/api/workspaces/[tenantId]/financial-sync/*`, and `/api/webhooks/fintech` route handlers.
5. Wire `crm.deal.closed_won` + `crm.company.updated` emission into `outbox_events` inside existing `db.batch()` mutations.
6. Surface `Failed` sync state into CRM `Attention` bell/feed strictly for `OWNER|ADMIN|FINANCE`.
7. **Hardening note (`FD-002`):** Replace any `db.transaction()` usage touched by CRM M4 routes with `db.batch()` so local `node:sqlite` and production Cloudflare D1 behave identically.

---

## 2. Additive Migration `0004_fintech_seam.sql` (Drizzle `sqlite-core`)

### 2.1 `webhook_endpoints` Extensions (`src/db/schema/integrations.ts`)

Add columns (nullable for backward compatibility with existing rows):
- `signing_secret_ciphertext TEXT` — base64url `iv.ciphertext.tag` encrypted with Web Crypto AES-256-GCM (`WEBHOOK_SIGNING_KEK`). **Never returned by any `GET` route.**
- `signing_secret_key_version INTEGER NOT NULL DEFAULT 1`
- `previous_signing_secret_ciphertext TEXT` — populated during secret rotation for overlap verification
- `previous_secret_expires_at INTEGER` (`timestamp_ms`, max `now + 24h`)
- `allowed_origin_tag TEXT` — `"fintech_binding"` (prod Service Binding) or exact HTTPS origin string
- `sync_state TEXT NOT NULL DEFAULT 'disconnected'` (`CHECK` in `'connected','syncing','synced','delayed','failed','disconnected'`)
- `consecutive_failures INTEGER NOT NULL DEFAULT 0`

Keep `signing_secret_hash` and `secret_prefix` intact for display/audit.

### 2.2 New CRM Tables (`outbox_events`, `inbox_events`, `sync_aggregate_cursors`, `webhook_deliveries`)
Use the **exact same Drizzle definitions** specified in [SPEC-F0-integration-events.md §4](SPEC-F0-integration-events.md#4-drizzle-sqlited1-schemas-outbox_events-inbox_events-sync_aggregate_cursors-webhook_endpoints-webhook_deliveries).

### 2.3 New Read-Only Projection: `external_account_summaries`

```ts
// src/db/schema/financial-sync.ts
import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { companies } from "./crm";
import { tenants } from "./workspace";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const externalAccountSummaries = sqliteTable(
  "external_account_summaries",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    companyId: text("company_id").notNull(),
    externalSource: text("external_source").notNull().default("fintech"),
    externalAccountId: text("external_account_id").notNull(),
    accountStatus: text("account_status").notNull().default("draft"),
    kycStatus: text("kyc_status").notNull().default("draft"),
    kycTier: text("kyc_tier").notNull().default("unverified"),
    kycReasonCode: text("kyc_reason_code"),
    primaryCurrency: text("primary_currency").notNull().default("USD"),
    minorUnitExponent: integer("minor_unit_exponent").notNull().default(2),
    // Period aggregate (NO raw tx list, NO PAN/CVV/bank acct/tax ID)
    latestPeriodKey: text("latest_period_key"),
    periodSettledVolumeMinor: integer("period_settled_volume_minor").notNull().default(0),
    periodPayoutVolumeMinor: integer("period_payout_volume_minor").notNull().default(0),
    periodTxCount: integer("period_tx_count").notNull().default(0),
    maskedPayoutHint: text("masked_payout_hint"), // e.g. "ACH ••4821"
    milestonesJson: text("milestones_json", { mode: "json" }).$type<string[]>().notNull().default([]),
    lastSyncedEventId: text("last_synced_event_id").notNull(),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    foreignKey({
      name: "ext_acct_sum_tenant_company_fk",
      columns: [t.tenantId, t.companyId],
      foreignColumns: [companies.tenantId, companies.id],
    }).onDelete("cascade"),
    check("ext_acct_sum_status_check", sql.raw(`"account_status" IN ('draft','pending','active','frozen','closed')`)),
    check("ext_acct_sum_kyc_status_check", sql.raw(`"kyc_status" IN ('draft','submitted','under_review','approved','action_required','rejected')`)),
    check("ext_acct_sum_kyc_tier_check", sql.raw(`"kyc_tier" IN ('unverified','basic','verified','enhanced')`)),
    check("ext_acct_sum_currency_check", sql.raw(`length("primary_currency") = 3 AND "primary_currency" GLOB '[A-Z][A-Z][A-Z]'`)),
    check("ext_acct_sum_exp_check", sql.raw(`"minor_unit_exponent" BETWEEN 0 AND 3`)),
    check("ext_acct_sum_vol_safe", sql.raw(`typeof("period_settled_volume_minor") = 'integer' AND "period_settled_volume_minor" >= 0 AND "period_settled_volume_minor" <= 9007199254740991`)),
    check("ext_acct_sum_pay_safe", sql.raw(`typeof("period_payout_volume_minor") = 'integer' AND "period_payout_volume_minor" >= 0 AND "period_payout_volume_minor" <= 9007199254740991`)),
    check("ext_acct_sum_milestones_check", sql.raw(`json_valid("milestones_json") AND json_type("milestones_json") = 'array'`)),
    uniqueIndex("ext_acct_sum_tenant_ext_uidx").on(t.tenantId, t.externalSource, t.externalAccountId),
    uniqueIndex("ext_acct_sum_tenant_company_uidx").on(t.tenantId, t.companyId, t.externalSource),
    index("ext_acct_sum_tenant_kyc_idx").on(t.tenantId, t.kycStatus, sql`${t.updatedAt} DESC`),
  ],
);
```

---

## 3. `enums.ts` & `permissions.ts` Delta (Exact `FD-005` Policy)

- **`workspaceRoleValues`:** add `"FINANCE"` → `["OWNER","ADMIN","MANAGER","REP","VIEWER","FINANCE","INTEGRATION"]`.
  *(SQLite table `CHECK` constraints referencing `workspace_role` are recreated cleanly inside `0004_fintech_seam.sql`.)*
- **New `PERMISSIONS`:** `"financial_sync:read"`, `"financial_sync:retry"`.
- **Role Matrix Changes:**
  - `OWNER`, `ADMIN`: add `financial_sync:read`, `financial_sync:retry` (retain `integration:manage`).
  - `FINANCE`: `["workspace:read", "team:read", "member:read", "audit:read", "crm:read", "custom_field:read", "financial_sync:read", "financial_sync:retry"]`.
    - **`getCsvExportScope("FINANCE") === "DENY"`** (locked by `FD-005`).
    - **`getTeamReadScope("FINANCE") === "ALL"`** (reads tenant-wide accounts/deals/summaries, zero write/delete on CRM records, zero member/API-key/webhook management).
  - `MANAGER`, `REP`, `VIEWER`, `INTEGRATION`: **NO** `financial_sync:read` or `financial_sync:retry` (`403 FORBIDDEN` + `auth.denied` audit).
- **New `auditActionValues`:** `"financial_sync.retried"`, `"financial_sync.failed"`, `"webhook_secret.rotated"`, `"fintech_event.applied"`, `"fintech_event.ignored_stale"`, `"fintech_event.rejected"`.
- **`INTEGRATION` API Key Scopes Allowlist:** `["crm:companies.read", "crm:deals.won.read", "crm:fintech_events.write"]` — reject wildcard `*` or any admin/member/export scope at creation (`400`).

---

## 4. API Route Contracts

| Method & Route | Auth / Roles | Behavior & Guarantees |
|---|---|---|
| `GET \| POST /api/workspaces/[tenantId]/integrations/api-keys` | Session `OWNER\|ADMIN` (`integration:manage`) | `POST` returns raw `aa_int_<8>_<32b>` **once**; persists `keyPrefix` + SHA-256 `keyHash` only. `GET` never returns secret/hash. |
| `DELETE /api/workspaces/[tenantId]/integrations/api-keys/[keyId]` | Session `OWNER\|ADMIN` | Sets `revokedAt = now`; immediate `401` on next key use; audit `api_key.revoked`. |
| `GET \| POST /api/workspaces/[tenantId]/integrations/webhooks` | Session `OWNER\|ADMIN` | `POST` validates origin allowlist (`https://` or `fintech_binding`), encrypts signing secret via AES-256-GCM, returns raw `whsec_...` **once** + `secretPrefix`. |
| `PATCH \| DELETE /api/workspaces/[tenantId]/integrations/webhooks/[webhookId]` | Session `OWNER\|ADMIN` | Toggle active/events or soft-disable/delete; audited. |
| `POST /api/workspaces/[tenantId]/integrations/webhooks/[webhookId]/rotate-secret` | Session `OWNER\|ADMIN` | Moves current ciphertext → `previous_signing_secret_ciphertext` (`expires = now + 24h`), writes new secret, returns new plaintext **once**; audit `webhook_secret.rotated`. |
| `POST /api/webhooks/fintech` | **Signed HMAC only** (no cookie auth) | Executes exact 7-step verification order (`SPEC-F0-integration-events.md §3`); rejects unknown keys (`400`); atomically updates `inbox_events`, `sync_aggregate_cursors`, `external_account_summaries`, and `companies.external_source/external_id` (set-once; `409` on conflicting rebind!). |
| `GET /api/workspaces/[tenantId]/financial-sync/summaries` | Session `OWNER\|ADMIN\|FINANCE` | Returns tenant `sync_state`, lag seconds, DLQ count, cursor-paginated `external_account_summaries`. Never leaks secrets/ciphertexts. |
| `GET /api/workspaces/[tenantId]/companies/[companyId]/financial-sync` | Session `OWNER\|ADMIN\|FINANCE` | Read-only summary for CRM Company/Deal `DetailDrawer` tab + sanitized deep-link URL (`FINTECH_APP_URL/accounts/<id>?tab=ledger&ref=crm:company:<companyId>`). Returns `404` if company unmapped or cross-tenant. |
| `POST /api/workspaces/[tenantId]/financial-sync/deliveries/[deliveryId]/retry` | Session `OWNER\|ADMIN\|FINANCE` | Re-queues `dlq` `outbox_events` row to `pending` preserving the **exact original `event_id` & `Idempotency-Key`**; audited `financial_sync.retried`. |
| `POST /api/workspaces/[tenantId]/deals/[dealId]/move` *(existing hook)* | Existing RBAC | When transition moves `deal.status` from `open -> won`, append `crm.deal.closed_won` into `outbox_events` inside the **same `db.batch()`**. |

---

## 5. Field-Ownership Matrix & Conflict Policy

| Field / Entity | Source of Truth | Sync Direction | Conflict Resolution |
|---|---|---|---|
| `companies.{name,domain,website_url,industry,owner_user_id,team_id}` | **CRM** | CRM → Fintech | Monotonic `aggregate_version`; stale ignored |
| `deals.{value_cents,currency,status,closed_at}` | **CRM** | CRM → Fintech (on `closed_won`) | Immutable snapshot on Fintech onboarding draft |
| Legal entity name, tax ref, UBOs, docs | **Fintech** | **Never mirrored to CRM** | Strict PII boundary |
| `account_status`, `kyc_status`, `kyc_tier`, `kyc_reason_code` | **Fintech** | Fintech → CRM (`external_account_summaries`) | Monotonic `aggregate_version`; CRM read-only |
| `period_settled_volume_minor`, `period_payout_volume_minor`, `milestones_json` | **Fintech** | Fintech → CRM (aggregates only) | Never mutates `companies.annual_revenue_cents` or `custom_fields` |
| Link `(tenant_id, external_source, external_id)` | **Immutable link** | Set once on first `fintech.account.created` | Conflicting rebind to a different `external_account_id` → **`409 CONFLICT`** + quarantined `inbox_events` row + `Attention` alert |

---

## 6. `Attention` Integration & Hidden-Until-Connected Rule (`D-008` + `FD-005`)

- **Hidden Until Connected:** When a CRM tenant has `0` active `webhook_endpoints` targeting Fintech and `0` rows in `external_account_summaries`, render **zero** Fintech "Linked"/"Synced" badges and hide the `Financial Sync` tab from Company/Deal drawers.
- **`Failed` Sync → `Attention` Feed:** When `outbox_events.status = 'dlq'` OR `inbox_events.status = 'failed_quarantined'`, emit a synthetic Attention item (`type: "financial_sync_failed"`, sanitized `errorCode`, `correlationId`, `eventId`, action button opening Failure-Recovery modal). **Server-filter Attention strictly so only `OWNER|ADMIN|FINANCE` see it** (`MANAGER`/`REP`/`VIEWER` receive `0` sync-failure items).

---

## 7. Binary Acceptance Criteria

| ID | Check | Pass Criterion |
|---|---|---|
| `T-CRM-01` | Migration Cleanliness | `0004_fintech_seam.sql` runs cleanly on fresh DB and on top of `0003_crm_upgrades.sql` under both `node:sqlite` and Miniflare D1. |
| `T-CRM-02` | `FINANCE` RBAC & Export Deny | `FINANCE` gets `200` on `financial-sync/*`, `403` on `csv:export`, `403` on `companies` `POST/PATCH/DELETE`, `403` on `integrations/api-keys`. |
| `T-CRM-03` | Non-Finance Lockout | `MANAGER`, `REP`, `VIEWER`, `INTEGRATION`, and cross-tenant users get `403`/`404` on all `financial-sync/*` routes and see `0` `financial_sync_failed` Attention items. |
| `T-CRM-04` | Secret Non-Exposure | `GET /integrations/webhooks` and `GET /integrations/api-keys` return `0` occurrences of `ciphertext`, `hash`, `whsec_`, or `aa_int_` full values. |
| `T-CRM-05` | Secret Rotation Overlap | Webhook signed with old secret succeeds during 24h overlap window and fails `401` after `previous_secret_expires_at`. |
| `T-CRM-06` | `closed_won` Atomic Outbox | Moving deal `open -> won` writes `deals` update + `outbox_events` (`crm.deal.closed_won`) in one `db.batch()`; moving `open -> lost` writes `0` onboarding events. |
| `T-CRM-07` | External Rebind Conflict | `fintech.account.created` trying to link a company already mapped to another `external_account_id` returns `409`, leaves original mapping intact, and quarantines the event. |
| `T-CRM-08` | Zero Core Mutation | `fintech.volume.rolled_up` updates `external_account_summaries` only; `companies.annual_revenue_cents` and `companies.custom_fields` are byte-for-byte unchanged. |
| `T-CRM-09` | Zero PII Leakage | Payload containing synthetic PAN/CVV/IBAN/SSN fails `400 VALIDATION_ERROR` at `/api/webhooks/fintech` with `0` DB/log/audit occurrences. |
| `T-CRM-10` | Hidden Until Connected | Playwright verifies unconfigured workspace renders `0` Fintech sync badges and hides the `Financial Sync` drawer tab. |
