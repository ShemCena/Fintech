-- AutoApply Fintech F0 + F1 Core Migration (Cloudflare D1 & Node 24 node:sqlite compatible)
-- Constraints: safe-int bound = 9007199254740991 (Number.MAX_SAFE_INTEGER), immutable audit/ledger triggers

CREATE TABLE `tenants` (
  `id` text PRIMARY KEY NOT NULL,
  `slug` text NOT NULL UNIQUE,
  `name` text NOT NULL,
  `crm_tenant_id` text,
  `status` text NOT NULL DEFAULT 'active',
  `default_currency` text NOT NULL DEFAULT 'USD',
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `tenants_status_chk` CHECK ("status" IN ('active','suspended')),
  CONSTRAINT `tenants_ccy_chk` CHECK (length("default_currency") = 3 AND "default_currency" = upper("default_currency"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tenants_crm_tenant_uidx` ON `tenants` (`crm_tenant_id`) WHERE `crm_tenant_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `user` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `email` text NOT NULL UNIQUE,
  `email_verified` integer NOT NULL DEFAULT 0,
  `image` text,
  `two_factor_enabled` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer))
);
--> statement-breakpoint
CREATE TABLE `session` (
  `id` text PRIMARY KEY NOT NULL,
  `expires_at` integer NOT NULL,
  `token` text NOT NULL UNIQUE,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `ip_address` text,
  `user_agent` text,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `session_user_id_idx` ON `session` (`user_id`);
--> statement-breakpoint
CREATE TABLE `account` (
  `id` text PRIMARY KEY NOT NULL,
  `account_id` text NOT NULL,
  `provider_id` text NOT NULL,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `access_token` text,
  `refresh_token` text,
  `id_token` text,
  `access_token_expires_at` integer,
  `refresh_token_expires_at` integer,
  `scope` text,
  `password` text,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer))
);
--> statement-breakpoint
CREATE INDEX `account_user_id_idx` ON `account` (`user_id`);
--> statement-breakpoint
CREATE TABLE `verification` (
  `id` text PRIMARY KEY NOT NULL,
  `identifier` text NOT NULL,
  `value` text NOT NULL,
  `expires_at` integer NOT NULL,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer))
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);
--> statement-breakpoint
CREATE TABLE `two_factor` (
  `id` text PRIMARY KEY NOT NULL,
  `secret` text NOT NULL,
  `backup_codes` text NOT NULL,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `two_factor_user_id_idx` ON `two_factor` (`user_id`);
--> statement-breakpoint
CREATE TABLE `memberships` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `role` text NOT NULL,
  `status` text NOT NULL DEFAULT 'active',
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `memberships_role_chk` CHECK ("role" IN ('OWNER','ADMIN','FINANCE','COMPLIANCE','OPS','VIEWER','INTEGRATION')),
  CONSTRAINT `memberships_status_chk` CHECK ("status" IN ('active','suspended'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memberships_tenant_user_uidx` ON `memberships` (`tenant_id`, `user_id`);
--> statement-breakpoint
CREATE INDEX `memberships_user_idx` ON `memberships` (`user_id`);
--> statement-breakpoint
CREATE TABLE `user_security_state` (
  `user_id` text PRIMARY KEY NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `two_factor_enabled` integer NOT NULL DEFAULT 0,
  `two_factor_enrolled_at` integer,
  `last_step_up_at` integer,
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer))
);
--> statement-breakpoint
CREATE TABLE `session_security_meta` (
  `session_id` text PRIMARY KEY NOT NULL REFERENCES `session`(`id`) ON DELETE CASCADE,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `active_tenant_id` text REFERENCES `tenants`(`id`) ON DELETE SET NULL,
  `mfa_verified_at` integer,
  `last_step_up_at` integer,
  `expires_at` integer NOT NULL,
  `revoked_at` integer,
  CONSTRAINT `session_sec_expires_chk` CHECK ("expires_at" > 0)
);
--> statement-breakpoint
CREATE INDEX `session_sec_user_idx` ON `session_security_meta` (`user_id`);
--> statement-breakpoint
CREATE TABLE `api_keys` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `name` text NOT NULL,
  `key_prefix` text NOT NULL,
  `key_hash` text NOT NULL UNIQUE,
  `scopes_json` text NOT NULL DEFAULT '[]',
  `expires_at` integer,
  `last_used_at` integer,
  `revoked_at` integer,
  `created_by_user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE RESTRICT,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `api_keys_scopes_json_chk` CHECK (json_valid("scopes_json") AND json_type("scopes_json") = 'array')
);
--> statement-breakpoint
CREATE INDEX `api_keys_tenant_created_idx` ON `api_keys` (`tenant_id`, `created_at` DESC);
--> statement-breakpoint
CREATE TABLE `audit_logs` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `actor_user_id` text,
  `actor_role` text,
  `actor_api_key_id` text,
  `action` text NOT NULL,
  `entity_type` text NOT NULL,
  `entity_id` text NOT NULL,
  `diff_summary` text NOT NULL DEFAULT '{}',
  `correlation_id` text NOT NULL,
  `ip_hash` text,
  `user_agent` text,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `audit_logs_actor_role_chk` CHECK ("actor_role" IS NULL OR "actor_role" IN ('OWNER','ADMIN','FINANCE','COMPLIANCE','OPS','VIEWER','INTEGRATION')),
  CONSTRAINT `audit_logs_diff_json_chk` CHECK (json_valid("diff_summary") AND json_type("diff_summary") = 'object')
);
--> statement-breakpoint
CREATE INDEX `audit_logs_tenant_created_id_idx` ON `audit_logs` (`tenant_id`, `created_at` DESC, `id` DESC);
--> statement-breakpoint
CREATE INDEX `audit_logs_tenant_entity_idx` ON `audit_logs` (`tenant_id`, `entity_type`, `entity_id`, `created_at` DESC);
--> statement-breakpoint
CREATE TABLE `idempotency_keys` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `operation` text NOT NULL,
  `idempotency_key` text NOT NULL,
  `request_hash` text NOT NULL,
  `response_status` integer NOT NULL,
  `response_body` text NOT NULL,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `expires_at` integer NOT NULL,
  CONSTRAINT `idempotency_keys_hash_chk` CHECK (length("request_hash") = 64),
  CONSTRAINT `idempotency_keys_body_chk` CHECK (json_valid("response_body") AND json_type("response_body") = 'object')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idempotency_keys_tenant_op_key_uidx` ON `idempotency_keys` (`tenant_id`, `operation`, `idempotency_key`);
--> statement-breakpoint
CREATE INDEX `idempotency_keys_expires_at_idx` ON `idempotency_keys` (`expires_at`);
--> statement-breakpoint
CREATE TABLE `outbox_events` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `destination` text NOT NULL,
  `event_type` text NOT NULL,
  `aggregate_type` text NOT NULL,
  `aggregate_id` text NOT NULL,
  `aggregate_version` integer NOT NULL,
  `payload_json` text NOT NULL,
  `correlation_id` text NOT NULL,
  `status` text NOT NULL DEFAULT 'pending',
  `attempt_count` integer NOT NULL DEFAULT 0,
  `max_attempts` integer NOT NULL DEFAULT 6,
  `next_attempt_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `last_http_status` integer,
  `last_error_code` text,
  `locked_at` integer,
  `delivered_at` integer,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `outbox_status_chk` CHECK ("status" IN ('pending','dispatching','delivered','retry_scheduled','dlq')),
  CONSTRAINT `outbox_agg_version_chk` CHECK ("aggregate_version" >= 1),
  CONSTRAINT `outbox_payload_json_chk` CHECK (json_valid("payload_json") AND json_type("payload_json") = 'object')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outbox_tenant_agg_version_uidx` ON `outbox_events` (`tenant_id`, `aggregate_type`, `aggregate_id`, `aggregate_version`);
--> statement-breakpoint
CREATE INDEX `outbox_dispatch_poll_idx` ON `outbox_events` (`status`, `next_attempt_at`, `created_at`);
--> statement-breakpoint
CREATE INDEX `outbox_tenant_status_idx` ON `outbox_events` (`tenant_id`, `status`, `created_at` DESC);
--> statement-breakpoint
CREATE TABLE `aggregate_versions` (
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `aggregate_type` text NOT NULL,
  `aggregate_id` text NOT NULL,
  `current_version` integer NOT NULL DEFAULT 0,
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `aggregate_versions_nonneg_chk` CHECK ("current_version" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `aggregate_versions_pk_uidx` ON `aggregate_versions` (`tenant_id`, `aggregate_type`, `aggregate_id`);
--> statement-breakpoint
CREATE TABLE `inbox_events` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `source` text NOT NULL,
  `event_id` text NOT NULL,
  `event_type` text NOT NULL,
  `aggregate_type` text NOT NULL,
  `aggregate_id` text NOT NULL,
  `aggregate_version` integer NOT NULL,
  `payload_hash` text NOT NULL,
  `correlation_id` text NOT NULL,
  `status` text NOT NULL,
  `error_code` text,
  `gap_detected` integer NOT NULL DEFAULT 0,
  `received_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `inbox_status_chk` CHECK ("status" IN ('applied','ignored_stale','ignored_duplicate','failed_quarantined')),
  CONSTRAINT `inbox_payload_hash_chk` CHECK (length("payload_hash") = 64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `inbox_tenant_source_event_uidx` ON `inbox_events` (`tenant_id`, `source`, `event_id`);
--> statement-breakpoint
CREATE INDEX `inbox_tenant_received_idx` ON `inbox_events` (`tenant_id`, `received_at` DESC, `id` DESC);
--> statement-breakpoint
CREATE TABLE `sync_aggregate_cursors` (
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `source` text NOT NULL,
  `aggregate_type` text NOT NULL,
  `aggregate_id` text NOT NULL,
  `last_applied_version` integer NOT NULL,
  `last_event_id` text NOT NULL,
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `sync_cursors_version_chk` CHECK ("last_applied_version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_cursors_pk_uidx` ON `sync_aggregate_cursors` (`tenant_id`, `source`, `aggregate_type`, `aggregate_id`);
--> statement-breakpoint
CREATE TABLE `webhook_endpoints` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `name` text NOT NULL,
  `url` text NOT NULL,
  `events_json` text NOT NULL DEFAULT '[]',
  `signing_secret_ciphertext` text NOT NULL,
  `signing_secret_key_version` integer NOT NULL DEFAULT 1,
  `previous_secret_ciphertext` text,
  `previous_secret_key_version` integer,
  `previous_secret_expires_at` integer,
  `secret_prefix` text NOT NULL,
  `is_active` integer NOT NULL DEFAULT 1,
  `last_delivery_status` integer,
  `last_delivered_at` integer,
  `created_by_user_id` text NOT NULL,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `webhook_endpoints_events_json_chk` CHECK (json_valid("events_json") AND json_type("events_json") = 'array')
);
--> statement-breakpoint
CREATE INDEX `webhook_endpoints_tenant_active_idx` ON `webhook_endpoints` (`tenant_id`, `is_active`);
--> statement-breakpoint
CREATE TABLE `fintech_accounts` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `crm_tenant_id` text,
  `crm_company_id` text,
  `crm_deal_id` text,
  `display_name` text NOT NULL,
  `status` text NOT NULL DEFAULT 'pending',
  `kyc_status` text NOT NULL DEFAULT 'not_started',
  `kyc_tier` text NOT NULL DEFAULT 'none',
  `aggregate_version` integer NOT NULL DEFAULT 1,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `fa_status_chk` CHECK ("status" IN ('pending','active','frozen','closed')),
  CONSTRAINT `fa_kyc_status_chk` CHECK ("kyc_status" IN ('not_started','draft','submitted','under_review','approved','action_required','rejected'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fa_crm_deal_uidx` ON `fintech_accounts` (`crm_tenant_id`, `crm_deal_id`) WHERE `crm_tenant_id` IS NOT NULL AND `crm_deal_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `fa_tenant_status_idx` ON `fintech_accounts` (`tenant_id`, `status`);
--> statement-breakpoint
CREATE INDEX `fa_crm_company_idx` ON `fintech_accounts` (`crm_tenant_id`, `crm_company_id`);
--> statement-breakpoint
CREATE TABLE `wallets` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `fintech_account_id` text NOT NULL REFERENCES `fintech_accounts`(`id`) ON DELETE RESTRICT,
  `currency` text NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `status` text NOT NULL DEFAULT 'active',
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `wallets_ccy_chk` CHECK (length("currency") = 3 AND "currency" = upper("currency")),
  CONSTRAINT `wallets_exp_chk` CHECK ("minor_unit_exponent" IN (0, 2, 3)),
  CONSTRAINT `wallets_status_chk` CHECK ("status" IN ('active','frozen','closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wallets_account_ccy_uidx` ON `wallets` (`fintech_account_id`, `currency`);
--> statement-breakpoint
CREATE INDEX `wallets_tenant_ccy_idx` ON `wallets` (`tenant_id`, `currency`);
--> statement-breakpoint
CREATE TABLE `ledger_accounts` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `wallet_id` text,
  `code` text NOT NULL,
  `name` text NOT NULL,
  `account_type` text NOT NULL,
  `normal_balance` text NOT NULL,
  `currency` text NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `allow_negative` integer NOT NULL DEFAULT 0,
  `status` text NOT NULL DEFAULT 'active',
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `la_currency_re_chk` CHECK (length("currency") = 3 AND "currency" = upper("currency")),
  CONSTRAINT `la_exp_chk` CHECK ("minor_unit_exponent" IN (0, 2, 3)),
  CONSTRAINT `la_normal_bal_chk` CHECK (("account_type" IN ('asset','expense') AND "normal_balance" = 'debit') OR ("account_type" IN ('liability','equity','revenue') AND "normal_balance" = 'credit')),
  CONSTRAINT `la_status_chk` CHECK ("status" IN ('active','frozen','closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_accounts_tenant_code_uidx` ON `ledger_accounts` (`tenant_id`, `code`);
--> statement-breakpoint
CREATE INDEX `ledger_accounts_tenant_wallet_idx` ON `ledger_accounts` (`tenant_id`, `wallet_id`);
--> statement-breakpoint
CREATE INDEX `ledger_accounts_tenant_type_ccy_idx` ON `ledger_accounts` (`tenant_id`, `account_type`, `currency`);
--> statement-breakpoint
CREATE TABLE `ledger_journals` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `journal_type` text NOT NULL,
  `currency` text NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `reference_type` text NOT NULL,
  `reference_id` text NOT NULL,
  `idempotency_key` text NOT NULL,
  `reverses_journal_id` text,
  `description` text NOT NULL,
  `actor_user_id` text,
  `correlation_id` text NOT NULL,
  `posted_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `lj_currency_re_chk` CHECK (length("currency") = 3 AND "currency" = upper("currency")),
  CONSTRAINT `lj_exp_chk` CHECK ("minor_unit_exponent" IN (0, 2, 3)),
  CONSTRAINT `lj_type_chk` CHECK ("journal_type" IN ('funding','transfer','hold','release','settlement','fee','reversal','adjustment')),
  CONSTRAINT `lj_reversal_ref_chk` CHECK (("journal_type" = 'reversal' AND "reverses_journal_id" IS NOT NULL) OR ("journal_type" != 'reversal' AND "reverses_journal_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_journals_tenant_idem_uidx` ON `ledger_journals` (`tenant_id`, `idempotency_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_journals_reverses_uidx` ON `ledger_journals` (`reverses_journal_id`) WHERE `reverses_journal_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `ledger_journals_tenant_ref_idx` ON `ledger_journals` (`tenant_id`, `reference_type`, `reference_id`);
--> statement-breakpoint
CREATE INDEX `ledger_journals_tenant_posted_idx` ON `ledger_journals` (`tenant_id`, `posted_at` DESC, `id` DESC);
--> statement-breakpoint
CREATE TABLE `ledger_entries` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `journal_id` text NOT NULL REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `account_id` text NOT NULL REFERENCES `ledger_accounts`(`id`) ON DELETE RESTRICT,
  `entry_seq` integer NOT NULL,
  `direction` text NOT NULL,
  `amount_minor` integer NOT NULL,
  `currency` text NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `le_seq_nonneg_chk` CHECK ("entry_seq" >= 0),
  CONSTRAINT `le_dir_chk` CHECK ("direction" IN ('debit','credit')),
  CONSTRAINT `le_amount_bounds_chk` CHECK ("amount_minor" > 0 AND "amount_minor" <= 9007199254740991),
  CONSTRAINT `le_currency_re_chk` CHECK (length("currency") = 3 AND "currency" = upper("currency")),
  CONSTRAINT `le_exp_chk` CHECK ("minor_unit_exponent" IN (0, 2, 3))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_entries_journal_seq_uidx` ON `ledger_entries` (`journal_id`, `entry_seq`);
--> statement-breakpoint
CREATE INDEX `ledger_entries_tenant_acct_idx` ON `ledger_entries` (`tenant_id`, `account_id`, `created_at` DESC);
--> statement-breakpoint
CREATE INDEX `ledger_entries_journal_ccy_idx` ON `ledger_entries` (`journal_id`, `currency`);
--> statement-breakpoint
CREATE TABLE `ledger_journal_seals` (
  `journal_id` text PRIMARY KEY NOT NULL REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `currency` text NOT NULL,
  `expected_entry_count` integer NOT NULL,
  `total_debit_minor` integer NOT NULL,
  `total_credit_minor` integer NOT NULL,
  `sealed_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `ljs_entry_count_chk` CHECK ("expected_entry_count" >= 2),
  CONSTRAINT `ljs_balanced_chk` CHECK ("total_debit_minor" = "total_credit_minor"),
  CONSTRAINT `ljs_sum_bounds_chk` CHECK ("total_debit_minor" > 0 AND "total_debit_minor" <= 9007199254740991),
  CONSTRAINT `ljs_currency_re_chk` CHECK (length("currency") = 3 AND "currency" = upper("currency"))
);
--> statement-breakpoint
CREATE TABLE `ledger_account_balances` (
  `account_id` text PRIMARY KEY NOT NULL REFERENCES `ledger_accounts`(`id`) ON DELETE RESTRICT,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `currency` text NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `allow_negative` integer NOT NULL DEFAULT 0,
  `debit_total_minor` integer NOT NULL DEFAULT 0,
  `credit_total_minor` integer NOT NULL DEFAULT 0,
  `balance_minor` integer NOT NULL DEFAULT 0,
  `last_journal_id` text REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `lab_debit_bounds_chk` CHECK ("debit_total_minor" >= 0 AND "debit_total_minor" <= 9007199254740991),
  CONSTRAINT `lab_credit_bounds_chk` CHECK ("credit_total_minor" >= 0 AND "credit_total_minor" <= 9007199254740991),
  CONSTRAINT `lab_bal_bounds_chk` CHECK (abs("balance_minor") <= 9007199254740991),
  CONSTRAINT `lab_nonneg_chk` CHECK ("allow_negative" = 1 OR "balance_minor" >= 0)
);
--> statement-breakpoint
CREATE INDEX `lab_tenant_ccy_idx` ON `ledger_account_balances` (`tenant_id`, `currency`);
--> statement-breakpoint
CREATE TABLE `ledger_holds` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `wallet_id` text NOT NULL,
  `transfer_id` text,
  `available_account_id` text NOT NULL REFERENCES `ledger_accounts`(`id`) ON DELETE RESTRICT,
  `held_account_id` text NOT NULL REFERENCES `ledger_accounts`(`id`) ON DELETE RESTRICT,
  `amount_minor` integer NOT NULL,
  `currency` text NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `status` text NOT NULL DEFAULT 'active',
  `hold_journal_id` text NOT NULL REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `release_journal_id` text REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `capture_journal_id` text REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `expires_at` integer,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `lh_amount_bounds_chk` CHECK ("amount_minor" > 0 AND "amount_minor" <= 9007199254740991),
  CONSTRAINT `lh_status_chk` CHECK ("status" IN ('active','captured','released','expired')),
  CONSTRAINT `lh_resolution_chk` CHECK (("status" = 'active' AND "release_journal_id" IS NULL AND "capture_journal_id" IS NULL) OR ("status" = 'captured' AND "capture_journal_id" IS NOT NULL AND "release_journal_id" IS NULL) OR ("status" IN ('released','expired') AND "release_journal_id" IS NOT NULL AND "capture_journal_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_holds_hold_journal_uidx` ON `ledger_holds` (`hold_journal_id`);
--> statement-breakpoint
CREATE INDEX `ledger_holds_tenant_wallet_status_idx` ON `ledger_holds` (`tenant_id`, `wallet_id`, `status`);
--> statement-breakpoint
CREATE INDEX `ledger_holds_tenant_transfer_idx` ON `ledger_holds` (`tenant_id`, `transfer_id`);
--> statement-breakpoint
CREATE TRIGGER `trg_audit_logs_no_update` BEFORE UPDATE ON `audit_logs`
BEGIN
  SELECT RAISE(ABORT, 'AUDIT_LOGS_IMMUTABLE: audit_logs cannot be updated');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_audit_logs_no_delete` BEFORE DELETE ON `audit_logs`
BEGIN
  SELECT RAISE(ABORT, 'AUDIT_LOGS_IMMUTABLE: audit_logs cannot be deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_lj_no_update` BEFORE UPDATE ON `ledger_journals`
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journals cannot be updated');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_lj_no_delete` BEFORE DELETE ON `ledger_journals`
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journals cannot be deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_le_no_update` BEFORE UPDATE ON `ledger_entries`
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_entries cannot be updated');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_le_no_delete` BEFORE DELETE ON `ledger_entries`
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_entries cannot be deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_ljs_no_update` BEFORE UPDATE ON `ledger_journal_seals`
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journal_seals cannot be updated');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_ljs_no_delete` BEFORE DELETE ON `ledger_journal_seals`
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: ledger_journal_seals cannot be deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_le_before_insert` BEFORE INSERT ON `ledger_entries`
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM `ledger_journal_seals` WHERE `journal_id` = NEW.`journal_id`
  ) THEN RAISE(ABORT, 'LEDGER_SEALED: cannot append entry to sealed journal') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM `ledger_journals` j
    WHERE j.`id` = NEW.`journal_id`
      AND j.`tenant_id` = NEW.`tenant_id`
      AND j.`currency` = NEW.`currency`
      AND j.`minor_unit_exponent` = NEW.`minor_unit_exponent`
  ) THEN RAISE(ABORT, 'LEDGER_JOURNAL_MISMATCH: tenant/currency/exponent mismatch') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM `ledger_accounts` a
    WHERE a.`id` = NEW.`account_id`
      AND a.`tenant_id` = NEW.`tenant_id`
      AND a.`currency` = NEW.`currency`
      AND a.`minor_unit_exponent` = NEW.`minor_unit_exponent`
      AND a.`status` != 'closed'
  ) THEN RAISE(ABORT, 'LEDGER_ACCOUNT_MISMATCH: tenant/currency/exponent/status invalid') END;
END;
--> statement-breakpoint
CREATE TRIGGER `trg_ljs_before_insert` BEFORE INSERT ON `ledger_journal_seals`
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM `ledger_journals` j
    WHERE j.`id` = NEW.`journal_id`
      AND j.`tenant_id` = NEW.`tenant_id`
      AND j.`currency` = NEW.`currency`
  ) THEN RAISE(ABORT, 'SEAL_JOURNAL_MISMATCH') END;

  SELECT CASE WHEN (
    SELECT COUNT(*) FROM `ledger_entries` WHERE `journal_id` = NEW.`journal_id`
  ) < 2 THEN RAISE(ABORT, 'SEAL_MIN_ENTRIES') END;

  SELECT CASE WHEN (
    SELECT COUNT(*) FROM `ledger_entries` WHERE `journal_id` = NEW.`journal_id`
  ) != NEW.`expected_entry_count` THEN RAISE(ABORT, 'SEAL_ENTRY_COUNT_MISMATCH') END;

  SELECT CASE WHEN (
    SELECT COUNT(DISTINCT `currency`) FROM `ledger_entries` WHERE `journal_id` = NEW.`journal_id`
  ) != 1 THEN RAISE(ABORT, 'MIXED_CURRENCY_NOT_SUPPORTED') END;

  SELECT CASE WHEN (
    SELECT typeof(SUM(CASE WHEN `direction` = 'debit' THEN `amount_minor` ELSE 0 END))
    FROM `ledger_entries` WHERE `journal_id` = NEW.`journal_id`
  ) != 'integer' THEN RAISE(ABORT, 'SEAL_DEBIT_SUM_OVERFLOW') END;

  SELECT CASE WHEN (
    SELECT typeof(SUM(CASE WHEN `direction` = 'credit' THEN `amount_minor` ELSE 0 END))
    FROM `ledger_entries` WHERE `journal_id` = NEW.`journal_id`
  ) != 'integer' THEN RAISE(ABORT, 'SEAL_CREDIT_SUM_OVERFLOW') END;

  SELECT CASE WHEN (
    SELECT COALESCE(SUM(CASE WHEN `direction` = 'debit' THEN `amount_minor` ELSE 0 END), 0)
    FROM `ledger_entries` WHERE `journal_id` = NEW.`journal_id`
  ) != NEW.`total_debit_minor` THEN RAISE(ABORT, 'SEAL_DEBIT_TOTAL_MISMATCH') END;

  SELECT CASE WHEN (
    SELECT COALESCE(SUM(CASE WHEN `direction` = 'credit' THEN `amount_minor` ELSE 0 END), 0)
    FROM `ledger_entries` WHERE `journal_id` = NEW.`journal_id`
  ) != NEW.`total_credit_minor` THEN RAISE(ABORT, 'SEAL_CREDIT_TOTAL_MISMATCH') END;

  SELECT CASE WHEN NEW.`total_debit_minor` != NEW.`total_credit_minor`
    THEN RAISE(ABORT, 'SEAL_UNBALANCED_JOURNAL') END;
END;
--> statement-breakpoint
CREATE TRIGGER `trg_lj_reversal_guard` BEFORE INSERT ON `ledger_journals`
WHEN NEW.`journal_type` = 'reversal'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM `ledger_journals` orig
    WHERE orig.`id` = NEW.`reverses_journal_id`
      AND orig.`tenant_id` = NEW.`tenant_id`
      AND orig.`currency` = NEW.`currency`
      AND orig.`minor_unit_exponent` = NEW.`minor_unit_exponent`
      AND orig.`journal_type` != 'reversal'
  ) THEN RAISE(ABORT, 'REVERSAL_ORIGINAL_INVALID') END;
END;
