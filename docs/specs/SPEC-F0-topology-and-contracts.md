# SPEC-F0-topology-and-contracts: Repo Topology, 12-Module DAG & `contracts/v1/`

> Status: Phase 1 Spec (Draft for F0 build) · Date: 2026-12-25  
> Governs: `c:\Users\USER\Desktop\Fintech` (companion repo to `c:\Users\USER\Desktop\AutoApply@5fc49df`)  
> Locked Decisions: `FD-001`, `FD-002`, `FD-003`, `FD-006`  
> Cross-Specs: [SPEC-F0-integration-events.md](SPEC-F0-integration-events.md), [SPEC-F0-providers-and-approvals.md](SPEC-F0-providers-and-approvals.md), [SPEC-CRM-M4-seam.md](SPEC-CRM-M4-seam.md), `SPEC-F0-d1-parity-harness.md`, `SPEC-SEC-01-auth-rbac-mfa.md`, `SPEC-UX-01-tokens-motion-sync-ui.md`

---

## 1. Repository Topology (Companion Repo, Modular Monolith)

Per `FD-001`, **AutoApply Fintech** runs in its own repository, Cloudflare Worker deployment, and Cloudflare D1 database—isolated from AutoApply CRM's blast radius, secrets, and release cadence.

```text
Fintech/
├── contracts/
│   └── v1/
│       ├── index.ts                 # Re-exports Zod v1 schemas + TS types
│       ├── envelope.ts              # IntegrationEvent<T> envelope + headers
│       ├── events-fintech.ts        # Fintech -> CRM event data schemas
│       ├── events-crm.ts            # CRM -> Fintech event data schemas
│       ├── money.ts                 # ApiMoneyString schema + ISO 4217 table
│       ├── errors.ts                # Shared integration error codes
│       ├── fixtures/                # Golden valid/invalid JSON test vectors
│       ├── json-schema/             # Generated JSON Schema drafts (committed)
│       └── manifest.sha256          # SHA-256 lock over v1/*.schema.json + fixtures
├── docs/
│   ├── wiki/                        # index.md, decisions.md, architecture.md
│   └── specs/                       # Phase 1 specs (this folder)
├── scripts/
│   ├── migrate.mjs                  # Local node:sqlite migration runner
│   ├── verify-contracts.mjs         # Regenerates & diffs JSON Schema + manifest
│   └── doctor.mjs                   # Pre-dev env & Node 24 parity check
├── src/
│   ├── app/
│   │   ├── (auth)/{login,mfa}/page.tsx
│   │   ├── (app)/layout.tsx         # Auth + workspace gate + Light/Obsidian shell
│   │   ├── (app)/{page,accounts,ledger,transfers,approvals,onboarding,reconciliation,settings}/
│   │   ├── api/
│   │   │   ├── health/route.ts
│   │   │   ├── auth/[...all]/route.ts
│   │   │   ├── webhooks/crm/route.ts
│   │   │   └── workspaces/[tenantId]/...
│   │   ├── globals.css              # Shared Light Matte + Obsidian tokens
│   │   └── layout.tsx
│   ├── db/
│   │   ├── index.ts                 # D1 (prod) / node:sqlite (local) adapter
│   │   ├── batch.ts                 # db.batch() helpers (no db.transaction)
│   │   ├── schema/                  # Drizzle sqlite-core table modules
│   │   ├── migrations/              # Forward-only SQL + immutability triggers
│   │   └── seed.ts                  # Idempotent sandbox fixtures
│   ├── lib/                         # Pure cross-module primitives (no module imports)
│   │   └── {env,errors,logger,correlation,pagination,crypto,money,codecs,http}.ts
│   ├── modules/                     # Strict 12-module one-way DAG
│   │   ├── core-runtime/
│   │   ├── auth-rbac/
│   │   ├── audit-compliance/
│   │   ├── idempotency/
│   │   ├── accounts-wallets/
│   │   ├── double-entry-ledger/
│   │   ├── kyc-kyb-onboarding/
│   │   ├── transfers-payouts/
│   │   ├── risk-and-approvals/
│   │   ├── reconciliation-audit/
│   │   ├── webhooks-events/
│   │   └── crm-sync-bridge/
│   └── components/                  # Purpose-built financial-ops UI
├── tests/
│   ├── unit/
│   ├── integration/                 # Dual-driver: node:sqlite + Miniflare D1
│   ├── contract/                    # Validates contracts/v1 fixtures & manifest
│   └── e2e/                         # Playwright Chromium
├── eslint.config.mjs                # Dependency-boundary + D1/Next16 guard rules
├── wrangler.jsonc                   # Worker + D1 + Cron Trigger + Service Binding
└── package.json
```

