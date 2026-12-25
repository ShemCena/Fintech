# SPEC-UX-01 — Shared Design Tokens, Motion Budgets, Honest 6-State Sync UI & Non-Optimistic Rules

| Metadata | Value |
|---|---|
| **Status** | Phase 1 Technical Specification (Implementation-Ready) |
| **Owner** | `fintech-security-ux` |
| **Decisions** | `FD-005`, `FD-006` (aligned with CRM `D-008`) |
| **Scope** | Sandbox F0–F3 Visual Parity + Cross-App Interactive UX |
| **Cross-Specs** | `SPEC-SEC-01-auth-rbac-mfa.md`, `SPEC-CRM-M4-seam.md`, `SPEC-F2-transfer-state-machine.md` |

> **Hard Frontend Guards:** Zero raw `<script>` tags or `<Script strategy="beforeInteractive" />` in React 19 / Next.js 16 JSX (enforced by ESLint `no-restricted-syntax`). Zero hardcoded hex colors in components. Light Matte (`:root`) is the default theme; Obsidian Fintech (`.dark`) is the toggle alternate.

---

## 1. Shared Design Token Parity (AutoApply CRM ↔ Fintech)

Copy verbatim into Fintech `src/app/globals.css` (single visual identity; **distinct** purpose-built financial-ops layout — ledger/accounts/approvals/recon rail, NOT a cloned CRM kanban board):

### 1.1 Surface, Border, Text & Semantic Tokens

| Token | Light Matte (`:root` Default) | Obsidian Fintech (`.dark`) | Usage |
|---|---|---|---|
| `--bg-canvas` | `#f7f8fa` | `#0b0c14` | Primary page canvas |
| `--bg-muted` | `#f1f3f5` | `#10121c` | Secondary rails / sunken panels |
| `--bg-surface` | `#fcfcfd` | `#151824` | Cards, tables, drawers |
| `--bg-surface-hover` | `#f1f3f5` | `#1b1f30` | Row/item hover tier |
| `--bg-elevated` | `#ffffff` | `#1b1f30` | Dialogs, popovers, dropdowns |
| `--border-subtle` | `#e3e8ee` | `#1f2437` | `1px` structural hairlines |
| `--border-strong` | `#cbd2dc` | `#2d344e` | Focus/interactive card borders |
| `--text-primary` | `#111318` | `#f3f4f6` | Headings, balances, primary copy |
| `--text-secondary` | `#525a66` | `#9ca3af` | Table headers, labels |
| `--text-muted` | `#5e6673` | `#9198a4` | Timestamps, helper text |
| `--accent-primary` | `#2563eb` | `#4f46e5` | Primary CTA, active rail marker |
| `--accent-primary-hover` | `#1d4ed8` | `#4338ca` | CTA hover |
| `--accent-text` | `#1d4ed8` | `#818cf8` | Links, inline accent text |
| `--accent-subtle` | `rgba(37,99,235,0.08)` | `rgba(79,70,229,0.16)` | Selected tint / `Connected` pill |
| `--success-bg` / `--success-text` | `rgba(22,163,74,0.1)` / `#166534` | `rgba(74,222,128,0.12)` / `#4ade80` | `Synced`, `settled`, `approved` |
| `--warning-bg` / `--warning-text` | `rgba(217,119,6,0.12)` / `#92400e` | `rgba(251,191,36,0.12)` / `#fbbf24` | `Delayed`, `pending_approval`, `hold` |
| `--danger-bg` / `--danger-text` | `rgba(220,38,38,0.1)` / `#b91c1c` | `rgba(248,113,113,0.12)` / `#f87171` | `Failed`, `rejected`, `discrepancy` |

### 1.2 Typography & Layout Tokens

- **Add `--font-mono`** to `@theme inline` in **both** CRM and Fintech:
  `--font-mono: var(--font-jetbrains-mono), ui-monospace, SFMono-Regular, Menlo, monospace;`
- Use `--font-mono` for: ledger journal/entry IDs, `Idempotency-Key`, `X-Webhook-Id`, `correlationId`, `keyPrefix` / `secretPrefix`, and SHA-256 `payloadHash` prefixes.
- Mandate **`font-variant-numeric: tabular-nums`** on EVERY balance, amount, KPI figure, delta, rate, timestamp, and retry counter (prevents horizontal jitter on live updates).
- Shell parity (`D-008` / `FD-006`): fixed collapsible sidebar `240px` / `64px` (`scrollbar-gutter: stable`, **zero sign-out button inside sidebar** — keep account/theme/sign-out in top-right menu), `56px` top bar, full-bleed `w-full` canvas, `4px` spacing grid, `36–44px` dense desktop table rows, `>=44px` mobile touch targets.
- **Theme initialization:** Server reads `theme` cookie (`system | light | dark`) and sets `.dark` class on `<html>` during SSR (zero flash, zero raw `<script>` / `beforeInteractive`). Client toggle persists cookie (`SameSite=Lax; Path=/`) + updates `document.documentElement.classList`.

