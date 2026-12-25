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
import { ledgerAccounts, ledgerHolds, ledgerJournals } from "./ledger";

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const MAX_SAFE = 9007199254740991;

export const transferStatusValues = [
  "draft",
  "initiated",
  "pending_approval",
  "authorized",
  "processing",
  "cancellation_pending",
  "settled",
  "failed",
  "cancelled",
] as const;

export type TransferStatus = (typeof transferStatusValues)[number];

export const transferKindValues = ["internal", "external_payout"] as const;
export type TransferKind = (typeof transferKindValues)[number];

export const transferEventActorTypeValues = [
  "user",
  "system",
  "provider_webhook",
] as const;

export const transfers = sqliteTable(
  "transfers",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: transferKindValues }).notNull(),
    status: text("status", { enum: transferStatusValues })
      .notNull()
      .default("draft"),
    sourceWalletId: text("source_wallet_id").notNull(),
    sourceAvailableAccountId: text("source_available_account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    sourceHeldAccountId: text("source_held_account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    destinationWalletId: text("destination_wallet_id"),
    destinationAccountId: text("destination_account_id").references(
      () => ledgerAccounts.id,
      { onDelete: "restrict" },
    ),
    externalBeneficiaryRef: text("external_beneficiary_ref"),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    payloadHash: text("payload_hash").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requiresApproval: integer("requires_approval", { mode: "boolean" })
      .notNull()
      .default(false),
    makerUserId: text("maker_user_id").notNull(),
    approvalId: text("approval_id"),
    approvedPayloadHash: text("approved_payload_hash"),
    holdId: text("hold_id").references(() => ledgerHolds.id, {
      onDelete: "restrict",
    }),
    holdJournalId: text("hold_journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    settlementJournalId: text("settlement_journal_id").references(
      () => ledgerJournals.id,
      { onDelete: "restrict" },
    ),
    releaseJournalId: text("release_journal_id").references(
      () => ledgerJournals.id,
      { onDelete: "restrict" },
    ),
    providerName: text("provider_name"),
    providerTransferRef: text("provider_transfer_ref"),
    providerSettlementRef: text("provider_settlement_ref"),
    failureCode: text("failure_code"),
    failureReason: text("failure_reason"),
    memo: text("memo"),
    version: integer("version").notNull().default(1),
    aggregateVersion: integer("aggregate_version").notNull().default(1),
    authorizedAt: integer("authorized_at", { mode: "timestamp_ms" }),
    dispatchedAt: integer("dispatched_at", { mode: "timestamp_ms" }),
    settledAt: integer("settled_at", { mode: "timestamp_ms" }),
    failedAt: integer("failed_at", { mode: "timestamp_ms" }),
    cancelledAt: integer("cancelled_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (t) => [
    uniqueIndex("transfers_tenant_idem_uidx").on(t.tenantId, t.idempotencyKey),
    uniqueIndex("transfers_provider_ref_uidx")
      .on(t.providerName, t.providerTransferRef)
      .where(sql`${t.providerTransferRef} IS NOT NULL`),
    index("transfers_tenant_status_created_idx").on(
      t.tenantId,
      t.status,
      sql`${t.createdAt} DESC`,
    ),
    index("transfers_tenant_src_wallet_idx").on(t.tenantId, t.sourceWalletId),
    check(
      "tr_amount_bounds_chk",
      sql.raw(`"amount_minor" > 0 AND "amount_minor" <= ${MAX_SAFE}`),
    ),
    check("tr_payload_hash_chk", sql.raw(`length("payload_hash") = 64`)),
    check("tr_kind_chk", sql.raw(`"kind" IN ('internal','external_payout')`)),
    check(
      "tr_status_chk",
      sql.raw(
        `"status" IN ('draft','initiated','pending_approval','authorized','processing','cancellation_pending','settled','failed','cancelled')`,
      ),
    ),
    check(
      "tr_dest_chk",
      sql.raw(
        `("kind" = 'internal' AND "destination_wallet_id" IS NOT NULL AND "external_beneficiary_ref" IS NULL) OR ("kind" = 'external_payout' AND "external_beneficiary_ref" IS NOT NULL)`,
      ),
    ),
    check(
      "tr_version_chk",
      sql.raw(`"version" >= 1 AND "aggregate_version" >= 1`),
    ),
    check(
      "tr_settled_chk",
      sql.raw(
        `"status" != 'settled' OR ("settlement_journal_id" IS NOT NULL AND "settled_at" IS NOT NULL)`,
      ),
    ),
  ],
);

export const transferEvents = sqliteTable(
  "transfer_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    transferId: text("transfer_id")
      .notNull()
      .references(() => transfers.id, { onDelete: "restrict" }),
    fromStatus: text("from_status", { enum: transferStatusValues }),
    toStatus: text("to_status", { enum: transferStatusValues }).notNull(),
    aggregateVersion: integer("aggregate_version").notNull(),
    actorType: text("actor_type", {
      enum: transferEventActorTypeValues,
    }).notNull(),
    actorId: text("actor_id"),
    reason: text("reason"),
    journalId: text("journal_id").references(() => ledgerJournals.id, {
      onDelete: "restrict",
    }),
    correlationId: text("correlation_id").notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (t) => [
    uniqueIndex("transfer_events_agg_ver_uidx").on(
      t.transferId,
      t.aggregateVersion,
    ),
    index("transfer_events_tenant_tr_idx").on(
      t.tenantId,
      t.transferId,
      sql`${t.aggregateVersion} ASC`,
    ),
  ],
);