**Deferred to F4:** Publishing `@acme/fintech-contracts` to a private npm registry (GitHub Packages/Verdaccio), splitting out separate Workers/microservices, Kafka, or Temporal.

---

## 2. Strict One-Way 12-Module DAG

Every module exposes its public API solely through `src/modules/<id>/index.ts`. Direct cross-module imports into internal `repository.ts` or `schema` helpers are forbidden by ESLint `no-restricted-imports`.

| # | Module ID | Milestone | Core Responsibility | Allowed Module Imports |
|---|---|---|---|---|
| 1 | `core-runtime` | F0 | `env.ts` (Zod), `db/batch.ts`, `money.ts`, `codecs.ts`, `errors.ts`, `correlation.ts`, `pagination.ts`, `crypto.ts`, `GET /api/health` | *(none)* |
| 2 | `auth-rbac` | F0 | Better Auth (`two-factor` wired), tenant isolation (`404` cross-tenant / `403` in-tenant), roles `OWNER\|ADMIN\|FINANCE\|COMPLIANCE\|OPS\|VIEWER\|INTEGRATION`, `requireRecentAuth(300)` | `core-runtime` |
| 3 | `audit-compliance` | F0 | Append-only `audit_logs` (DB immutability triggers), PII/PAN/token redactor, cursor feed | `core-runtime`, `auth-rbac` |
| 4 | `idempotency` | F0 | Request/command `idempotency_keys` registry (`(tenant_id, operation, idempotency_key)` + `request_hash` conflict `409`) | `core-runtime` |
| 5 | `accounts-wallets` | F1 | Legal entities, multi-currency wallets, `fintech_accounts`, CRM link ref `(crm_tenant_id, crm_company_id)` | `core-runtime`, `auth-rbac`, `audit-compliance`, `idempotency` |
| 6 | `double-entry-ledger` | F1 | `ledger_accounts`, `ledger_journals`, `ledger_entries`, `ledger_journal_seals` zero-sum batch guard, `holds`, derived `ledger_account_balances`, compensating reversals | `core-runtime`, `auth-rbac`, `audit-compliance`, `idempotency`, `accounts-wallets` |
| 7 | `kyc-kyb-onboarding` | F2 | `onboarding_applications`, `verification_checks`, `beneficial_owners` (encrypted vault refs), `KybProvider` port + `MockKybProvider` | `core-runtime`, `auth-rbac`, `audit-compliance`, `idempotency`, `accounts-wallets` |
| 8 | `risk-and-approvals` | F2 | Static `tenant_transfer_limits`, `approval_requests` (lean Maker-Checker + `payload_hash` invalidation), `ApprovalPolicy.evaluate()` hook | `core-runtime`, `auth-rbac`, `audit-compliance`, `idempotency`, `accounts-wallets` |
| 9 | `transfers-payouts` | F2 | Expanded transfer state machine, `transfer_events`, `PayoutProvider` port + `MockPayoutProvider`, atomic `db.batch()` journal posting per transition | `core-runtime`, `auth-rbac`, `audit-compliance`, `idempotency`, `accounts-wallets`, `double-entry-ledger`, `kyc-kyb-onboarding`, `risk-and-approvals` |
| 10 | `reconciliation-audit` | F3 | L1 internal ledger + L2 balance projection invariants, mocked L3 `SettlementSource` port, `reconciliation_runs`/`reconciliation_exceptions` | `core-runtime`, `auth-rbac`, `audit-compliance`, `accounts-wallets`, `double-entry-ledger`, `transfers-payouts` |
| 11 | `webhooks-events` | F3 | `outbox_events`, `inbox_events`, `sync_aggregate_cursors`, `webhook_endpoints`, `webhook_deliveries`, AES-256-GCM signing secret codec, Cron dispatcher + DLQ, HMAC verifier | `core-runtime`, `auth-rbac`, `audit-compliance`, `idempotency` |
| 12 | `crm-sync-bridge` | F3 | Anti-corruption layer mapping Fintech domain transitions → `contracts/v1` outbox payloads and `crm.deal.closed_won` / `crm.company.updated` inbox events → idempotent onboarding drafts / display mirrors | `core-runtime`, `audit-compliance`, `idempotency`, `accounts-wallets`, `kyc-kyb-onboarding`, `double-entry-ledger`, `transfers-payouts`, `webhooks-events` |