---

## 2. Motion Budgets & Compositor-Only Contract (`FD-006`)

Replace any device-dependent "60/120 FPS" promise with **measurable engineering budgets**:

- **Compositor-only properties:** Animate **strictly** `transform`, `opacity`, and `clip-path`. **Forbidden** to animate/transition: `width`, `height`, `top`, `left`, `right`, `bottom`, `margin`, `padding`, `filter`, or `box-shadow`.
- **Required patch in AutoApply CRM `src/app/globals.css` (lines 539–547):**
  `.aa-card-interactive` currently has `transition-property: transform, border-color, box-shadow;`. Change to `transition-property: transform, border-color, opacity;` (apply any subtle shadow statically or via an `::after` pseudo-element fading `opacity` only) and carry the fixed version into Fintech.
- **Curves:**
  - Entrance: `--ease-expo-out: cubic-bezier(0.19, 1, 0.22, 1)`
  - Exit: `--ease-exit: cubic-bezier(0.22, 1, 0.36, 1)`
  - Subtle icon pop: `--ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1)`
- **Hard duration & stagger budgets:**
  - Press / chip / tab: `<= 110ms`
  - Dropdown / popover in/out: `<= 160ms` / `<= 110ms`
  - Dialog in/out: `<= 220ms` / `<= 160ms`
  - Drawer / Sheet in/out: `<= 260ms` / `<= 190ms`
  - Toast in/out: `<= 240ms` / `<= 170ms`
  - KPI entrance stagger: max `6` elements, `35ms` step (`<= 210ms` total spread)
  - Simultaneous animated elements budget: no full-table row entrance animations beyond `20` visible rows.
- **Reduced motion:** Global `@media (prefers-reduced-motion: reduce)` collapses all animation/transition durations to `0.01ms`, disables hover lift (`transform: none`), pauses progress bars, and disables continuous `Syncing` opacity pulses (replaces with static dot + label).

---

## 3. CRM Read-Only `Financial Sync` Tab & Honest 6-State Indicator (`FD-005`)

### 3.1 Visibility Gate (`D-008` + `FD-005`)
- **Hidden when unconfigured:** If workspace has zero active/configured Fintech integration row, render **no** sync pill on Company/Deal headers or rows. Only `Settings -> Integrations` shows the `Connect Fintech` empty state with 1 primary CTA.
- **RBAC gate:** Tab and server loader gated to `OWNER | ADMIN | FINANCE` via `hasPermission(role, "financial_sync:read")`. Server returns `403` to `MANAGER | REP | VIEWER | INTEGRATION`.
- **Read-only projection (`external_account_summaries`):** Displays account status, KYC tier/status, masked rail label (e.g. `ACH ••4821`), settled volume aggregate (`tabular-nums` + ISO currency), milestone badges, last-synced timestamp, and deep link `Open in Fintech Ledger` (`SPEC-SEC-01` §6). Zero PAN/CVV/bank/tax/document data.

### 3.2 Honest 6-State Sync Pill Contract

Status is **strictly server-derived** from `external_account_summaries`, `outbox_events`, and `webhook_deliveries` — never faked green on the client:

| State | Server Derivation Rule | Visual Token Pair | Interactive Behavior |
|---|---|---|---|
| `Connected` | Active key/endpoint exists, `0` failed, `0` in-flight, `0` events delivered yet | `--accent-subtle` / `--accent-text` | Non-alert status tooltip (`Awaiting first event`) |
| `Syncing` | `>= 1` `outbox_events` / delivery in `pending` or `in_flight` `< SLA_DELAY_MS` | `--accent-subtle` / `--accent-text` + subtle opacity pulse (static under reduced-motion) | Shows count (`Syncing 2 events`) |
| `Synced` | `0` failed, `0` delayed, last `2xx` acked event within SLA (`<= 5 min` lag on pending queue) | `--success-bg` / `--success-text` | Relative timestamp (`Synced 1m ago`) |
| `Delayed` | Queue lag `> 5 min` OR retry attempt `1..4` in backoff | `--warning-bg` / `--warning-text` | Opens Failure-Recovery Dialog (backoff ETA) |
| `Failed` | Retries exhausted (`DLQ`) OR non-retryable `4xx`/signature error | `--danger-bg` / `--danger-text` | Opens Failure-Recovery Dialog + **raises CRM `Attention` item for `OWNER\|ADMIN\|FINANCE`** |
| `Disconnected` | API key revoked, endpoint manually disabled, or missing KEK config | `--bg-muted` / `--text-muted` | Shows `Reconnect` CTA (`integration:manage`) |

### 3.3 Failure-Recovery Dialog (Keyboard-Accessible Radix Dialog)

