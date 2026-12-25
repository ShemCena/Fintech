import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { tenants, user } from "./auth";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991;

export const approvalRequestStatusValues = [
  "pending",
  "approved",
  "rejected",
  "invalidated",
  "expired",
  "cancelled",
] as const;

export const approvalSubjectTypeValues = [
  "transfer",
  "ledger_reversal",
] as const;

export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    subjectType: text("subject_type", {
      enum: approvalSubjectTypeValues,
    }).notNull(),
    subjectId: text("subject_id").notNull(),
    subjectVersion: integer("subject_version").notNull(),
    payloadHash: text("payload_hash").notNull(),
    currency: text("currency").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    makerUserId: text("maker_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    checkerUserId: text("checker_user_id").references(() => user.id, {
      onDelete: "restrict",
    }),
    requiredRoleScope: text("required_role_scope")
      .notNull()
      .default("OWNER|ADMIN|FINANCE|COMPLIANCE"),
    reason: text("reason").notNull(),
    decisionNote: text("decision_note"),
    policyVersion: text("policy_version").notNull().default("flat-v1"),
    status: text("status", { enum: approvalRequestStatusValues })
      .notNull()
      .default("pending"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (t) => [
    uniqueIndex("approval_active_subject_uniq")
      .on(t.tenantId, t.subjectType, t.subjectId)
      .where(sql`${t.status} = 'pending'`),
    index("approval_queue_idx").on(
      t.tenantId,
      t.status,
      sql`${t.createdAt} DESC`,
    ),
    check(
      "approval_amount_safe_int",
      sql.raw(`"amount_minor" > 0 AND "amount_minor" <= ${MAX_SAFE}`),
    ),
    check("approval_exponent_check", sql.raw(`"minor_unit_exponent" IN (0, 2, 3)`)),
    check("approval_hash_len_check", sql.raw(`length("payload_hash") = 64`)),
    check(
      "approval_sod_check",
      sql.raw(`"checker_user_id" IS NULL OR "checker_user_id" <> "maker_user_id"`),
    ),
    check(
      "approval_currency_iso_check",
      sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`),
    ),
    check(
      "approval_status_chk",
      sql.raw(
        `"status" IN ('pending','approved','rejected','invalidated','expired','cancelled')`,
      ),
    ),
  ],
);

export const tenantTransferLimits = sqliteTable(
  "tenant_transfer_limits",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    currency: text("currency").notNull(),
    perTxLimitMinor: integer("per_tx_limit_minor").notNull(),
    dailyLimitMinor: integer("daily_limit_minor").notNull(),
    approvalThresholdMinor: integer("approval_threshold_minor").notNull(),
    updatedByUserId: text("updated_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (t) => [
    uniqueIndex("limits_tenant_currency_uidx").on(t.tenantId, t.currency),
    check(
      "limits_currency_check",
      sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`),
    ),
    check(
      "limits_per_tx_safe",
      sql.raw(
        `typeof("per_tx_limit_minor") = 'integer' AND "per_tx_limit_minor" >= 0 AND "per_tx_limit_minor" <= ${MAX_SAFE}`,
      ),
    ),
    check(
      "limits_daily_safe",
      sql.raw(
        `typeof("daily_limit_minor") = 'integer' AND "daily_limit_minor" >= "per_tx_limit_minor" AND "daily_limit_minor" <= ${MAX_SAFE}`,
      ),
    ),
    check(
      "limits_approval_safe",
      sql.raw(
        `typeof("approval_threshold_minor") = 'integer' AND "approval_threshold_minor" >= 0 AND "approval_threshold_minor" <= "per_tx_limit_minor"`,
      ),
    ),
  ],
);
