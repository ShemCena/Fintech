import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { tenants } from "./auth";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991;

export const reconLevelValues = [
  "L1_ledger",
  "L2_projection",
  "L3_external",
] as const;

export const reconRunStatusValues = [
  "running",
  "clean",
  "exceptions_found",
  "failed",
] as const;

export const reconSeverityValues = ["critical", "high", "medium", "low"] as const;

export const reconExceptionStatusValues = [
  "open",
  "investigating",
  "resolved",
  "waived",
] as const;

export const reconExceptionCodeValues = [
  "UNSEALED_JOURNAL",
  "UNBALANCED_JOURNAL",
  "ENTRY_COUNT_INVALID",
  "MIXED_CURRENCY_JOURNAL",
  "ORPHAN_SEAL",
  "DUPLICATE_REVERSAL",
  "BALANCE_PROJECTION_DRIFT",
  "HOLD_PROJECTION_DRIFT",
  "STALE_ACTIVE_HOLD",
  "STUCK_IN_FLIGHT_TRANSFER",
  "EXTERNAL_MISSING_INTERNAL",
  "INTERNAL_MISSING_EXTERNAL",
  "EXTERNAL_AMOUNT_MISMATCH",
  "EXTERNAL_STATUS_MISMATCH",
] as const;

export const reconciliationRuns = sqliteTable(
  "reconciliation_runs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    level: text("level", { enum: reconLevelValues }).notNull(),
    status: text("status", { enum: reconRunStatusValues })
      .notNull()
      .default("running"),
    triggeredBy: text("triggered_by").notNull(),
    windowStart: integer("window_start", { mode: "timestamp_ms" }),
    windowEnd: integer("window_end", { mode: "timestamp_ms" }),
    checkedCount: integer("checked_count").notNull().default(0),
    exceptionCount: integer("exception_count").notNull().default(0),
    errorSummary: text("error_summary"),
    correlationId: text("correlation_id").notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("recon_runs_tenant_started_idx").on(
      t.tenantId,
      sql`${t.startedAt} DESC`,
    ),
    index("recon_runs_tenant_level_idx").on(t.tenantId, t.level, t.status),
  ],
);

export const reconciliationExceptions = sqliteTable(
  "reconciliation_exceptions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    runId: text("run_id")
      .notNull()
      .references(() => reconciliationRuns.id, { onDelete: "restrict" }),
    level: text("level", { enum: reconLevelValues }).notNull(),
    code: text("code", { enum: reconExceptionCodeValues }).notNull(),
    severity: text("severity", { enum: reconSeverityValues }).notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    currency: text("currency"),
    expectedMinor: integer("expected_minor"),
    actualMinor: integer("actual_minor"),
    deltaMinor: integer("delta_minor"),
    fingerprint: text("fingerprint").notNull(),
    detailsJson: text("details_json", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text("status", { enum: reconExceptionStatusValues })
      .notNull()
      .default("open"),
    assignedUserId: text("assigned_user_id"),
    resolutionNote: text("resolution_note"),
    resolutionJournalId: text("resolution_journal_id"),
    resolvedByUserId: text("resolved_by_user_id"),
    firstDetectedAt: integer("first_detected_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    lastDetectedAt: integer("last_detected_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("recon_exc_open_fingerprint_uidx")
      .on(t.fingerprint)
      .where(sql`${t.status} IN ('open','investigating')`),
    index("recon_exc_tenant_status_sev_idx").on(
      t.tenantId,
      t.status,
      t.severity,
    ),
    index("recon_exc_tenant_run_idx").on(t.tenantId, t.runId),
    check("re_fp_len_chk", sql.raw(`length("fingerprint") = 64`)),
    check(
      "re_minor_bounds_chk",
      sql.raw(
        `("expected_minor" IS NULL OR abs("expected_minor") <= ${MAX_SAFE}) AND ("actual_minor" IS NULL OR abs("actual_minor") <= ${MAX_SAFE}) AND ("delta_minor" IS NULL OR abs("delta_minor") <= ${MAX_SAFE})`,
      ),
    ),
    check(
      "re_resolved_chk",
      sql.raw(
        `"status" NOT IN ('resolved','waived') OR ("resolution_note" IS NOT NULL AND "resolved_by_user_id" IS NOT NULL AND "resolved_at" IS NOT NULL)`,
      ),
    ),
  ],
);
