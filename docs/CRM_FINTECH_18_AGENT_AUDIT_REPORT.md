# AutoApply CRM & Fintech — 18-Agent User Testing, UI, Motion, Engineering & Live QA Audit

> **Date:** 2026-12-26  
> **Repos Audited:**  
> - **AutoApply Fintech:** `c:\Users\USER\Desktop\Fintech` (`main` pushed to `https://github.com/ShemCena/Fintech.git`)  
> - **AutoApply CRM:** `c:\Users\USER\Desktop\AutoApply` (`test` @ `9cf778c` / `origin/test`)  
> **Methodology:** 18 specialized subagents (6 real-world personas, 3 UI designers, 2 motion designers, 4 senior engineers, 1 QA coverage analyst, 2 live runtime QA leads on isolated ports `3010` and `3011`). Zero source files or seeded DBs mutated during the audit.

---

## 1. Executive Summary & Readiness Scorecard

| Area | Score / Status | Summary |
| :--- | :--- | :--- |
| **Core Invariants & Crypto** | **9.0 / 10** | DB immutability triggers, zero-sum `ledger_journal_seals`, `BigInt` safe-int bounds, AES-256-GCM AAD envelopes, constant-time HMAC, `404` anti-oracle tenant guards, `100%` WCAG AA contrast pass. |
| **Live Runtime Health** | **7.5 / 10** | CRM passed all probes (`health`, `login`, `307`, `401`, webhook fail-closed). Fintech passed `health`, `login`, `307`, `401`, cross-tenant `404`, `VIEWER 403`, and all 8 HTML pages `200`, **except `GET .../ledger/journals?view=accounts` returned `500`**. |
| **CRM ↔ Fintech Parity** | **7.5 / 10** | Identical Light Matte `:root` & Obsidian `.dark` palette, `button`/`badge`, topbar height, omni-search pill, and split-panel login. Drifts in rail surface/brand/switcher, overlay shadows, exit keyframes, and `PaginationBar`. |
| **Cross-App Seam Readiness** | **4.0 / 10** | Contracts mirror identically (`12/12` SHA-256), but **not live-wired locally** (`0` `webhook_endpoints` rows in both DBs) and **5 P0 DTO/header bugs** break the live round-trip once enabled. |
| **Cloudflare D1 Deploy Readiness** | **5.5 / 10 (Fintech) / 2.5 / 10 (CRM)** | Fintech has `DbBatchPort` + zero `.transaction()` calls; CRM still has **40 `db.transaction()` calls** + `BEGIN IMMEDIATE`. Both lack `@opennextjs/cloudflare` & real `database_id`s. |
| **Automated Test Coverage** | **8.0 / 10 (Backend) / 3.0 / 10 (Fintech E2E)** | Strong unit/integration/parity coverage (`100` Fintech, `96` CRM), but **zero Fintech Playwright E2E**, `passWithNoTests: true`, and no live cross-app webhook round-trip test. |

**Bottom line:** The foundation is unusually strong (real accounting triggers, crypto, RBAC, AA contrast, clean visual tokens), and this 18-agent swarm caught **16 concrete P0 issues** that would have caused real crashes, security bypasses, or broken live CRM↔Fintech sync — **all cleanly fixable before live demo or F4 deployment**.

---

## 2. Consolidated P0 Critical Blockers (Fix First — 16 Items)

