# SPEC-SEC-01 — Auth, `FINANCE` RBAC, `INTEGRATION` Scopes & MFA Seam

| Metadata | Value |
|---|---|
| **Status** | Phase 1 Technical Specification (Implementation-Ready) |
| **Owner** | `fintech-security-ux` |
| **Decisions** | `FD-001`, `FD-002`, `FD-003`, `FD-005` |
| **Scope** | Sandbox F0–F3 + Gated F4 Live-Money MFA/SSO Enforcement |
| **Cross-Specs** | `SPEC-F0-topology-and-contracts.md`, `SPEC-CRM-M4-seam.md`, `SPEC-SEC-02-crypto-egress-redaction.md`, `SPEC-SEC-03-maker-checker-hook.md`, `SPEC-UX-01-tokens-motion-sync-ui.md` |

> **Hard Runtime Constraints:** Cloudflare D1 (`drizzle-orm/d1`) uses `db.batch([...])` exclusively — **never** `db.transaction()` (`FD-002`). Zod v4 (`z.uuid()`). All responses carry `Cache-Control: no-store` and `x-correlation-id`. Errors use the `AppError` envelope (`{ error: { code, message, correlationId, fieldErrors? } }`).

---

## 1. Identity Topology (`FD-003`)

- **F0–F3 (Sandbox):** Two **independent** `better-auth@^1.7.32` instances — one inside AutoApply CRM (`crm_session`), one inside AutoApply Fintech (`fintech_session`). No shared DB, no shared session cookie, no shared signing secret.
- **Verified `better-auth@1.7.32` plugins** (checked directly under `node_modules/better-auth/dist/plugins`):
  - **Available & used:** `two-factor` (TOTP + backup codes), `generic-oauth` (F4 external IdP seam), `bearer` (never enabled on browser cookies; API keys use dedicated `api_keys` verifier).
  - **Not bundled in core:** `sso` / `oidc-provider` — do **not** install third-party unverified wrappers in F0–F3.
- **Cookie & Session Hygiene (both apps):**
  - `HttpOnly: true`, `Secure: true` (production HTTPS; `false` only on `localhost` dev), `SameSite: "lax"`, `Path: "/"`, `__Host-` prefix in production (`__Host-fintech.session_token`).
  - Idle/absolute session TTL: `7d` max age (`604800s`), rolling refresh `24h` (`86400s`), immediate server-side revocation on suspend/remove/password change/MFA reset.
  - Public self-signup **disabled** (`disableSignUp: true`); accounts provisioned strictly via admin invite tokens (hashed with SHA-256, `48h` expiry, single-use).
- **F4 (Live-Money Gate — Deferred):** Wire external OIDC IdP via `generic-oauth` while keeping **separate** app-level sessions, memberships, and RBAC checks (identity federation never grants cross-app authorization).

---

## 2. Fintech Role & Permission Matrix (`auth-rbac`)

### 2.1 Roles Enum

```ts
// src/db/schema/enums.ts (Fintech)
export const fintechRoleValues = [
  "OWNER",
  "ADMIN",
  "FINANCE",
  "COMPLIANCE",
  "OPS",
  "VIEWER",
  "INTEGRATION",
] as const;
export type FintechRole = (typeof fintechRoleValues)[number];
```

### 2.2 Permissions & Matrix

```ts
export const FINTECH_PERMISSIONS = [
  "workspace:read",
  "workspace:update",
  "member:read",
  "member:manage",
  "audit:read",
  "account:read",
  "account:write",
  "account:freeze",
  "ledger:read",
  "ledger:post_adjustment",
  "ledger:reverse",
  "transfer:read",
  "transfer:draft",
  "transfer:initiate",
  "transfer:approve",
  "transfer:cancel",
  "limit:read",
  "limit:manage",
  "kyb:read",
  "kyb:review",
  "recon:read",
  "recon:run",
  "recon:resolve",
  "integration:read",
  "integration:manage",
  "integration:retry",
] as const;
export type FintechPermission = (typeof FINTECH_PERMISSIONS)[number];
```

