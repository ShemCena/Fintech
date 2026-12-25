import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { fintechAccounts } from "./accounts";
import { tenants } from "./auth";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const kybApplicationStatusValues = [
  "draft",
  "submitted",
  "under_review",
  "approved",
  "action_required",
  "rejected",
] as const;

export const kybTierValues = [
  "unverified",
  "basic",
  "verified",
  "enhanced",
] as const;

export const kybApplications = sqliteTable(
  "kyb_applications",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    fintechAccountId: text("fintech_account_id")
      .notNull()
      .references(() => fintechAccounts.id, { onDelete: "restrict" }),
    crmTenantId: text("crm_tenant_id"),
    crmDealId: text("crm_deal_id"),
    crmCompanyId: text("crm_company_id"),
    legalName: text("legal_name").notNull(),
    countryCode: text("country_code").notNull().default("US"),
    registrationRefEncryptedId: text("registration_ref_encrypted_id"),
    beneficialOwnerCount: integer("beneficial_owner_count").notNull().default(1),
    status: text("status", { enum: kybApplicationStatusValues })
      .notNull()
      .default("draft"),
    tier: text("tier", { enum: kybTierValues })
      .notNull()
      .default("unverified"),
    reasonCode: text("reason_code"),
    providerName: text("provider_name"),
    providerRef: text("provider_ref"),
    idempotencyKey: text("idempotency_key"),
    version: integer("version").notNull().default(1),
    submittedAt: integer("submitted_at", { mode: "timestamp_ms" }),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (t) => [
    uniqueIndex("kyb_crm_deal_uidx")
      .on(t.crmTenantId, t.crmDealId)
      .where(sql`${t.crmTenantId} IS NOT NULL AND ${t.crmDealId} IS NOT NULL`),
    index("kyb_tenant_status_idx").on(
      t.tenantId,
      t.status,
      sql`${t.createdAt} DESC`,
    ),
    index("kyb_tenant_acct_idx").on(t.tenantId, t.fintechAccountId),
    check(
      "kyb_status_chk",
      sql.raw(
        `"status" IN ('draft','submitted','under_review','approved','action_required','rejected')`,
      ),
    ),
    check(
      "kyb_tier_chk",
      sql.raw(`"tier" IN ('unverified','basic','verified','enhanced')`),
    ),
    check(
      "kyb_country_chk",
      sql.raw(`length("country_code") = 2 AND "country_code" = upper("country_code")`),
    ),
  ],
);