| # | Repo | Area | Exact Location | Issue | Fix |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P0-1** | Fintech | Live 500 | `src/app/api/workspaces/[tenantId]/ledger/journals/route.ts:68` | Selects `a."type"` — actual column is `account_type` (`SQLITE: no such column: a.type`). | Alias `a."account_type" AS "type"`. |
| **P0-2** | Fintech | Security | `src/app/api/workspaces/[tenantId]/transfers/[transferId]/transition/route.ts:24-35,76-112`, `transfers-payouts/state-machine.ts:37`, `service.ts:313-328` | Any `transfer:initiate` actor can trigger `auto_authorize → authorized → dispatch` bypassing `FlatLimitApprovalPolicy`, limits, and `requires_approval`. | Evaluate policy & limits server-side inside `auto_authorize`; reject if approval required. |
| **P0-3** | Fintech | Security | `src/modules/transfers-payouts/service.ts:314-327`, `src/db/schema/transfers.ts:74` | `approve` transition trusts caller-supplied approval metadata without verifying `approval_requests` (`status='approved'`, tenant, subject, checker); no FK on `approval_id`. | Verify persisted `approval_requests` row atomically in-batch; add FK constraint on `approval_id`. |
| **P0-4** | Fintech | Ledger Race | `src/db/adapters/{d1,node-sqlite}.ts`, `double-entry-ledger/service.ts:368-378,448-458` | Unchecked `changes === 0` in D1 `batch()`: concurrent `releaseHold`/`captureHold` calls with distinct `idempotencyKey`s can double-post journals. Same pattern on `updateExceptionStatus` (`reconciliation-audit/service.ts:253-270`). | Add DB trigger / `UNIQUE(hold_id)` release/capture guard or assert `changes === 1` atomically inside SQLite/D1. |
| **P0-5** | Fintech | Runtime Crash | `src/app/api/workspaces/[tenantId]/transfers/[transferId]/route.ts:52` vs `src/app/(app)/transfers/page.tsx:53-62,736-745` | API returns snake_case `TransferEventRow` (`to_status`, `aggregate_version`, `occurred_at`); UI calls `ev.toStatus.replace(...)` → `TypeError`. | Serialize `events` to camelCase DTOs in the API route. |
| **P0-6** | Fintech | Runtime Crash | `src/app/api/workspaces/[tenantId]/webhooks/demo-crm-won/route.ts:100,139` vs `src/app/(app)/settings/page.tsx:132,146` | Route returns `{ outcome, eventId, account: { id } }`; UI reads `res.data.accountId.slice(0, 8)` → `TypeError`. | Return flat `accountId` or update `settings/page.tsx` to read `res.data.account.id`. |
| **P0-7** | CRM | Runtime Crash | `src/app/api/workspaces/[tenantId]/integrations/fintech/summaries/route.ts:45` vs `src/components/fintech/sync-status-pill.tsx:13-19,69` | API returns lowercase `"failed"\|"synced"`; pill indexes `STATE_CONFIG` with TitleCase keys → `cfg.icon` throws `TypeError`. | Normalize status casing in `SyncStatusPill` + share enum. |
| **P0-8** | CRM | Broken Retry | `src/components/fintech/financial-sync-tab.tsx:114-125` vs `src/app/api/workspaces/[tenantId]/integrations/fintech/retry/route.ts:9-11` | UI POSTs `{ eventId, idempotencyKey }`; route enforces `z.strictObject({ deliveryId })` → guaranteed `400`. | Align request payload to `{ deliveryId }` (or accept both in Zod schema). |
| **P0-9** | CRM | Incomplete DTO | `summaries/route.ts:50-56` vs `src/components/fintech/failure-recovery-dialog.tsx:15-27` | API omits 8 required `SyncFailureInfo` fields (`lastSuccessfulSyncAt`, `reason`, `suggestedAction`, etc.). | Return complete `SyncFailureInfo` DTO from `summaries/route.ts`. |
| **P0-10** | Fintech | Data Bug | `src/app/(app)/transfers/page.tsx:184,488-503` | Changing `currency` never resets `sourceWalletId`/`destWalletId`, submitting mismatched wallet; exponent hardcoded to `2`. | Reset wallet selections on currency change and derive exponent from `getCurrencyMeta()`. |
| **P0-11** | Fintech | DOM / Stuck UI | `src/components/ui/skeleton.tsx:96`, `transfers/page.tsx:372`, `ledger/page.tsx:322,363,409` | `TableRowsSkeleton` returns `<tbody>` and is nested *inside* `<tbody>`; `ledger` Accounts/Entries render skeleton forever when empty. | Return `<><tr>...</tr></>` (or unwrap outer `<tbody>`) and track explicit `loaded` state. |
| **P0-12** | Fintech | A11y Focus Bug | `src/components/ui/dialog.tsx:37,95`, `sheet.tsx:36,74` | Unmemoized context `value` in `useEffect([ctx])` steals focus back to first element on every re-render; `Sheet` lacks focus trap. | Memoize context value (or switch Fintech to Radix UI matching CRM). |
| **P0-13** | Fintech | UX / SoD | `src/app/(app)/approvals/page.tsx:58-59,260-329,442-502` | Approval review lacks counterparty/rail/journal legs, maker/checker IDs, `decisionNote`, and shows active Approve/Reject buttons to the maker. | Enrich approval DTO + UI and disable/badge self-approval when `makerUserId === user.id`. |
| **P0-14** | CRM | RBAC Lockout | `src/app/(app)/settings/audit/page.tsx:241-242`, `sidebar-rail.tsx:468-471` | `FINANCE` has `audit:read` in `permissions.ts:119` and API, but UI hard-blocks non-`OWNER\|ADMIN`. | Gate `/settings/audit` and sidebar link with `hasPermission(role, "audit:read")`. |
| **P0-15** | CRM | Bug / UX | `src/components/shell/command-palette.tsx:287-293` vs `activities/page.tsx:1047,2449` | `⌘K` "New Activity" navigates to `/activities?new=1`, which opens **New Task** instead of Log Activity. | Bind `?new=activity` to Log Activity modal and `?new=task` to New Task. |
| **P0-16** | Fintech | Compliance / Honesty | `src/app/(app)/page.tsx:136,157,175`, `onboarding/page.tsx:88`, `reconciliation/page.tsx:243` | Sparklines plot unsorted multi-currency balances/transfers instead of history; KYB allows `submitted → approved` with no doc/UBO checklist, rationale, or dual control for sanctions hits; Recon lacks exception detail drawer. | Remove/replace fake sparklines with real time-series buckets; enforce KYB `under_review` + checklist + rationale; add Recon Exception Drawer. |

