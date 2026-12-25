# SPEC-UX-02 — Unified AutoApply CRM ↔ Fintech Portfolio UI Blueprint

| Metadata | Value |
|---|---|
| **Status** | Wave A Blueprint (Implementation-Ready for Wave B) |
| **Owner** | `fintech-security-ux` |
| **Decisions** | `D-008`, `D-011`, `FD-005`, `FD-006` |
| **Reference Repo** | `c:\Users\USER\Desktop\AutoApply` (`test` branch — 1:1 visual & interaction parity) |
| **Target Repo** | `c:\Users\USER\Desktop\Fintech` (eliminates ALL static template snapshots) |
| **Cross-Specs** | `SPEC-SEC-01`, `SPEC-SEC-02`, `SPEC-SEC-03`, `SPEC-UX-01`, `SPEC-CRM-M4-seam` |

> **Flagship Mandate:** Both **AutoApply CRM** and **AutoApply Fintech** MUST read as one cohesive product suite sharing the exact same **Light Matte (`:root` default)** + **Obsidian Fintech (`.dark`)** design language, shell geometry, motion feel, and keyboard ergonomics — while keeping **purpose-built domain pages** and **100% live DB-backed data** (zero hardcoded `KPI_CARDS`, `RECENT_ITEMS`, `SEEDED_*`, or `10000000-...-0001` tenant IDs).

---

## 1. Dependency Audit & Wave B Install Decision (`C:` Free Space Guard)

