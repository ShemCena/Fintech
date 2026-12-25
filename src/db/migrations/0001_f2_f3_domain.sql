-- AutoApply Fintech F2 + F3 Domain Migration (Cloudflare D1 & Node 24 node:sqlite compatible)
-- Tables: transfers, transfer_events (immutable), approval_requests (SoD CHECK),
--         tenant_transfer_limits, kyb_applications, reconciliation_runs, reconciliation_exceptions

CREATE TABLE `transfers` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `kind` text NOT NULL,
  `status` text NOT NULL DEFAULT 'draft',
  `source_wallet_id` text NOT NULL,
  `source_available_account_id` text NOT NULL REFERENCES `ledger_accounts`(`id`) ON DELETE RESTRICT,
  `source_held_account_id` text NOT NULL REFERENCES `ledger_accounts`(`id`) ON DELETE RESTRICT,
  `destination_wallet_id` text,
  `destination_account_id` text REFERENCES `ledger_accounts`(`id`) ON DELETE RESTRICT,
  `external_beneficiary_ref` text,
  `amount_minor` integer NOT NULL,
  `currency` text NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `payload_hash` text NOT NULL,
  `idempotency_key` text NOT NULL,
  `requires_approval` integer NOT NULL DEFAULT 0,
  `maker_user_id` text NOT NULL,
  `approval_id` text,
  `approved_payload_hash` text,
  `hold_id` text REFERENCES `ledger_holds`(`id`) ON DELETE RESTRICT,
  `hold_journal_id` text REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `settlement_journal_id` text REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `release_journal_id` text REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `provider_name` text,
  `provider_transfer_ref` text,
  `provider_settlement_ref` text,
  `failure_code` text,
  `failure_reason` text,
  `memo` text,
  `version` integer NOT NULL DEFAULT 1,
  `aggregate_version` integer NOT NULL DEFAULT 1,
  `authorized_at` integer,
  `dispatched_at` integer,
  `settled_at` integer,
  `failed_at` integer,
  `cancelled_at` integer,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `tr_amount_bounds_chk` CHECK ("amount_minor" > 0 AND "amount_minor" <= 9007199254740991),
  CONSTRAINT `tr_payload_hash_chk` CHECK (length("payload_hash") = 64),
  CONSTRAINT `tr_kind_chk` CHECK ("kind" IN ('internal','external_payout')),
  CONSTRAINT `tr_status_chk` CHECK ("status" IN ('draft','initiated','pending_approval','authorized','processing','cancellation_pending','settled','failed','cancelled')),
  CONSTRAINT `tr_dest_chk` CHECK (("kind" = 'internal' AND "destination_wallet_id" IS NOT NULL AND "external_beneficiary_ref" IS NULL) OR ("kind" = 'external_payout' AND "external_beneficiary_ref" IS NOT NULL)),
  CONSTRAINT `tr_version_chk` CHECK ("version" >= 1 AND "aggregate_version" >= 1),
  CONSTRAINT `tr_settled_chk` CHECK ("status" != 'settled' OR ("settlement_journal_id" IS NOT NULL AND "settled_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transfers_tenant_idem_uidx` ON `transfers` (`tenant_id`, `idempotency_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX `transfers_provider_ref_uidx` ON `transfers` (`provider_name`, `provider_transfer_ref`) WHERE `provider_transfer_ref` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `transfers_tenant_status_created_idx` ON `transfers` (`tenant_id`, `status`, `created_at` DESC);
--> statement-breakpoint
CREATE INDEX `transfers_tenant_src_wallet_idx` ON `transfers` (`tenant_id`, `source_wallet_id`);
--> statement-breakpoint
CREATE TABLE `transfer_events` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `transfer_id` text NOT NULL REFERENCES `transfers`(`id`) ON DELETE RESTRICT,
  `from_status` text,
  `to_status` text NOT NULL,
  `aggregate_version` integer NOT NULL,
  `actor_type` text NOT NULL,
  `actor_id` text,
  `reason` text,
  `journal_id` text REFERENCES `ledger_journals`(`id`) ON DELETE RESTRICT,
  `correlation_id` text NOT NULL,
  `occurred_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transfer_events_agg_ver_uidx` ON `transfer_events` (`transfer_id`, `aggregate_version`);
--> statement-breakpoint
CREATE INDEX `transfer_events_tenant_tr_idx` ON `transfer_events` (`tenant_id`, `transfer_id`, `aggregate_version` ASC);
--> statement-breakpoint
CREATE TRIGGER `trg_te_no_update` BEFORE UPDATE ON `transfer_events`
BEGIN
  SELECT RAISE(ABORT, 'TRANSFER_EVENTS_IMMUTABLE: transfer_events cannot be updated');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_te_no_delete` BEFORE DELETE ON `transfer_events`
BEGIN
  SELECT RAISE(ABORT, 'TRANSFER_EVENTS_IMMUTABLE: transfer_events cannot be deleted');
END;
--> statement-breakpoint
CREATE TABLE `approval_requests` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `subject_type` text NOT NULL,
  `subject_id` text NOT NULL,
  `subject_version` integer NOT NULL,
  `payload_hash` text NOT NULL,
  `currency` text NOT NULL,
  `amount_minor` integer NOT NULL,
  `minor_unit_exponent` integer NOT NULL,
  `maker_user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE RESTRICT,
  `checker_user_id` text REFERENCES `user`(`id`) ON DELETE RESTRICT,
  `required_role_scope` text NOT NULL DEFAULT 'OWNER|ADMIN|FINANCE|COMPLIANCE',
  `reason` text NOT NULL,
  `decision_note` text,
  `policy_version` text NOT NULL DEFAULT 'flat-v1',
  `status` text NOT NULL DEFAULT 'pending',
  `expires_at` integer NOT NULL,
  `decided_at` integer,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `approval_amount_safe_int` CHECK ("amount_minor" > 0 AND "amount_minor" <= 9007199254740991),
  CONSTRAINT `approval_exponent_check` CHECK ("minor_unit_exponent" IN (0, 2, 3)),
  CONSTRAINT `approval_hash_len_check` CHECK (length("payload_hash") = 64),
  CONSTRAINT `approval_sod_check` CHECK ("checker_user_id" IS NULL OR "checker_user_id" <> "maker_user_id"),
  CONSTRAINT `approval_currency_iso_check` CHECK (length("currency") = 3 AND "currency" = upper("currency")),
  CONSTRAINT `approval_status_chk` CHECK ("status" IN ('pending','approved','rejected','invalidated','expired','cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `approval_active_subject_uniq` ON `approval_requests` (`tenant_id`, `subject_type`, `subject_id`) WHERE `status` = 'pending';
--> statement-breakpoint
CREATE INDEX `approval_queue_idx` ON `approval_requests` (`tenant_id`, `status`, `created_at` DESC);
--> statement-breakpoint
CREATE TABLE `tenant_transfer_limits` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `currency` text NOT NULL,
  `per_tx_limit_minor` integer NOT NULL,
  `daily_limit_minor` integer NOT NULL,
  `approval_threshold_minor` integer NOT NULL,
  `updated_by_user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE RESTRICT,
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `limits_currency_check` CHECK (length("currency") = 3 AND "currency" = upper("currency")),
  CONSTRAINT `limits_per_tx_safe` CHECK (typeof("per_tx_limit_minor") = 'integer' AND "per_tx_limit_minor" >= 0 AND "per_tx_limit_minor" <= 9007199254740991),
  CONSTRAINT `limits_daily_safe` CHECK (typeof("daily_limit_minor") = 'integer' AND "daily_limit_minor" >= "per_tx_limit_minor" AND "daily_limit_minor" <= 9007199254740991),
  CONSTRAINT `limits_approval_safe` CHECK (typeof("approval_threshold_minor") = 'integer' AND "approval_threshold_minor" >= 0 AND "approval_threshold_minor" <= "per_tx_limit_minor")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `limits_tenant_currency_uidx` ON `tenant_transfer_limits` (`tenant_id`, `currency`);
--> statement-breakpoint
CREATE TABLE `kyb_applications` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  `fintech_account_id` text NOT NULL REFERENCES `fintech_accounts`(`id`) ON DELETE RESTRICT,
  `crm_tenant_id` text,
  `crm_deal_id` text,
  `crm_company_id` text,
  `legal_name` text NOT NULL,
  `country_code` text NOT NULL DEFAULT 'US',
  `registration_ref_encrypted_id` text,
  `beneficial_owner_count` integer NOT NULL DEFAULT 1,
  `status` text NOT NULL DEFAULT 'draft',
  `tier` text NOT NULL DEFAULT 'unverified',
  `reason_code` text,
  `provider_name` text,
  `provider_ref` text,
  `idempotency_key` text,
  `version` integer NOT NULL DEFAULT 1,
  `submitted_at` integer,
  `decided_at` integer,
  `created_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `updated_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  CONSTRAINT `kyb_status_chk` CHECK ("status" IN ('draft','submitted','under_review','approved','action_required','rejected')),
  CONSTRAINT `kyb_tier_chk` CHECK ("tier" IN ('unverified','basic','verified','enhanced')),
  CONSTRAINT `kyb_country_chk` CHECK (length("country_code") = 2 AND "country_code" = upper("country_code"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `kyb_crm_deal_uidx` ON `kyb_applications` (`crm_tenant_id`, `crm_deal_id`) WHERE `crm_tenant_id` IS NOT NULL AND `crm_deal_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `kyb_tenant_status_idx` ON `kyb_applications` (`tenant_id`, `status`, `created_at` DESC);
--> statement-breakpoint
CREATE INDEX `kyb_tenant_acct_idx` ON `kyb_applications` (`tenant_id`, `fintech_account_id`);
--> statement-breakpoint
CREATE TABLE `reconciliation_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `level` text NOT NULL,
  `status` text NOT NULL DEFAULT 'running',
  `triggered_by` text NOT NULL,
  `window_start` integer,
  `window_end` integer,
  `checked_count` integer NOT NULL DEFAULT 0,
  `exception_count` integer NOT NULL DEFAULT 0,
  `error_summary` text,
  `correlation_id` text NOT NULL,
  `started_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `completed_at` integer
);
--> statement-breakpoint
CREATE INDEX `recon_runs_tenant_started_idx` ON `reconciliation_runs` (`tenant_id`, `started_at` DESC);
--> statement-breakpoint
CREATE INDEX `recon_runs_tenant_level_idx` ON `reconciliation_runs` (`tenant_id`, `level`, `status`);
--> statement-breakpoint
CREATE TABLE `reconciliation_exceptions` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE RESTRICT,
  `run_id` text NOT NULL REFERENCES `reconciliation_runs`(`id`) ON DELETE RESTRICT,
  `level` text NOT NULL,
  `code` text NOT NULL,
  `severity` text NOT NULL,
  `entity_type` text NOT NULL,
  `entity_id` text NOT NULL,
  `currency` text,
  `expected_minor` integer,
  `actual_minor` integer,
  `delta_minor` integer,
  `fingerprint` text NOT NULL,
  `details_json` text NOT NULL DEFAULT '{}',
  `status` text NOT NULL DEFAULT 'open',
  `assigned_user_id` text,
  `resolution_note` text,
  `resolution_journal_id` text,
  `resolved_by_user_id` text,
  `first_detected_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `last_detected_at` integer NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
  `resolved_at` integer,
  CONSTRAINT `re_fp_len_chk` CHECK (length("fingerprint") = 64),
  CONSTRAINT `re_minor_bounds_chk` CHECK (("expected_minor" IS NULL OR abs("expected_minor") <= 9007199254740991) AND ("actual_minor" IS NULL OR abs("actual_minor") <= 9007199254740991) AND ("delta_minor" IS NULL OR abs("delta_minor") <= 9007199254740991)),
  CONSTRAINT `re_resolved_chk` CHECK ("status" NOT IN ('resolved','waived') OR ("resolution_note" IS NOT NULL AND "resolved_by_user_id" IS NOT NULL AND "resolved_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recon_exc_open_fingerprint_uidx` ON `reconciliation_exceptions` (`fingerprint`) WHERE `status` IN ('open','investigating');
--> statement-breakpoint
CREATE INDEX `recon_exc_tenant_status_sev_idx` ON `reconciliation_exceptions` (`tenant_id`, `status`, `severity`);
--> statement-breakpoint
CREATE INDEX `recon_exc_tenant_run_idx` ON `reconciliation_exceptions` (`tenant_id`, `run_id`);