*(Plus **P0 Deployment Blockers** for Cloudflare D1: **CRM** has 40 `db.transaction()` calls + `fintech-seam.ts:226` `BEGIN IMMEDIATE`; **both** repos need `@opennextjs/cloudflare`, real `database_id`, and removing hot-path static `node:sqlite`/`node:fs` imports.)*

---

## 3. High-Priority P1 Findings (Grouped)

### Security, Seam & Runtime
- **Missing CSRF / Origin enforcement:** `AutoApply/src/lib/csrf.ts:27` (`assertValidMutationRequest`) is called in **0** routes; Fintech lacks a CSRF/Origin check on mutating API routes.
- **Missing `X-Endpoint-Id` header on dispatch:** `Fintech/src/modules/webhooks-events/dispatcher.ts:80-87` omits `X-Endpoint-Id`, which both `/api/webhooks/crm` and `/api/webhooks/fintech` require.
- **Cross-version secret rotation broken:** Both webhook route handlers register only `signing_secret_key_version` in `keyProvider`, failing to decrypt `previous_secret_ciphertext` during the 24h overlap window.
- **`WEBHOOK_SIGNING_KEK` missing in CRM env:** Absent from `AutoApply/.env.local`, `.env.example`, and `src/lib/env.ts` — will 500 `/api/webhooks/fintech` once an endpoint exists.
- **Fintech prod fail-open defaults & missing CSP:** `env.ts:39-40` defaults `SANDBOX_MODE=true` and `MFA_ENFORCED=false` with no prod `superRefine`; no `proxy.ts` / HTML CSP in `next.config.ts`.
- **Silent failure masking in CRM sync:** `financial-sync-tab.tsx:64-67,146-158` hides sync UI on any fetch error and renders "No linked Fintech account" on 500s; `summaries/route.ts` ignores `?companyId=` and lets a single global `hasFailure` poison all items.
- **Fintech `handleRouteError` logs nothing on `500`:** Zero server stack trace emitted for the `?view=accounts` 500.
- **Unmapped DB trigger errors:** `classifyFintechDbError` misses `LEDGER_ACCOUNT_MISMATCH`, `LEDGER_JOURNAL_MISMATCH`, `SEAL_JOURNAL_MISMATCH`, and `REVERSAL_ORIGINAL_INVALID`.
- **Reconciliation blind spots:** `holdDrift` inner-joins active holds (misses non-zero `:held` with 0 active holds); L3 filters by `updated_at`, skips null refs, uses unguarded `BigInt()`; intra-run duplicate fingerprints abort the whole batch; L3 lacks a `SIMULATED` badge.
- **`node:crypto` & `process.env` portability:** 5 Fintech + 4 CRM `node:crypto` imports need Web Crypto; CRM has 6 `process.env.*` reads outside `env.ts`. Fintech `wrangler.jsonc` declares `crons`/`CRM_SERVICE` with zero `scheduled()` handler.

