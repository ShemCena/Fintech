-- AutoApply Fintech Wave-1 Security & Concurrency CAS Guards
-- Compatible with both Cloudflare D1 and Node 24 node:sqlite.

-- 1. Atomic hold CAS guard: prevents double-release/double-capture races across
--    concurrent requests with distinct idempotency keys (D1 batch() does not
--    abort on UPDATE matching 0 rows, so callers match by id+tenant and let
--    this BEFORE UPDATE trigger RAISE(ABORT) to roll back the entire batch).
CREATE TRIGGER IF NOT EXISTS `trg_lh_before_update_cas` BEFORE UPDATE ON `ledger_holds`
BEGIN
  SELECT CASE WHEN OLD.`status` != 'active'
    THEN RAISE(ABORT, 'HOLD_ALREADY_RESOLVED: hold is no longer active') END;
  SELECT CASE WHEN NEW.`version` != OLD.`version` + 1
    THEN RAISE(ABORT, 'HOLD_STALE_VERSION: concurrent hold update detected') END;
END;
--> statement-breakpoint
-- 2. Atomic reconciliation exception terminal guard: prevents concurrent
--    resolve/waive clobbering across operators.
CREATE TRIGGER IF NOT EXISTS `trg_re_before_update_cas` BEFORE UPDATE ON `reconciliation_exceptions`
BEGIN
  SELECT CASE WHEN OLD.`status` IN ('resolved', 'waived')
    THEN RAISE(ABORT, 'EXCEPTION_ALREADY_TERMINAL: exception is already resolved or waived') END;
END;
--> statement-breakpoint
-- 3. Transfer approval_id referential integrity & atomic approve verification
--    (SQLite cannot ALTER TABLE to add a FK without table recreation, so triggers
--    enforce tenant/subject/status/payload_hash/SoD/expiry atomically in-batch).
CREATE TRIGGER IF NOT EXISTS `trg_tr_approval_fk_insert` BEFORE INSERT ON `transfers`
WHEN NEW.`approval_id` IS NOT NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM `approval_requests` a
    WHERE a.`id` = NEW.`approval_id`
      AND a.`tenant_id` = NEW.`tenant_id`
      AND a.`subject_type` = 'transfer'
      AND a.`subject_id` = NEW.`id`
  ) THEN RAISE(ABORT, 'TRANSFER_APPROVAL_INVALID: approval_id must reference a matching transfer approval request') END;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_tr_approval_fk_update` BEFORE UPDATE ON `transfers`
WHEN NEW.`approval_id` IS NOT NULL AND NEW.`approval_id` IS NOT OLD.`approval_id`
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM `approval_requests` a
    WHERE a.`id` = NEW.`approval_id`
      AND a.`tenant_id` = NEW.`tenant_id`
      AND a.`subject_type` = 'transfer'
      AND a.`subject_id` = NEW.`id`
  ) THEN RAISE(ABORT, 'TRANSFER_APPROVAL_INVALID: approval_id must reference a matching transfer approval request') END;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_tr_approve_guard` BEFORE UPDATE ON `transfers`
WHEN NEW.`status` = 'authorized' AND OLD.`status` = 'pending_approval'
BEGIN
  SELECT CASE WHEN NEW.`approval_id` IS NULL
    THEN RAISE(ABORT, 'TRANSFER_APPROVAL_REQUIRED: approval_id is required to authorize a pending transfer') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM `approval_requests` a
    WHERE a.`id` = NEW.`approval_id`
      AND a.`tenant_id` = NEW.`tenant_id`
      AND a.`subject_type` = 'transfer'
      AND a.`subject_id` = NEW.`id`
      AND a.`status` = 'approved'
      AND a.`payload_hash` = NEW.`payload_hash`
      AND a.`checker_user_id` IS NOT NULL
      AND a.`checker_user_id` <> NEW.`maker_user_id`
      AND a.`expires_at` > (cast(unixepoch('subsecond') * 1000 as integer))
  ) THEN RAISE(ABORT, 'TRANSFER_APPROVAL_INVALID: approval request is missing, unapproved, expired, mismatched, or violates SoD') END;
END;
--> statement-breakpoint
-- 4. Transfer optimistic CAS guard on status transitions.
CREATE TRIGGER IF NOT EXISTS `trg_tr_status_version_cas` BEFORE UPDATE ON `transfers`
WHEN NEW.`status` != OLD.`status`
BEGIN
  SELECT CASE WHEN NEW.`version` != OLD.`version` + 1
    THEN RAISE(ABORT, 'TRANSFER_STALE_VERSION: concurrent transfer transition detected') END;
END;
--> statement-breakpoint
-- 5. Performance indexes for drawer scoping, KYB queue, and outbox filtering.
CREATE INDEX IF NOT EXISTS `transfers_tenant_dst_wallet_idx`
  ON `transfers` (`tenant_id`, `destination_wallet_id`)
  WHERE `destination_wallet_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `kyb_tenant_updated_idx`
  ON `kyb_applications` (`tenant_id`, `updated_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `outbox_tenant_status_created_idx`
  ON `outbox_events` (`tenant_id`, `status`, `created_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ledger_entries_tenant_created_idx`
  ON `ledger_entries` (`tenant_id`, `created_at` DESC);