| Permission | OWNER | ADMIN | FINANCE | COMPLIANCE | OPS | VIEWER | INTEGRATION* |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `workspace:read`, `member:read` | Y | Y | Y | Y | Y | Y | Scoped |
| `workspace:update`, `member:manage` | Y | Y (not OWNER) | - | - | - | - | - |
| `audit:read` | Y | Y | Y | Y | Y | - | - |
| `account:read` | Y | Y | Y | Y | Y | Y | Scoped |
| `account:write` | Y | Y | Y | - | - | - | Scoped |
| `account:freeze` | Y | Y | - | Y | - | - | - |
| `ledger:read` | Y | Y | Y | Y | Y | Y | Scoped |
| `ledger:post_adjustment`, `ledger:reverse` | Y | Y | Y | - | - | - | - |
| `transfer:read` | Y | Y | Y | Y | Y | Y | Scoped |
| `transfer:draft`, `transfer:initiate` | Y | Y | Y | - | Y | - | - |
| `transfer:approve` | Y | Y | Y | Y | - | - | - |
| `transfer:cancel` | Y | Y | Y | - | Y | - | - |
| `limit:read` | Y | Y | Y | Y | Y | - | - |
| `limit:manage` | Y | Y | - | - | - | - | - |
| `kyb:read` | Y | Y | Y | Y | Y | Y | Scoped |
| `kyb:review` | Y | Y | - | Y | - | - | - |
| `recon:read` | Y | Y | Y | Y | Y | - | - |
| `recon:run`, `recon:resolve` | Y | Y | Y | - | - | - | - |
| `integration:read`, `integration:retry` | Y | Y | Y | - | Y | - | - |
| `integration:manage` | Y | Y | - | - | - | - | - |

\* `INTEGRATION` is **machine-only** and NEVER authenticates with browser session cookies; every call checks explicit `api_keys.scopes_json` (Section 5).

### 2.3 Tenant Isolation & Error Semantics

- **Cross-tenant resource lookup:** ALWAYS `WHERE id = ? AND tenant_id = ?`; return **`404 NOT_FOUND`** (never `403`, preventing UUID enumeration / IDOR oracle).
- **In-tenant missing permission:** Return **`403 FORBIDDEN`** + emit `audit_logs` action `auth.denied` with `{ requiredPermission, actorRole, resourceType, resourceId }` (zero PII/secrets).
- **Suspended membership / revoked session:** Return **`401 UNAUTHORIZED`**.
- **Privilege hierarchy:** `ADMIN` may never invite, promote, suspend, modify, or remove `OWNER`. Only `OWNER` may mutate `OWNER` or transfer ownership.

---

## 3. AutoApply CRM `FINANCE` Role Patch (`FD-005`)

Minimal additive change to AutoApply CRM (`c:\Users\USER\Desktop\AutoApply`):

1. **`src/db/schema/enums.ts`:** Add `"FINANCE"` to `workspaceRoleValues`:
   ```ts
   export const workspaceRoleValues = [
     "OWNER",
     "ADMIN",
     "MANAGER",
     "REP",
     "VIEWER",
     "FINANCE",
     "INTEGRATION",
   ] as const;
   ```
2. **D1 / SQLite migration:** Update `CHECK` constraint on `memberships.role` (and `workspace_invites.role` if present) to permit `'FINANCE'`.
3. **`src/modules/auth-rbac/permissions.ts`:**
   - Add 3 permissions to `PERMISSIONS`: `"financial_sync:read"`, `"financial_sync:retry"`, `"financial_sync:manage"`.
   - Grant matrix:
     - `OWNER`, `ADMIN`: `financial_sync:read`, `financial_sync:retry`, `financial_sync:manage`.
     - `FINANCE`: `workspace:read`, `team:read`, `member:read`, `audit:read`, `crm:read`, `custom_field:read`, `financial_sync:read`, `financial_sync:retry`.
     - `MANAGER`, `REP`, `VIEWER`, `INTEGRATION`: **NONE** of `financial_sync:*` (machine API key push uses separate scope `crm:financial_sync.write`).
   - **`getCsvExportScope(role)`:** `case "FINANCE": return "DENY";` (**locked by `FD-005`** — least privilege).
   - **`getTeamReadScope(role)`:** `case "FINANCE": return "ALL";` (must inspect company/deal context across teams for reconciliation).
   - **Record mutation guard:** `FINANCE` has **NO** `crm:write`, `crm:delete`, `crm:restore`, `member:*`, `team:manage`, `custom_field:manage`, `pipeline:manage`, or `integration:manage`.
   - **CRM `Attention` bell (`FD-005`):** When Fintech sync enters `Failed`, emit an Attention item visible strictly to `OWNER | ADMIN | FINANCE` (never `MANAGER | REP | VIEWER`).

---