### UX, Visual Parity, Motion & A11y
- **Un-gated `VIEWER` mutation buttons (Fintech):** Overview, Transfers, and Approvals show mutation CTAs to `VIEWER` (all 403); `GET /approvals` requires `transfer:approve`, so `VIEWER` gets 403 loading `/approvals`.
- **Unscoped Account drawer data:** `accounts/page.tsx:160,171` loads workspace-wide `/transfers?limit=15` and `/audit?limit=10` instead of filtering to `selected.id`.
- **Dead deep-links:** `transfers/page.tsx` and `accounts/page.tsx` ignore `?new=1`, `?highlight=`, `?wallet=`; `command-palette.tsx` drops `results.wallets`.
- **Client-side filtering breaks pagination:** Fintech `transfers` search and `onboarding` status filter apply only to the current 25-row page; `accounts`, `reconciliation`, and `settings` outbox lack search/filter/pagination.
- **CRM daily rep friction:** Deal drawer lacks `ActivityTimeline`, quick-log, linked Contacts, and clickable Company link; snoozed tasks have no recovery tab/Unsnooze; `limit=100` caps dropdowns and Kanban.
- **Visual parity (`7.5 → 10/10`):** Fintech rail uses `"FT"`/`bg-surface`/bottom switcher vs CRM triangle SVG/`bg-muted`/top switcher; Fintech overlays lack `shadow-lg`/`md`/`xl` and exit keyframes; Fintech `PaginationBar` drops range readout, page-size selector, and `<nav>` landmark.
- **Motion layout-thrashing & blur:** CRM `app-shell.tsx:129` (`transition-[padding-left]`) and `sidebar-rail.tsx:505` (`transition-[width]`) run on layout thread; sticky `top-bar.tsx` and full-screen overlays use `backdrop-blur`.
- **A11y:** Clickable `<tr>` rows in Fintech lack keyboard handlers; custom `DropdownMenu` lacks Arrow/Home/End nav; `transfers`/`approvals` forms lack `htmlFor`/`id`; Fintech shell triggers missing `focus-visible:ring-2`; `toast.tsx:227` overflows 375px viewport by 16px.
- **QA Gaps:** `passWithNoTests: true` in `Fintech/vitest.config.ts`; zero Fintech Playwright E2E; `demo-crm-won` HTTP route untested; `?view=accounts|entries` untested; zero live cross-app round-trip test.

---

## 4. P2 Polish Backlog
- Strip literal markdown backticks (`` `tenant_transfer_limits` ``) in `Fintech/src/app/(app)/approvals/page.tsx:367`; switch limit inputs to decimal currency with formatted previews + daily utilization bar.
- Unify `max-w-[1600px]` + `text-xl` `<h1>` across all Fintech pages (match CRM).
- Fix Fintech `toast.tsx` untracked exit `setTimeout`, `durationMs === 0` progress bar guard, Undo/close sizing, and `w-[calc(100vw-2rem)]`.
- Add `mailto:`/`tel:` click-to-action links in CRM Leads/Contacts, Forgot Password link on `/login`, and CRM `layout.tsx` SSR theme cookie (eliminate dark-mode flash).
- Remove unused `pg`/`@types/pg` from `AutoApply/package.json` and fix CRM's `Weighted Forecast` delta badge (`kpi-strip.tsx:222`).
- Decide on `FINANCE` `csv:export` policy (currently `DENY` per `FD-005` — Controller persona recommends granting audited `ALL` export for close/reconciliation).
- Fix `AutoApply/src/components/data/responsive-data-view.tsx:66` React Compiler warning; add `env.ts` check for `WEBHOOK_SIGNING_KEK`; add skip-to-content link in both `app-shell.tsx`.
- Wire `ledger` journal detail drawer to show actual debit/credit entry lines and real seal status; add "already reversed" guard & approval-queued indicator.
- Resolve CRM governance completeness (`Ownership Transfer`, `Workspace Delete`, `Pipelines`, invite resend/email, actor names in Audit Log, deep-equality diffs, soft-deleted check in `countCustomFieldUsage`, `BEGIN IMMEDIATE` on last-owner lock).

