import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { fintechRoleValues, roleListSql, tenants } from "./auth";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    actorUserId: text("actor_user_id"),
    actorRole: text("actor_role", { enum: fintechRoleValues }),
    actorApiKeyId: text("actor_api_key_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    diffSummary: text("diff_summary", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    correlationId: text("correlation_id").notNull(),
    ipHash: text("ip_hash"),
    userAgent: text("user_agent"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check(
      "audit_logs_actor_role_chk",
      sql.raw(`"actor_role" IS NULL OR "actor_role" IN (${roleListSql})`),
    ),
    check(
      "audit_logs_diff_json_chk",
      sql.raw(`json_valid("diff_summary") AND json_type("diff_summary") = 'object'`),
    ),
    index("audit_logs_tenant_created_id_idx").on(
      t.tenantId,
      sql`${t.createdAt} DESC`,
      sql`${t.id} DESC`,
    ),
    index("audit_logs_tenant_entity_idx").on(
      t.tenantId,
      t.entityType,
      t.entityId,
      sql`${t.createdAt} DESC`,
    ),
  ],
);

export type AuditLogRow = typeof auditLogs.$inferSelect;
export type NewAuditLogRow = typeof auditLogs.$inferInsert;