```mermaid
flowchart TD
  CR["core-runtime"] --> AR["auth-rbac"]
  CR --> ID["idempotency"]
  CR --> AC["audit-compliance"]
  AR --> AC
  AC --> AW["accounts-wallets"]
  ID --> AW
  AW --> DL["double-entry-ledger"]
  AW --> KY["kyc-kyb-onboarding"]
  AW --> RA["risk-and-approvals"]
  DL --> TP["transfers-payouts"]
  KY --> TP
  RA --> TP
  TP --> RC["reconciliation-audit"]
  DL --> RC
  AC --> WE["webhooks-events"]
  ID --> WE
  WE --> CSB["crm-sync-bridge"]
  TP --> CSB
  DL --> CSB
  KY --> CSB
  AW --> CSB
```

**Cycle Prevention Rule:** Domain modules (`accounts-wallets`, `kyc-kyb-onboarding`, `double-entry-ledger`, `transfers-payouts`) **never** import `crm-sync-bridge` or `webhooks-events`. They emit domain outbox rows via a minimal pure helper interface injected or co-located in `db/outbox-insert.ts` (part of `core-runtime` DB helpers) inside the same `db.batch()`, and `crm-sync-bridge` translates/consumes them asynchronously.

---

## 3. Stack Alignment & Automated ESLint / TS Guards

| Layer | Locked Choice | Version / Constraint |
|---|---|---|
| Framework | Next.js App Router + React 19 | TypeScript `strict: true`, `noUncheckedIndexedAccess: true` |
| Production Runtime | Cloudflare Workers + D1 (`drizzle-orm/d1`) | `wrangler.jsonc` with `d1_databases`, `triggers.crons`, `services` binding |
| Local Dev / Unit | Node 24 `node:sqlite` (`DatabaseSync`) + `drizzle-orm/sqlite-proxy` | Parity verified against Miniflare D1 (`SPEC-F0-d1-parity-harness.md`) |
| Auth & Validation | Better Auth (`^1.7.32`) + Zod (`strict()`) | Separate instance & cookie prefix `ft_session` |
| Package Manager | `npm` (`package-lock.json` committed) | CI runs `npm ci` |

**Permanent Automated ESLint Guards (`eslint.config.mjs`):**
1. **Ban `db.transaction()`:** `no-restricted-syntax` matching `CallExpression[callee.property.name='transaction']` across `src/**/*.{ts,tsx}` (per `FD-002`; D1 rejects raw `BEGIN`/`COMMIT`/`SAVEPOINT`). Only `db.batch([...])` is permitted.
2. **Ban raw `<script>` & `strategy="beforeInteractive"`:** `no-restricted-syntax` across `src/**/*.{tsx,jsx}` (React 19 / Next.js 16 rule inherited from `AutoApply/AGENTS.md`).
3. **Ban direct `process.env.*` reads:** `no-restricted-syntax` across `src/**/*.{ts,tsx}` (ignoring `src/lib/env.ts` and `scripts/**`). Access config exclusively via `getEnv()`.
4. **Ban floating-point money helpers:** `no-restricted-properties` / custom lint banning `parseFloat` and `Number.prototype.toFixed` inside `src/modules/{accounts-wallets,double-entry-ledger,transfers-payouts,risk-and-approvals,reconciliation-audit}/**`.
5. **Module DAG boundary:** `no-restricted-imports` preventing deep imports (`@/modules/*/repository`, `@/modules/*/internal/*`) and enforcing the §2 allowed-import table.

---

## 4. `contracts/v1/` Strategy & CI Drift Check