---

## 5. Individual Subagent Highlights (All 18)

| # | Role | Key Highlight |
| :--- | :--- | :--- |
| 1 | **Persona — CRM Sales Rep** | Loves dup guards & 4-step Convert Lead; caught `⌘K` "New Activity" opening New Task, empty Deal drawer context, disappearing snoozed tasks, `limit=100` caps. |
| 2 | **Persona — CRM Owner/Admin** | Praises last-owner guard, SHA-256 invites, audit redaction; caught `FINANCE` locked out of `/settings/audit` UI & missing governance pages. |
| 3 | **Persona — Fintech Treasury Maker** | Loves `BigInt` decimal parsing & preserved `Idempotency-Key`; caught `ev.toStatus` crash, stale wallet on currency switch, dead `?new=1`/`?highlight=` links. |
| 4 | **Persona — Finance Controller** | Trusts `expectedPayloadHash` & zero-PII CRM summaries; flagged unreviewable approvals, silent sync outage masking, reversal ambiguity, and `FINANCE` CSV block. |
| 5 | **Persona — KYB/Compliance Officer** | Likes `SIMULATED` badges & atomic audit/outbox; flagged missing doc/UBO checklist, one-click KYB approval, unmarked L3 `SIMULATED` recon, missing exception evidence. |
| 6 | **Persona — Executive/Viewer** | Praises truthful CRM sparklines & per-currency bars; flagged fake Fintech sparklines, `VIEWER` 403 mutation CTAs, `GET /approvals` 403, `<button>` inside `<Link>`. |
| 7 | **UI — Visual Parity (`7.5/10`)** | Exact color/radius/button/searchbar match; flagged rail surface/brand/switcher drift, missing Fintech overlay shadows, exit keyframes, `JetBrains Mono` vs `Inter`-only. |
| 8 | **UI — Hierarchy & Density** | Praises CRM `PaginationBar` & Fintech locked-height grid; caught infinite `ledger` skeletons, unscoped drawer fetches, literal backticks in `approvals`. |
| 9 | **UI — A11y & Responsive** | **100% WCAG AA contrast pass** across both themes; caught `Dialog`/`Sheet` focus-steal bug, missing `Sheet` focus trap, keyboard-less `<tr>`s, 375px toast overflow. |
| 10 | **Motion — Compositor Perf** | Zero `transition-all` / zero `box-shadow` transitions; flagged CRM `transition-[padding-left]`/`[width]`, sticky `backdrop-blur`, Fintech missing exit keyframes. |
| 11 | **Motion — Choreography** | Praises CRM Undo/wizard slides & Fintech `CopyId`; caught nested `<tbody><tbody>`, zero Fintech exit animations, missing drawer spinners & timeline skeleton. |
| 12 | **Dev — Ledger & State Machine** | Verified DB immutability, seal, reversal & `±(2^53-1)` bounds; caught **P0 concurrent hold double-release/capture race**, `holdDrift` inner-join, L3 `updated_at`, unmapped trigger codes. |
| 13 | **Dev — Bridge, Contracts & DTOs** | Verified `12/12` SHA-256 contract mirror; caught **5 P0 crashes/400s** (`SyncStatusPill`, `retry`, `FailureRecoveryDialog`, `ev.toStatus`, `demo-crm-won`) + missing `X-Endpoint-Id`. |
| 14 | **Dev — AppSec Multi-Tenant** | Strong `404` anti-oracle, AAD SecretBox, HMAC, redactor; caught **P0 `auto_authorize` limit/approval bypass**, unverified `approve` metadata, unused CSRF, prod fail-open defaults. |
| 15 | **Dev — D1 Runtime Portability** | Fintech `DbBatchPort` is clean; flagged CRM's 40 `db.transaction()` + `BEGIN IMMEDIATE`, hot-path `node:sqlite`/`node:fs`, `node:crypto`, missing OpenNext & `scheduled()`. |
| 16 | **QA — Coverage & Edge Cases** | Strong ledger/parity/security tests; flagged `passWithNoTests: true`, zero Fintech Playwright E2E, untested `demo-crm-won` route & `?view=accounts|entries`, no live round-trip test. |
| 17 | **Live QA — AutoApply CRM (`:3010`)** | All HTTP/webhook/lint/typecheck/M4 tests passed cleanly; flagged missing `WEBHOOK_SIGNING_KEK` in `.env.local`/`.env.example` & key-rotation bug. |
| 18 | **Live QA — AutoApply Fintech (`:3011`)** | `health`, `login`, `307`, `401`, cross-tenant `404`, `VIEWER 403`, all 8 pages `200`; caught **P0 `500` on `GET .../ledger/journals?view=accounts`** (`a."type"` vs `a."account_type"`). |

