# architecture.md — AutoApply Fintech (`F0–F3` Sandbox Architecture)

> Historical record dated `2026-12-25`. Update with new dated sections instead of rewriting prior entries.

## 1. Runtime & Repository Topology (`2026-12-25`)
- **Repository:** `c:\Users\USER\Desktop\Fintech` (independent companion repo to AutoApply CRM `c:\Users\USER\Desktop\AutoApply` on branch `test`).
- **Runtime:** Single Cloudflare Worker + Cloudflare D1 modular monolith (`next@16.5.3`, `react@19.3.1`, `tailwindcss@4.3.5`, `drizzle-orm@0.45.4`, `better-auth@1.7.32`, `zod@4.6.7`).
- **Local Parity:** Node `24.13.0` built-in `node:sqlite` via `DbBatchPort` (`src/db/adapters/node-sqlite.ts`), tested against both `node-sqlite` and `d1-strict-sim` (`tests/parity/d1-parity.parity.test.ts`), with an optional `FINTECH_PARITY_MINIFLARE=1` hook for CI.

## 2. Strict One-Way 12-Module DAG (`src/modules/<id>/index.ts`)
1. `core-runtime` (`F0`) — env validation, errors, logger, correlation, pagination, HTTP helpers, cycle-free `buildOutboxEnqueueStatements()`.
2. `auth-rbac` (`F0`) — independent Better Auth + `two-factor`, 7 roles, `requireRecentAuth(300)`, `aa_int_` scoped API keys, `404` cross-tenant / `403` in-tenant.
3. `audit-compliance` (`F0`) — append-only `audit_logs` (DB immutability triggers), PII/secret redactor, cursor feed.
4. `idempotency` (`F0`) — canonical JSON SHA-256 request hash, atomic reserve/replay/`409` conflict guard.
5. `accounts-wallets` (`F1`) — business accounts & `USD`/`EUR`/`GBP` wallets; seeds paired `:available`/`:held` ledger accounts + companion `ledger_account_balances` rows in one `db.batch()`.
6. `double-entry-ledger` (`F1`) — immutable `ledger_journals`/`ledger_entries`, `ledger_journal_seals` zero-sum batch trigger, `ledger_holds`, compensating reversals (`reverses_journal_id UNIQUE`).
7. `kyc-kyb-onboarding` (`F2`) — case management via `KybProvider` (`MockKybProvider`), auto-activation on approval, outbox emission.
8. `transfers-payouts` (`F2`) — expanded state machine (`draft → initiated → pending_approval → authorized → processing → settled | failed | cancellation_pending → cancelled`), CAS `UPDATE` + `transfer_events` unique guard, out-of-tx `PayoutProvider` dispatch.
9. `risk-and-approvals` (`F2`) — `FlatLimitApprovalPolicy` + F4 `ApprovalPolicy` DI hook, `tenant_transfer_limits`, `approval_requests` (`checker_user_id <> maker_user_id`, SHA-256 `payloadHash` invalidation on edit).
10. `reconciliation-audit` (`F3`) — L1 internal ledger integrity, L2 projection/hold checks, L3 `SettlementSource` port (mocked), `reconciliation_runs`/`reconciliation_exceptions` (never auto-mutates ledger).
11. `webhooks-events` (`F3`) — transactional outbox dispatcher w/ backoff + DLQ + idempotency-preserving manual retry, 7-step raw-body inbound HMAC verifier, `inbox_events` dedupe, monotonic `sync_aggregate_cursors`.
12. `crm-sync-bridge` (`F3`) — anti-corruption layer mapping `crm.deal.closed_won` → draft business account + wallet + pending KYB case; emits `fintech.*` events matching `contracts/v1/`.

## 3. Automated Guardrails ("Pit of Success")
- `eslint.config.mjs`: bans `.transaction()`, raw `BEGIN IMMEDIATE`/`SAVEPOINT` outside `src/db/adapters/node-sqlite.ts`, direct `process.env.*` outside `src/lib/env.ts`, raw `<script>`/`beforeInteractive`, `parseFloat`/`.toFixed` in financial modules, and non-barrel cross-module imports.
- `scripts/verify-contracts.mjs`: validates `contracts/v1/` Zod → JSON Schema + `manifest.sha256` (mirrored into `AutoApply/tests/contract/fintech-v1/`).
- DB `CHECK` constraints bound all integer money columns to `±9007199254740991` (`Number.MAX_SAFE_INTEGER`), paired with `Money` (`bigint`) domain VO + `toSafeDbInt`/`fromDbInt` codecs.

## 4. Milestone Status (`2026-12-25`)
- **F0–F3 (Sandbox):** Implemented and verified (`90/90` tests green in Fintech; `96/96` unit+integration+contract tests green in AutoApply CRM on `test`).
- **F4 (Live-Money Release Gate):** Intentionally blocked until real KYB/payout provider contracts, legal/compliance/PCI sign-off, external IdP SSO, mandatory MFA enforcement, KMS rotation, FX clearing, L3 real settlement parsers, and DR restore drills are approved.