Single source of truth lives in `c:\Users\USER\Desktop\Fintech\contracts\v1\`.

- **Versioning Rules:**
  - `schema_version` is `"1"` for all `v1` events.
  - **Additive-only inside `v1`:** adding optional fields or new `event_type` values is allowed; renaming, removing, narrowing enums, or changing field semantics **requires `contracts/v2/`** while running `v1` in parallel until all consumers migrate.
- **Sync Mechanism (F0–F3, Zero Private Registry Needed):**
  1. `node scripts/verify-contracts.mjs --write` generates `contracts/v1/json-schema/*.schema.json` (via `zod-to-json-schema`) and computes deterministic LF-normalized SHA-256 hashes in `contracts/v1/manifest.sha256`.
  2. AutoApply CRM copies only `contracts/v1/json-schema/` + `contracts/v1/fixtures/` + `contracts/v1/manifest.sha256` into `AutoApply/tests/contract/fintech-v1/` (zero runtime coupling to Fintech source code).
  3. Both repos' CI runs `npm run test:contract`, asserting SHA-256 equality with `manifest.sha256` and validating every golden valid fixture passes and every golden invalid fixture fails.
- **F4 Promotion Trigger:** When a 3rd repo/service consumes events or an external partner needs SDK types, publish `contracts/` as `@acme/fintech-contracts@1.x.x` from the exact same directory layout with zero consumer rewrite.

---

## 5. Shared API Conventions

- **Response Envelope (Success):** `{ "data": <DTO>, "correlationId": "<uuid>" }`
- **Response Envelope (Error):** `{ "error": { "code": "<APP_CODE>", "message": "<safe human text>", "details"?: [...] }, "correlationId": "<uuid>" }`
  - Canonical shared codes: `VALIDATION_ERROR` (`400`), `UNAUTHENTICATED` (`401`), `FORBIDDEN` (`403`), `NOT_FOUND` (`404` — also used for all cross-tenant lookups), `CONFLICT` (`409`), `IDEMPOTENCY_CONFLICT` (`409`), `STALE_VERSION` (`409`), `LIMIT_EXCEEDED` (`422`), `APPROVAL_REQUIRED` (`202` or `409` per endpoint), `INVALID_TRANSITION` (`409`), `SIGNATURE_INVALID` (`401`), `TIMESTAMP_EXPIRED` (`401`), `RATE_LIMITED` (`429`), `INTERNAL_ERROR` (`500`).
- **Money Serialization on HTTP/Events:** Strings representing integer minor units (`"125000"`), paired with uppercase ISO 4217 `currency` (`"USD"`) and integer `minor_unit_exponent` (`2`). Never JSON numbers.
- **Pagination:** Keyset cursor (`?cursor=<base64url({ts,id})>&limit=<1..100>`), default `limit=25`, ordered `(created_at DESC, id DESC)`. Zero `OFFSET` queries on transactional or audit tables.
- **Health Probe:** `GET /api/health` returns `{ "status": "ok" }` (`200`) with zero version, env, binding, or DB metadata leaked.

---

## 6. Binary Acceptance Criteria

| ID | Check | Pass Criterion |
|---|---|---|
| `T-TOP-01` | Module DAG Lint | `npm run lint` fails if any module imports a forbidden peer or deep `@/modules/*/repository` path; passes on clean scaffold (`exit 0`). |
| `T-TOP-02` | D1 `transaction()` Ban | Inserting `db.transaction(() => {})` in any `src/**/*.ts` file fails `npm run lint` with explicit `FD-002` message. |
| `T-TOP-03` | Env & Script Guards | Raw `<script>`, `strategy="beforeInteractive"`, or `process.env.DATABASE_URL` outside `src/lib/env.ts` fails `npm run lint`. |
| `T-TOP-04` | Contract Drift Gate | Mutating a single byte of any `contracts/v1/json-schema/*.schema.json` without updating `manifest.sha256` fails `node scripts/verify-contracts.mjs` (`exit 1`). |
| `T-TOP-05` | Golden Fixture Parity | `npm run test:contract` passes 100% of valid fixtures and rejects 100% of invalid fixtures (including float money, unknown keys, missing `aggregate_version`) in both Fintech and CRM. |
| `T-TOP-06` | Health Probe Hygiene | `GET /api/health` returns `200` with exact keys `["status"]` and value `"ok"`. |
| `T-TOP-07` | Zero Secret/Float Leakage | `npm run build` completes with zero TS errors and zero secrets/env names embedded in `.next/static`. |
