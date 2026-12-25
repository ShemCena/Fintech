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

export const outboxStatusValues = [
  "pending",
  "dispatching",
  "delivered",
  "retry_scheduled",
  "dlq",
] as const;

export const inboxStatusValues = [
  "applied",
  "ignored_stale",
  "ignored_duplicate",
  "failed_quarantined",
] as const;

export const outboxEvents = sqliteTable(
  "outbox_events",
  {
    id: text("id").primaryKey(), // Matches event_id (evt_<ULID>)
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    destination: text("destination").notNull(),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    aggregateVersion: integer("aggregate_version").notNull(),
    payloadJson: text("payload_json").notNull(),
    correlationId: text("correlation_id").notNull(),
    status: text("status", { enum: outboxStatusValues }).notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(6),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    lastHttpStatus: integer("last_http_status"),
    lastErrorCode: text("last_error_code"),
    lockedAt: integer("locked_at", { mode: "timestamp_ms" }),
    deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check(
      "outbox_status_chk",
      sql.raw(`"status" IN ('pending','dispatching','delivered','retry_scheduled','dlq')`),
    ),
    check("outbox_agg_version_chk", sql.raw(`"aggregate_version" >= 1`)),
    check(
      "outbox_payload_json_chk",
      sql.raw(`json_valid("payload_json") AND json_type("payload_json") = 'object'`),
    ),
    uniqueIndex("outbox_tenant_agg_version_uidx").on(
      t.tenantId,
      t.aggregateType,
      t.aggregateId,
      t.aggregateVersion,
    ),
    index("outbox_dispatch_poll_idx").on(t.status, t.nextAttemptAt, t.createdAt),
    index("outbox_tenant_status_idx").on(t.tenantId, t.status, sql`${t.createdAt} DESC`),
  ],
);

export const aggregateVersions = sqliteTable(
  "aggregate_versions",
  {
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    currentVersion: integer("current_version").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("aggregate_versions_pk_uidx").on(
      t.tenantId,
      t.aggregateType,
      t.aggregateId,
    ),
    check("aggregate_versions_nonneg_chk", sql.raw(`"current_version" >= 0`)),
  ],
);

export const inboxEvents = sqliteTable(
  "inbox_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    aggregateVersion: integer("aggregate_version").notNull(),
    payloadHash: text("payload_hash").notNull(),
    correlationId: text("correlation_id").notNull(),
    status: text("status", { enum: inboxStatusValues }).notNull(),
    errorCode: text("error_code"),
    gapDetected: integer("gap_detected", { mode: "boolean" }).notNull().default(false),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check(
      "inbox_status_chk",
      sql.raw(`"status" IN ('applied','ignored_stale','ignored_duplicate','failed_quarantined')`),
    ),
    check("inbox_payload_hash_chk", sql.raw(`length("payload_hash") = 64`)),
    uniqueIndex("inbox_tenant_source_event_uidx").on(t.tenantId, t.source, t.eventId),
    index("inbox_tenant_received_idx").on(
      t.tenantId,
      sql`${t.receivedAt} DESC`,
      sql`${t.id} DESC`,
    ),
  ],
);

export const syncAggregateCursors = sqliteTable(
  "sync_aggregate_cursors",
  {
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    lastAppliedVersion: integer("last_applied_version").notNull(),
    lastEventId: text("last_event_id").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("sync_cursors_pk_uidx").on(
      t.tenantId,
      t.source,
      t.aggregateType,
      t.aggregateId,
    ),
    check("sync_cursors_version_chk", sql.raw(`"last_applied_version" >= 1`)),
  ],
);

export const webhookEndpoints = sqliteTable(
  "webhook_endpoints",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    eventsJson: text("events_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    signingSecretCiphertext: text("signing_secret_ciphertext").notNull(),
    signingSecretKeyVersion: integer("signing_secret_key_version").notNull().default(1),
    previousSecretCiphertext: text("previous_secret_ciphertext"),
    previousSecretKeyVersion: integer("previous_secret_key_version"),
    previousSecretExpiresAt: integer("previous_secret_expires_at", {
      mode: "timestamp_ms",
    }),
    secretPrefix: text("secret_prefix").notNull(),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    lastDeliveryStatus: integer("last_delivery_status"),
    lastDeliveredAt: integer("last_delivered_at", { mode: "timestamp_ms" }),
    createdByUserId: text("created_by_user_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    check(
      "webhook_endpoints_events_json_chk",
      sql.raw(`json_valid("events_json") AND json_type("events_json") = 'array'`),
    ),
    index("webhook_endpoints_tenant_active_idx").on(t.tenantId, t.isActive),
  ],
);