- Triggered by clicking `Delayed` or `Failed` pill (or from the CRM `Attention` bell item).
- Displays (all sanitized via `redactor.ts`, monospace `tabular-nums`):
  - Event type & aggregate version (e.g. `fintech.kyc.status_changed · v4`)
  - **Original `Idempotency-Key` / `X-Webhook-Id`** (explicitly labeled `"Preserved on retry"`)
  - `correlationId` (1-click copy)
  - Sanitized error code (`WEBHOOK_SIGNATURE_INVALID`, `TIMEOUT_5000MS`, `UPSTREAM_503`)
  - Attempts (`5 / 5`), last attempt timestamp, next retry ETA (if `Delayed`)
- Actions (gated by `financial_sync:retry` / `integration:manage`):
  1. **Retry failed event** → `POST /api/workspaces/:tenantId/financial-sync/events/:eventId/retry` (**STRICTLY preserves original `X-Webhook-Id` and `Idempotency-Key`**; button shows deterministic pending spinner and disables until `2xx/4xx`).
  2. **Rotate secret / key** → navigates to `Settings -> Integrations` (`OWNER|ADMIN` only; hidden for `FINANCE`).
  3. **Dismiss / Acknowledge Attention item** (does not flip `Failed` pill to `Synced` — pill stays honestly `Failed` until delivery succeeds!).

---

## 4. Optimistic vs. Non-Optimistic Pending UI Rules

| Action Category | Examples | UI Rule |
|---|---|---|
| **CRM non-financial metadata** | Notes, tags, snooze, non-monetary deal stage moves, saved-view filters | **Optimistic allowed:** `.aa-row-optimistic` (`opacity: 0.72`), rollback loudly on error with inline field error + bottom-right Toast + Undo. |
| **Fintech ledger, balances, approvals, transfers** | Create/initiate/approve/cancel transfer, post adjustment, reverse journal, limit edit | **STRICTLY NON-OPTIMISTIC:** Never increment/decrement displayed balance or flip pill to `settled`/`approved` before `2xx` commit + query refetch. Button disables immediately with deterministic pending label (`Submitting…`, `Authorizing…`), bound to a stable `Idempotency-Key` generated when opening the confirm sheet (preventing double-click duplicates!). |
| **Cross-app sync & security mutations** | Manual sync retry, Closed-Won onboarding trigger, API key create/revoke, webhook secret rotate | **STRICTLY NON-OPTIMISTIC:** Show pending state until server confirms; key/secret creation displays plaintext **once** inside a dedicated reveal modal with copy button + `"I have stored this secret"` acknowledgement checkbox. |

- **Double-submit guard:** Client generates one `crypto.randomUUID()` `Idempotency-Key` per submission intent (regenerated only after terminal success or user edits the form). On ambiguous network timeout, **Retry reuses that exact `Idempotency-Key`**.

---

## 5. Binary Verification Gates (Playwright + Static Checks)

| Gate ID | Assertion (Pass/Fail) |
|---|---|
| `UX01-G1` | ESLint / grep scan across Fintech `src/**/*.{tsx,jsx,css}`: `0` raw `<script>` / `beforeInteractive`, `0` hardcoded `#hex` outside `globals.css`, `0` `transition`/`animation` referencing `width`, `height`, `top`, `left`, or `box-shadow` (including CRM `.aa-card-interactive` fix). |
| `UX01-G2` | Playwright contrast check on both **Light Matte** (`:root`) and **Obsidian Fintech** (`.dark`): all text, pills, badges, and buttons meet WCAG AA (`>= 4.5:1` body, `>= 3:1` large/UI). Zero theme flash on SSR reload. |
| `UX01-G3` | Every monetary cell, KPI, ledger amount, delta, and timestamp asserts computed `font-variant-numeric: tabular-nums`; journal/key/webhook IDs use `--font-mono`. |
| `UX01-G4` | `@media (prefers-reduced-motion: reduce)` emulation verifies animation/transition durations `<= 0.01ms`, zero hover lift, static `Syncing` dot. |
| `UX01-G5` | Unconfigured CRM workspace renders **`0`** Fintech sync badges on Company/Deal drawers; configured workspace accurately renders all 6 states (`Connected`, `Syncing`, `Synced`, `Delayed`, `Failed`, `Disconnected`) from mocked server states. |
| `UX01-G6` | Clicking **Retry failed event** in Failure-Recovery dialog sends **exact same** `X-Webhook-Id` / `Idempotency-Key` and never flips `Failed` → `Synced` before `2xx`; acknowledging Attention item leaves pill `Failed`. |
| `UX01-G7` | Double-clicking transfer `Submit` or `Approve` sends `<= 1` active request (or identical `Idempotency-Key`), and displayed balance does **not** change prior to `2xx` + refetch. |
| `UX01-G8` | Desktop (`1440×900`) & mobile (`390×844`) Playwright snapshots: zero horizontal overflow, sidebar contains `0` sign-out buttons, mobile interactive targets `>= 44px`. |