---

## 6. Recommended 4-Wave Remediation Roadmap

1. **Wave 1 — Crash, Security & Ledger Hotfixes (Must-Do Now):**
   - Fix `ledger/journals?view=accounts` `a."account_type"` (`500`).
   - Fix `auto_authorize` policy/limit bypass + DB-verify `approval_requests` on `approve` + FK.
   - Add DB-level CAS guard against concurrent `releaseHold`/`captureHold` double-posts.
   - Fix the 5 P0 DTO/crash bugs (`ev.toStatus`, `demo-crm-won`, `SyncStatusPill`, `retry`, `FailureRecoveryDialog`) + add `X-Endpoint-Id` to `dispatcher.ts` + key-rotation overlap fix.
   - Wire `assertValidMutationRequest` CSRF/Origin checks on both repos' mutating routes + fail-closed `env.ts` in prod + `WEBHOOK_SIGNING_KEK` in CRM `env.ts`.
   - Fix `TableRowsSkeleton` nested `<tbody><tbody>` + `ledger` empty states + `transfers` currency/wallet reset + `handleRouteError` 500 logging.
2. **Wave 2 — UX, RBAC, A11y & Motion Parity (`7.5 → 9.5/10`):**
   - Replace Fintech custom `Dialog`/`Sheet`/`DropdownMenu` with Radix UI (fixes focus-steal, focus trap, Arrow nav, and exit keyframes in one shot!).
   - Gate `VIEWER` mutations across Overview/Transfers/Approvals + `makerUserId === user.id` self-approval disable + CRM `FINANCE` `/settings/audit` access.
   - Fix `⌘K` "New Activity" route, Snoozed tab, Deal drawer `ActivityTimeline`, fake Fintech sparklines, `CopyId` & `PaginationBar` parity, keyboard-accessible `<tr>`s, and 375px toast width.
   - Remove layout-thrashing CRM `transition-[padding-left]`/`[width]` and sticky `backdrop-blur`; align rail/topbar/shadow polish.
3. **Wave 3 — Live Local `:3000 ↔ :3001` Bridge & E2E Tests:**
   - Add idempotent local connect/seed script registering `:3000 ↔ :3001` `webhook_endpoints` + shared AES-256-GCM secret.
   - Write the live signed CRM → Fintech → CRM round-trip test + Fintech Playwright E2E smoke suite + `demo-crm-won` & `?view=accounts|entries` route tests; set `passWithNoTests: false`.
4. **Wave 4 — Cloudflare D1 Production Readiness & F4 Gate:**
   - Migrate CRM's 40 `db.transaction()` calls + `fintech-seam.ts` `BEGIN IMMEDIATE` to `DbBatchPort`.
   - Add `@opennextjs/cloudflare`, real `database_id`s, Web Crypto replacements, Fintech `scheduled()` outbox poller + `CRM_SERVICE` binding, and compliance upgrades (KYB doc/UBO checklist, dual control for sanctions hits, Recon Exception Drawer).