Inspected directly in `c:\Users\USER\Desktop\AutoApply\src\components\`:

| AutoApply Component | External Packages Used | Recommendation for Fintech Wave B |
|---|---|---|
| `ui/button.tsx`, `ui/badge.tsx` | None (`clsx` + `tailwind-merge` via `cn()`) | **Port 1:1 zero-dep** (`cn()` = 4-line `classes.filter(Boolean).join(" ")`) |
| `ui/toast.tsx` | None (pure React context + CSS keyframes) | **Port 1:1 zero-dep** (preserve `ToastUndoAction`, progress bar, `role="alert"/"status"`) |
| `dashboard/kpi-strip.tsx` | None (pure CSS + custom `SparklineSvg`) | **Port 1:1 zero-dep** (replaces hardcoded KPI cards) |
| `dashboard/stage-bar-chart.tsx` | None (pure CSS horizontal bars — **no `recharts`!**) | **Port pattern zero-dep** → `LiquidityBarChart` (`Available \| Held \| Total`) |
| `dashboard/triage-panel.tsx` | `@tanstack/react-query` | **Port pattern zero-dep** → `AttentionQueuePanel` (native `fetch` + explicit refresh/invalidation hook) |
| `data/pagination-bar.tsx` | `nuqs` | **Port pattern zero-dep** (cursor stack synced via `useSearchParams` + `history.replaceState`) |
| `ui/dialog.tsx`, `ui/sheet.tsx` | `@radix-ui/react-dialog` | **Port zero-dep accessible React 19 primitives** (portal, `role="dialog"`, `aria-modal`, focus trap + restore, `Esc` close, backdrop click) |
| `ui/dropdown-menu.tsx` | `@radix-ui/react-dropdown-menu` | **Port zero-dep accessible React 19 primitive** (portal/fixed anchor, click-outside, `ArrowUp`/`ArrowDown`/`Enter`/`Esc`) |
| `shell/command-palette.tsx` | `cmdk` + `@radix-ui/react-dialog` | **Port zero-dep `CommandPalette`** (`⌘K` / `Ctrl+K` listener, debounced `GET /api/workspaces/:tenantId/search?q=`, arrow-key selection, `Esc` close) |

**Explicit Decision (Wave B): Install `0` new npm packages.**
- Rationale: `C:` has `< 0.9 GB` free; installing `@tanstack/react-query` + `@radix-ui/*` + `cmdk` + `nuqs` bloats `node_modules` and `npm-cache`. AutoApply's visual craft comes from **its CSS tokens, matte 3-tier surfaces, hairline borders, `Inter` + `tabular-nums`, and interaction states** — **not** heavy libraries.
- *Escape hatch (Wave C, only if `C: > 2 GB` free and accessibility QA flags a custom focus bug):* optionally add `@radix-ui/react-dialog` + `@radix-ui/react-dropdown-menu` only (never `cmdk` or `recharts`).

---

## 2. Exact 1:1 Visual Token, Shell & Motion Parity

### 2.1 Shared Design Tokens (`globals.css` — Light Matte Default + Obsidian `.dark`)

| Layer | Light Matte (`:root`) | Obsidian Fintech (`.dark`) | Parity Note |
|---|---|---|---|
| Canvas | `--bg-canvas: #f7f8fa` | `#0b0c14` | Full-bleed `w-full`, `overflow-x-clip` |
| Muted / sunken | `--bg-muted: #f1f3f5` | `#10121c` | Segmented toggles, table headers, footer strips |
| Surface | `--bg-surface: #fcfcfd` | `#151824` | Rail, topbar, cards, drawers |
| Surface hover | `--bg-surface-hover: #f1f3f5` | `#1b1f30` | Row hover & interactive list items |
| Elevated | `--bg-elevated: #ffffff` | `#1b1f30` | Dialogs, dropdowns, popovers, toasts |
| Borders | `#e3e8ee` / `#cbd2dc` | `#1f2437` / `#2d344e` | `1px` structural hairlines — elevation without heavy drop shadows |
| Text | `#111318` / `#525a66` / `#5e6673` | `#f3f4f6` / `#9ca3af` / `#9198a4` | WCAG AA verified in both themes |
| Accent | `#2563eb` (`hover #1d4ed8`, `text #1d4ed8`) | `#4f46e5` (`hover #4338ca`, `text #818cf8`) | Subtle tint `0.08` light / `0.16` dark |
| Semantics | success `#166534`, warning `#92400e`, danger `#b91c1c` | `#4ade80`, `#fbbf24`, `#f87171` | Identical `--*-bg` translucent washes |
| Fonts | `Inter` (`--font-sans`) + `JetBrains Mono` (`--font-mono`) | Same | `tabular-nums` mandatory on **all** amounts, KPIs, timestamps, deltas, badge counts |

### 2.2 Shell Geometry (Exact Match to AutoApply `src/components/shell/`)

- **Fixed Left Navigation Rail (`SidebarRail`):**
  - Expanded `240px` (`md:w-[240px]`), collapsed `64px` (`md:w-16`), state persisted in `localStorage` key `fintech-rail-collapsed` via `useSyncExternalStore` (mirrors AutoApply `RAIL_STORAGE_KEY`).
  - Mobile (`< md`): slide-over left `Sheet` (`max-w-64`, `data-side="left"`).
  - **Top:** Brand mark (`FT` cobalt/indigo rounded square + `AutoApply Fintech`) + workspace switcher dropdown (calls `POST /api/workspaces/switch`, clears cached fetches, `router.refresh()`).
  - **3 Grouped Nav Sections (UPPERCASE `10px`, `tracking-[0.06em]`, `text-text-muted`):**
    1. `WORKSPACE`: `Overview` (`/`), `Approvals` (`/approvals` — badge strictly when `pendingApprovalsCount > 0`)
    2. `TREASURY`: `Accounts` (`/accounts`), `Transfers` (`/transfers`), `Ledger` (`/ledger`), `KYB` (`/onboarding`), `Reconciliation` (`/reconciliation` — badge when `openExceptionsCount > 0`)
    3. `ADMIN`: `Settings` (`/settings` — includes Static Limits, API Keys, Webhooks, Integrations, Audit tab or sub-routes)
  - **Strictly ZERO sign-out button inside the rail** (`D-008` / `FD-006`).
- **Sticky `56px` Top Bar (`TopBar`):**
  - Left: Mobile menu trigger (`< md`) + desktop rail collapse toggle (`PanelLeftClose`/`PanelLeftOpen`) + breadcrumb trail (`Overview`, `Accounts`, `Settings / Limits`).
  - Center/Right: **`⌘K` Search button** (opens `CommandPalette`), **Workspace Owner / Role pill** (e.g. `Acme Treasury · OWNER` with switcher dropdown), **Attention Bell popover** (previewing top 3 pending approvals + top 3 open recon exceptions + direct deep links), **Cross-app link `Open CRM ↗`** (env-validated `CRM_APP_URL`, zero tokens in query string), **Theme Toggle** (Sun/Moon persisting `ft_theme` cookie + `document.documentElement.classList`), **Avatar/Account dropdown** (user name/email, role, `Sign out` button strictly here!).
- **Main Content Area:** `p-4 md:p-6`, `min-w-0 flex-1 bg-canvas`, full-bleed `w-full` responsive grids (zero deadspace gutters).
- **Motion & CSS Class Parity:**
  - Port AutoApply's exact keyframe/animation tokens into `Fintech/src/app/globals.css`: `--ease-expo-out`, `--ease-exit`, `--ease-spring`, `--dur-press: 110ms`, `--dur-menu-in: 160ms`, `--dur-dialog-in: 220ms`, `--dur-sheet-in: 260ms`, `--dur-toast-in: 240ms`, plus `@media (prefers-reduced-motion: reduce)`.
  - Rename/alias utility classes (`aa-*` / `ft-*`) consistently — strictly compositor-only (`transform`, `opacity`, `clip-path`). No `box-shadow` transitions. Note: AutoApply's `app-shell.tsx` uses `transition-[padding-left]` for rail collapse; Fintech uses crisp instant/matching width switch (or GPU `transform` on mobile sheet) so table reflow stays snappy.
  - Zero raw `<script>` tags or `<Script strategy="beforeInteractive" />` in any TSX file.

---

## 3. Exact Layout & Live DB-Backed Contract for All 8 Fintech Pages

Every page uses real authenticated workspace context from `GET /api/workspaces` (zero hardcoded tenant UUIDs like `10000000-...-0001`!), redirects `401` → `/login`, renders matched-height skeleton loaders (`CLS = 0.00`), and provides actionable empty states with **1 primary CTA**.

| Route | Data Source (100% Live DB) | Page Structure (AutoApply Visual Parity) | Key Interactions & Safety Rules |
|---|---|---|---|
| **`/` Overview** | `GET /api/workspaces/:t/overview` | **Row 1:** Header + `Simulate CRM Won` button (sandbox-only, calls `POST .../webhooks/demo-crm-won`) + primary `New Transfer` CTA. **Row 2:** `KpiStrip` (4 cards, `tabular-nums`, info tooltip w/ formula, micro delta pill + `SparklineSvg`): `Available Liquidity`, `Active Holds / In-Flight`, `Pending Approvals`, `Recon & Seal Integrity`. **Row 3 (12-col: `lg:col-span-7` + `lg:col-span-5`):** Left = `LiquidityBarChart` (horizontal CSS bars per currency wallet, segmented toggle `Available \| Held \| Total`, closed/frozen footer strip); Right = `AttentionQueuePanel` (tabs `All \| Approvals \| Exceptions \| KYB`, compact priority rows linking straight to drawers). **Row 4:** Recent Transfers & Recent Sealed Journals compact tables. | Clicking `Simulate CRM Won` runs a real signed `crm.deal.closed_won` → account + KYB draft → refreshes KPIs & shows toast with deep link to CRM company/account! |
| **`/accounts`** | `GET /api/workspaces/:t/accounts`, `GET /api/workspaces/:t/wallets` | Header + `New Account` button; filter bar (`status`, `kycStatus`, search); `KpiStrip` (3 cards: Total Accounts, Active Wallets, CRM-Linked); responsive table (`36–44px` rows, sticky header) + right **`DetailDrawer`** (`Overview \| Wallets \| KYB \| CRM Sync \| Ledger`) showing paired `:available` / `:held` liability rows + `Open in CRM ↗` deep link. | `Create Account` & `Add Wallet` dialogs are non-optimistic, require `Idempotency-Key`, show inline field errors on `400`/`409`. |
| **`/transfers`** | `GET /api/workspaces/:t/transfers`, `POST .../transfers`, `POST .../transition` | Header + `New Transfer` CTA; faceted status chips (`All \| Draft \| Pending Approval \| Authorized \| Processing \| Settled \| Failed \| Cancelled`); table w/ `tabular-nums` amounts + state badge + `maker`; right **`DetailDrawer`** (`Summary \| Timeline \| Approval \| Ledger Legs`) with explicit transition buttons (`Initiate`, `Dispatch`, `Cancel`) gated by role & current state. | **STRICTLY NON-OPTIMISTIC:** generates 1 stable `Idempotency-Key` per modal open; on timeout/5xx preserves exact key for retry; never flips pill to `settled` before `2xx` + refetch. |
| **`/approvals`** | `GET /api/workspaces/:t/approvals?status=...`, `POST .../decision` | Header w/ `SoD CHECK Enforced` badge; status tabs (`Pending \| Approved \| Rejected \| Invalidated \| Expired`); queue cards/table showing `subjectType`, amount + currency, `makerUserId`, policy rule, **truncated + copyable SHA-256 `payloadHash`**, expiry countdown. | Deliberate **Confirm Decision Modal** (never 1-click approve!): displays full subject diff, warns `"Maker ≠ Checker required"`, sends `expectedPayloadHash`, blocks self-approval loudly (`403 SELF_APPROVAL_FORBIDDEN`). |
| **`/ledger`** | `GET /api/workspaces/:t/ledger/journals`, `POST .../reverse` | Header w/ `UPDATE/DELETE Blocked` badge; currency + journal-type filters + `PaginationBar`; dense table (`Journal ID` mono, `Type`, `Description`, `Debit`, `Credit`, `Seal` check, `Posted At`); right **`DetailDrawer`** listing exact `ledger_entries` legs + `Reverse Journal` button (`OWNER\|ADMIN\|FINANCE` only). | **Deliberate Reversal Confirmation Modal:** requires reason (`>= 10 chars`), explains compensating journal creates a `ledger_reversal` approval request (never mutates original row). |
| **`/onboarding`** | `GET /api/workspaces/:t/kyb`, `POST .../kyb`, `PATCH .../kyb/:id` | Header + `New KYB Case` button; status filter chips (`All \| Draft \| Submitted \| Under Review \| Action Required \| Approved \| Rejected`); table showing entity name, country, tier, provider ref, CRM link indicator; right **`DetailDrawer`** w/ `COMPLIANCE\|OWNER\|ADMIN` transition controls (sandbox mock approve/request-info/reject markers clearly labeled). | Zero plaintext tax IDs or beneficial owner docs rendered in DOM or stored in CRM. |
| **`/reconciliation`** | `GET /api/workspaces/:t/reconciliation/{runs,exceptions}`, `POST .../runs`, `POST .../resolve` | Header + `Run Reconciliation` CTA; 3-card level health strip (`L1 Internal Integrity`, `L2 Projection vs Entries`, `L3 Settlement Port [Mock]`); filterable exceptions table (`status`, `severity`, `level`, SHA-256 fingerprint mono); right **`DetailDrawer`** with manual `Resolve` / `Ignore` form (`note >= 10 chars`). | Never auto-mutates ledger; shows explicit `"Manual reversal required for balance drift"` helper link to `/ledger`. |
| **`/settings`** | `GET/PUT .../limits`, `GET .../audit`, `GET .../webhooks/{endpoints,outbox}` | Tabbed settings matching AutoApply `/settings`: `General & Theme` (Light Matte / Obsidian `.dark`), `Transfer Limits` (`USD/EUR/GBP/JPY/KWD`, `PUT` w/ `OWNER\|ADMIN` guard), `Webhooks & Outbox` (endpoint prefix, 6-state Sync pill, DLQ table + **Retry preserving original `event_id`/`Idempotency-Key`**), `API Keys` (prefix-only `aa_int_*`, scope pills, create-once reveal modal w/ acknowledgement checkbox), `Audit Log` (cursor-paginated redacted feed). | Zero plaintext `whsec_*` or `aa_int_*` returned by `GET`. |

---

## 4. End-to-End Interactive CRM ↔ Fintech Portfolio Flow

1. **Dual-App Visual Parity Check:** Open CRM (`:3000`, Light Matte) and Fintech (`:3001`, Light Matte) side by side — identical `#f7f8fa`/`#fcfcfd`/`#e3e8ee`/`#2563eb` surfaces, rail width, `56px` topbar, `⌘K`, and typography. Toggle **Obsidian `.dark`** in both → identical `#0b0c14`/`#151824`/`#4f46e5`.
2. **Deal-to-Account Demo (`demo-crm-won`):** From Fintech `/` (or CRM Deals drawer), click **`Simulate CRM Won`** → sends signed `crm.deal.closed_won` through `crm-sync-bridge` → atomically creates draft business account + wallet + pending KYB case + outbox event → KPI strip & `AttentionQueuePanel` update live (no page reload).
3. **KYB Approval → Sync Back:** Open `/onboarding`, transition case to `approved` (`COMPLIANCE`/`OWNER`) → emits `fintech.kyc.status_changed` outbox event → account auto-activates → CRM `Financial Sync` tab reflects updated status/tier (`Open in Fintech Ledger ↗` opaque UUID deep link).
4. **Maker-Checker Transfer Lifecycle:** Log in as `finance@acme.test`, create `$15,000.00` payout on `/transfers` (`> $10,000` threshold) → state lands cleanly in `pending_approval` (zero fake balance drop). Attempt self-approve → loudly blocked (`403`). Sign in as `checker@acme.test`, open `/approvals`, confirm modal verifying `payloadHash` → transitions to `authorized` (hold created!) → dispatch/settle → balance moves cleanly with sealed journal visible on `/ledger`.
5. **Failure-Recovery Loop:** Trigger/simulate webhook delivery failure → CRM `SyncStatusPill` shows `Failed` + raises `Attention` bell alert for `OWNER|ADMIN|FINANCE` → click pill → `FailureRecoveryDialog` displays exact original `Idempotency-Key` / `X-Webhook-Id` → click **Retry failed event** (preserves key, non-optimistic spinner until `2xx`).

---

## 5. Exact Old Template File Deletion List (Wave B Cleanup)

Delete/replace these Wave 3 static Fintech UI files when landing Wave B:

| File to Delete / Replace | Reason |
|---|---|
| `c:\Users\USER\Desktop\Fintech\src\components\app-shell.tsx` | Replace with `src/components/shell/app-shell.tsx` (`240px`/`64px`, `useSyncExternalStore` rail, `⌘K` host) |
| `c:\Users\USER\Desktop\Fintech\src\components\sidebar.tsx` | Replace with `src/components/shell/sidebar-rail.tsx` (3 grouped sections, workspace switcher dropdown, live badge counts) |
| `c:\Users\USER\Desktop\Fintech\src\components\topbar.tsx` | Replace with `src/components/shell/top-bar.tsx` (breadcrumbs, `⌘K` trigger, Attention bell popover, `Open CRM ↗`, avatar menu w/ sign-out) |
| `c:\Users\USER\Desktop\Fintech\src\components\status-badge.tsx` | Replace with `src/components/ui/badge.tsx` (exact AutoApply `Badge` variants + `toneForStatus` helper) |
| `c:\Users\USER\Desktop\Fintech\src\components\toast-region.tsx` | Replace with `src/components/ui/toast.tsx` (exact AutoApply toast w/ Undo action + progress bar + `role="alert"/"status"`) |
| Static arrays inside `src/app/(app)/{page,accounts,ledger,transfers,approvals,onboarding,reconciliation,settings}/page.tsx` | Replace every hardcoded `KPI_CARDS`, `RECENT_ITEMS`, `SEEDED_*`, `INITIAL_QUEUE`, `JOURNALS`, `KYB_CASES`, `LIMITS`, and `10000000-...-0001` with live DB-backed fetches |

*Keep unchanged:* `src/components/theme-provider.tsx` (already uses `useSyncExternalStore`, zero `<script>`/`beforeInteractive`), `src/app/layout.tsx`, and `src/app/(auth)/login/page.tsx` (executive login, zero theme toggle).

---

## 6. Wave B Binary Verification Gates

| Gate ID | Assertion (Pass/Fail) |
|---|---|
| `UX02-G1` | Zero hardcoded mock arrays (`KPI_CARDS`, `SEEDED_`, `INITIAL_QUEUE`) or hardcoded tenant UUID (`10000000-...-0001`) remain under `Fintech/src/app/(app)/`. |
| `UX02-G2` | Zero new npm packages added to `Fintech/package.json`; `C:` free space stays `>= 0.75 GB`. |
| `UX02-G3` | `⌘K` opens `CommandPalette`, live-searches `/api/workspaces/:tenantId/search?q=`, navigates via arrow+Enter, closes on `Esc`. |
| `UX02-G4` | Sidebar contains `0` sign-out buttons; sign-out, theme toggle, and `Open CRM ↗` live strictly in `TopBar`; `Rail` persists collapse state across reload. |
| `UX02-G5` | Every financial mutation (`New Transfer`, `Approve/Reject`, `Reverse Journal`, `Retry Webhook`) is strictly non-optimistic, shows deterministic pending state, and preserves `Idempotency-Key` on timeout. |
| `UX02-G6` | `eslint` (`0` errors/warnings), `tsc --noEmit` (`0` errors), `next build` (`exit 0`), `0` raw `<script>`/`beforeInteractive`, `0` hardcoded `#hex` outside `globals.css`, `0` animated `box-shadow`/`width`/`height`. |
| `UX02-G7` | Side-by-side Playwright/visual check on Light Matte & Obsidian `.dark` at `1440×900` and `390×844` confirms 1:1 token parity, zero horizontal overflow, `tabular-nums`, and `>= 44px` mobile touch targets. |
