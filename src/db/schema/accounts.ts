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

export const fintechAccountStatusValues = [
  "pending",
  "active",
  "frozen",
  "closed",
] as const;

export const kycStatusValues = [
  "not_started",
  "draft",
  "submitted",
  "under_review",
  "approved",
  "action_required",
  "rejected",
] as const;

export const fintechAccounts = sqliteTable(
  "fintech_accounts",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    crmTenantId: text("crm_tenant_id"),
    crmCompanyId: text("crm_company_id"),
    crmDealId: text("crm_deal_id"),
    displayName: text("display_name").notNull(),
    status: text("status", { enum: fintechAccountStatusValues })
      .notNull()
      .default("pending"),
    kycStatus: text("kyc_status", { enum: kycStatusValues })
      .notNull()
      .default("not_started"),
    kycTier: text("kyc_tier").notNull().default("none"),
    aggregateVersion: integer("aggregate_version").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("fa_crm_deal_uidx")
      .on(t.crmTenantId, t.crmDealId)
      .where(sql`${t.crmTenantId} IS NOT NULL AND ${t.crmDealId} IS NOT NULL`),
    index("fa_tenant_status_idx").on(t.tenantId, t.status),
    index("fa_crm_company_idx").on(t.crmTenantId, t.crmCompanyId),
    check(
      "fa_status_chk",
      sql.raw(`"status" IN ('pending','active','frozen','closed')`),
    ),
    check(
      "fa_kyc_status_chk",
      sql.raw(
        `"kyc_status" IN ('not_started','draft','submitted','under_review','approved','action_required','rejected')`,
      ),
    ),
  ],
);

export const wallets = sqliteTable(
  "wallets",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    fintechAccountId: text("fintech_account_id")
      .notNull()
      .references(() => fintechAccounts.id, { onDelete: "restrict" }),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    status: text("status", { enum: ["active", "frozen", "closed"] })
      .notNull()
      .default("active"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("wallets_account_ccy_uidx").on(t.fintechAccountId, t.currency),
    index("wallets_tenant_ccy_idx").on(t.tenantId, t.currency),
    check(
      "wallets_ccy_chk",
      sql.raw(`length("currency") = 3 AND "currency" = upper("currency")`),
    ),
    check("wallets_exp_chk", sql.raw(`"minor_unit_exponent" IN (0, 2, 3)`)),
    check("wallets_status_chk", sql.raw(`"status" IN ('active','frozen','closed')`)),
  ],
);