## 4. Drizzle SQLite/D1 DDL — Auth, MFA & Step-Up Support

```ts
// src/db/schema/auth-security.ts (Fintech)
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const userSecurityState = sqliteTable("user_security_state", {
  userId: text("user_id").primaryKey(),
  twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" })
    .notNull()
    .default(false),
  twoFactorEnrolledAt: integer("two_factor_enrolled_at", { mode: "timestamp_ms" }),
  lastStepUpAt: integer("last_step_up_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(nowMs),
});

export const sessionSecurityMeta = sqliteTable(
  "session_security_meta",
  {
    sessionId: text("session_id").primaryKey(),
    userId: text("user_id").notNull(),
    activeTenantId: text("active_tenant_id"),
    mfaVerifiedAt: integer("mfa_verified_at", { mode: "timestamp_ms" }),
    lastStepUpAt: integer("last_step_up_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("session_sec_user_idx").on(t.userId),
    check("session_sec_expires_check", sql`${t.expiresAt} > 0`),
  ],
);
```

*(Better Auth's built-in `two-factor` tables `twoFactor` store encrypted TOTP secrets and hashed backup codes using `BETTER_AUTH_SECRET`.)*

### 4.1 Step-Up Helper (`requireRecentAuth`)

```ts
export interface StepUpOptions {
  maxAgeSeconds?: number; // default 300 (5 min)
  requireMfaEnrolled?: boolean; // false in F0-F3 sandbox unless env MFA_ENFORCED=true; MUST be true in F4
}

// Throws AppError(403, "MFA_ENROLLMENT_REQUIRED") or AppError(403, "STEP_UP_REQUIRED")
export function requireRecentAuth(
  actor: FintechActor,
  options: StepUpOptions = {},
): void;
```

- **Protected mutations (always call `requireRecentAuth(actor, { maxAgeSeconds: 300 })`):**
  - `POST /api/v1/workspaces/:tenantId/transfers/:id/approve`
  - `POST /api/v1/workspaces/:tenantId/ledger/journals/:id/reverse`
  - `POST /api/v1/workspaces/:tenantId/api-keys` & `DELETE .../api-keys/:id`
  - `POST /api/v1/workspaces/:tenantId/webhooks/:id/rotate-secret`
  - `PATCH /api/v1/workspaces/:tenantId/limits`
  - `PATCH /api/v1/workspaces/:tenantId/members/:id/role`
- **Env gate (`src/lib/env.ts`):** `MFA_ENFORCED: z.enum(["true", "false"]).default("false")`. In **F4**, startup validation asserts `MFA_ENFORCED === "true"` when `ENVIRONMENT === "production"`.
- **Sandbox behavior (`MFA_ENFORCED === "false"`):** `lastStepUpAt` still checked when user has `twoFactorEnabled === true`; unenrolled test accounts pass only when `ENVIRONMENT !== "production"` or `SANDBOX_MODE === "true"`.

---

## 5. Scoped `INTEGRATION` API Keys (Both Apps)

### 5.1 Token Format & Storage

- Format: `aa_int_<8-char-hex-prefix>_<32-byte-base64url>` (shown **exactly once** on creation response `POST .../api-keys`).
- Prefix stored as `aa_int_<8-char-hex-prefix>` (15 chars).
- Hash stored as `SHA-256(fullPlaintextToken)` hex (`key_hash UNIQUE`).
- **Never** log plaintext key, **never** return plaintext key or `key_hash` from any `GET` endpoint.
- Constant-time lookup: hash incoming Bearer token → query `api_keys WHERE key_hash = ?` → verify `timingSafeEqualHex(row.keyHash, computedHash)` → check `revokedAt IS NULL` and `expiresAt IS NULL OR expiresAt > now`.

### 5.2 Least-Privilege Scope Allowlist (Zod)

```ts
export const crmApiKeyScopeValues = [
  "crm:companies.read",
  "crm:deals.won.read",
  "crm:financial_sync.write",
] as const;

export const fintechApiKeyScopeValues = [
  "fintech:accounts.read",
  "fintech:onboarding.create",
  "fintech:transfers.read",
  "fintech:recon.read",
] as const;

export const createApiKeySchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    scopes: z.array(z.enum(fintechApiKeyScopeValues)).min(1).max(8),
    expiresInDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();
```

- **Hard denials:** wildcard `*`, empty scopes, duplicate scopes, and human-only scopes (`member.*`, `api_key.*`, `webhook.*`, `transfer.approve`, `ledger.reverse`, `limit.manage`). Any attempt returns `400 INVALID_SCOPE`.
- **`lastUsedAt` throttling:** Update `api_keys.last_used_at` at most once per `60s` to avoid D1 write amplification on high-read polling.
- **Rate limits:** Default `120 req/min` per `key_id` (burst `30`); return `429 RATE_LIMITED` with `Retry-After` header.
- **Audit actions:** `api_key.created` (stores `keyPrefix`, `scopes`, `expiresAt`), `api_key.revoked`, `api_key.auth_failed` (sampled/hashed reason, zero token value).

---

## 6. Cross-App Deep-Link Security Contract

- Allowed origins come **exclusively** from validated env vars: `FINTECH_APP_URL` (in CRM) and `CRM_APP_URL` (in Fintech), parsed as `https://` (`http://localhost:*` permitted only when `NODE_ENV === "development"`).
- **CRM → Fintech canonical URL:**
  `${FINTECH_APP_URL}/accounts/${externalAccountId}?tab=ledger&ref=crm:${entity}:${crmId}`
  where `externalAccountId` and `crmId` match `z.uuid()` and `entity ∈ { "company", "deal" }`.
- **Fintech → CRM canonical URL:**
  `${CRM_APP_URL}/companies/${crmCompanyId}?tab=financial` or `${CRM_APP_URL}/deals/${crmDealId}?tab=financial`.
- **Hard bans on query strings:** zero tokens, session IDs, emails, phone numbers, balances, KYC data, or arbitrary `next=` / `redirect=` URLs.
- **Open-redirect guard (`safeRedirectPath`):** Reject any `next` parameter that does not start with single `/`, starts with `//`, contains `\`, or includes a URL scheme (`^[a-z]+:`).
- Destination app performs **independent** session auth, `tenant_id` ownership check, and RBAC before rendering; unmapped or unauthorized IDs render a safe `404`/`403` screen with zero leaked record metadata.

---

## 7. Security HTTP Headers (Both Apps)

Emit on every HTML/API response via Next.js middleware / headers config:
- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` *(no `'unsafe-eval'`, no inline scripts — matches React 19 / Next.js 16 zero-`<script>` guard!)*
- `Strict-Transport-Security`: `max-age=31536000; includeSubDomains` (prod HTTPS only)
- `X-Content-Type-Options`: `nosniff`
- `Referrer-Policy`: `strict-origin-when-cross-origin`
- `Permissions-Policy`: `camera=(), microphone=(), geolocation=()`

---

## 8. Binary Acceptance Tests (Phase 1 -> Implementation Gate)

| Test ID | Assertion (Pass/Fail) |
|---|---|
| `SEC01-T1` | Cross-tenant read/mutate on any Fintech or CRM `financial_sync` route returns `404` (never `403`, zero row leak). |
| `SEC01-T2` | CRM `MANAGER`, `REP`, `VIEWER`, `INTEGRATION` session calls to `GET /financial-sync` and `POST /financial-sync/retry` return `403` + `auth.denied` audit row; `OWNER`, `ADMIN`, `FINANCE` return `200`. |
| `SEC01-T3` | CRM `FINANCE` role calling `GET /csv/export` returns `403` (`csv:export: DENY`); `POST/PATCH/DELETE` on companies/deals returns `403`; `Attention` bell includes `Failed` sync alerts strictly for `OWNER\|ADMIN\|FINANCE`. |
| `SEC01-T4` | `INTEGRATION` API key creation with `"*"` or `"transfer.approve"` returns `400 INVALID_SCOPE`; plaintext token appears only in `201` creation body and `0` times in `GET`, logs, or `audit_logs`; revoked key returns `401` immediately. |
| `SEC01-T5` | `MFA_ENFORCED=true` with unenrolled user returns `403 MFA_ENROLLMENT_REQUIRED`; enrolled user with `lastStepUpAt > 300s` returns `403 STEP_UP_REQUIRED` on approve/reverse/rotate/limit routes. |
| `SEC01-T6` | `safeRedirectPath` rejects `//evil.com`, `/\evil.com`, `https://evil.com`, `javascript:alert(1)`; deep-link builder rejects non-UUID IDs and strips unexpected query params. |
| `SEC01-T7` | `GET /api/v1/health` and UI routes return all 5 security headers above; CSP contains zero `'unsafe-eval'` or inline script allowance. |
