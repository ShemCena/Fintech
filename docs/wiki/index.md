# Fintech Wiki — Index

> Durable, dated engineering history for **AutoApply Fintech** (`c:\Users\USER\Desktop\Fintech`), synced with Graphify Vault (`C:\Users\USER\Desktop\Graphify`). Write history, not ambiguous present: date every claim and cite commit SHAs.

## Decisions & Governance
- [decisions.md](decisions.md) — Dated architecture, security, ledger, and CRM-integration baseline decisions (`FD-001`–`FD-006`, `2026-12-25`).
- [architecture.md](architecture.md) — Dated `2026-12-25` record of the 12-module one-way DAG, D1 `batch()`-only port, automated guards, F0–F3 status, and F4 live-money gate.
- [CRM_FINTECH_18_AGENT_AUDIT_REPORT.md](../CRM_FINTECH_18_AGENT_AUDIT_REPORT.md) — `2026-12-26` 18-agent user testing, UI/motion, security, ledger, D1 portability & live QA audit (`16` P0s, roadmap).

## Phase 1 Technical Specifications (`docs/specs/` — authored `2026-12-25`)
### Architecture, Contracts & CRM Seam (`@fintech-architect`)
- [SPEC-F0-topology-and-contracts.md](../specs/SPEC-F0-topology-and-contracts.md) — Repo layout, 12-module one-way DAG, `contracts/v1/` Zod + JSON Schema + CI drift gate (`T-TOP-01`..`T-TOP-07`).
- [SPEC-F0-integration-events.md](../specs/SPEC-F0-integration-events.md) — `IntegrationEvent<T>` envelope, `outbox_events` / `inbox_events`, monotonic `aggregate_version` ordering, Cron dispatcher + DLQ (`T-EVT-01`..`T-EVT-10`).
- [SPEC-F0-providers-and-approvals.md](../specs/SPEC-F0-providers-and-approvals.md) — `KybProvider` & `PayoutProvider` ports, deterministic mock fault injection, `tenant_transfer_limits`, lean maker-checker contract (`T-PRV-01`..`T-PRV-09`).
- [SPEC-CRM-M4-seam.md](../specs/SPEC-CRM-M4-seam.md) — AutoApply CRM additive migration (`0004_fintech_seam.sql`), `external_account_summaries`, encrypted outbound `signing_secret_ciphertext`, `/integrations/*` routes (`T-CRM-01`..`T-CRM-10`).

### Ledger, Money, Transfers, Reconciliation & D1 Parity (`@fintech-ledger-qa`)
- [SPEC-F0-d1-parity-harness.md](../specs/SPEC-F0-d1-parity-harness.md) — `DbBatchPort`, ESLint ban on `db.transaction()`, dual-driver Vitest matrix (`node:sqlite` + Miniflare D1), tests `P1`–`P7` (gates `H1`–`H4`).
- [SPEC-F1-money-and-d1-codecs.md](../specs/SPEC-F1-money-and-d1-codecs.md) — Static ISO 4217 table (`USD/EUR/GBP/JPY/KWD`), pure `bigint` `Money` VO, `toSafeDbInt`/`fromDbInt`, string-only DTOs, F4 `FxConverterPort` (gates `M1`–`M5`).
- [SPEC-F1-ledger-schema-and-invariants.md](../specs/SPEC-F1-ledger-schema-and-invariants.md) — Drizzle DDL (`ledger_accounts`, `ledger_journals`, `ledger_entries`, `ledger_journal_seals`, `ledger_account_balances`, `ledger_holds`), immutability/zero-sum/reversal triggers (gates `L1`–`L5`).
- [SPEC-F2-transfer-state-machine.md](../specs/SPEC-F2-transfer-state-machine.md) — Expanded `draft..cancellation_pending->cancelled` matrix separating auth vs. settlement, `transfer_events` CAS unique guard, `payloadHash` invalidation (gates `T1`–`T7`).
- [SPEC-F3-reconciliation-spec.md](../specs/SPEC-F3-reconciliation-spec.md) — L1/L2 SQL invariant queries, mocked L3 `SettlementSource` port, `reconciliation_runs` / `reconciliation_exceptions`, manual resolution workflow (gates `R1`–`R6`).

### Security, Identity, Maker-Checker & UX (`@fintech-security-ux`)
- [SPEC-SEC-01-auth-rbac-mfa.md](../specs/SPEC-SEC-01-auth-rbac-mfa.md) — Independent Better Auth sessions + `two-factor`, 7-role Fintech RBAC, CRM `FINANCE` (`csv:export: DENY`, Attention alerts), `aa_int_` API keys, CSP/HSTS (`SEC01-T1`..`T7`).
- [SPEC-SEC-02-crypto-egress-redaction.md](../specs/SPEC-SEC-02-crypto-egress-redaction.md) — Web Crypto AES-256-GCM `secret-box.ts`, 7-step raw-body HMAC verify, Worker Service Binding / origin allowlist + Node IP-pinning, extended redactor (`SEC02-T1`..`T8`).
- [SPEC-SEC-03-maker-checker-hook.md](../specs/SPEC-SEC-03-maker-checker-hook.md) — `approval_requests` DDL, canonical SHA-256 `payloadHash` invalidation, `FlatLimitApprovalPolicy` + F4 DI hook, atomic `db.batch()` approve/hold (`SEC03-T1`..`T7`).
- [SPEC-UX-01-tokens-motion-sync-ui.md](../specs/SPEC-UX-01-tokens-motion-sync-ui.md) — Shared Light Matte (`:root`) + Obsidian (`.dark`) tokens, compositor-only motion budgets, CRM `Financial Sync` tab (hidden until connected), 6-state Sync pill, idempotency-preserving Retry (`UX01-G1`..`G8`).
- [SPEC-UX-02-unified-crm-fintech-portfolio.md](../specs/SPEC-UX-02-unified-crm-fintech-portfolio.md) — `2026-12-25` 1:1 AutoApply CRM ↔ Fintech unified UI parity, zero-dep accessible React 19 primitives, 100% live DB-backed 8-page blueprint, and end-to-end CRM↔Fintech portfolio demo flows (`UX02-G1`..`G7`).
