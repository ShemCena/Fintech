import { randomBytes } from "node:crypto";
import type { CrmToFintechEvent } from "@contracts/v1";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { getCurrencyMeta } from "@/lib/money";
import {
  buildCreateWalletWithLedgerStatements,
  buildInsertAccountStatement,
  findAccountByCrmDeal,
} from "@/modules/accounts-wallets";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import { buildOutboxEnqueueStatements } from "@/modules/core-runtime";
import {
  processInboundEventAtomically,
  type InboxProcessOutcome,
} from "@/modules/webhooks-events";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function makeEventId(): string {
  const bytes = randomBytes(26);
  let out = "evt_";
  for (let i = 0; i < 26; i++) {
    out += CROCKFORD[(bytes[i] ?? 0) & 31];
  }
  return out;
}

/**
 * Handles validated inbound CRM -> Fintech events (`crm.deal.closed_won`, `crm.company.updated`).
 * - `crm.deal.closed_won`: creates idempotent draft business account + wallet + pending KYB case
 *   and emits `fintech.account.created` back to CRM inside the same `db.batch()`.
 * - `crm.company.updated`: updates display_name only (never mutates legal KYB name/tax entity).
 */
export async function handleCrmIntegrationEvent(params: {
  batch: DbBatchPort;
  fintechTenantId: string;
  event: CrmToFintechEvent;
  payloadHash: string;
  nowMs?: number;
}): Promise<InboxProcessOutcome> {
  const { event } = params;
  return processInboundEventAtomically({
    batch: params.batch,
    tenantId: params.fintechTenantId,
    source: "crm",
    eventId: event.event_id,
    eventType: event.event_type,
    aggregateType: event.aggregate_type,
    aggregateId: event.aggregate_id,
    aggregateVersion: event.aggregate_version,
    payloadHash: params.payloadHash,
    correlationId: event.correlation_id,
    nowMs: params.nowMs,
    apply: async ({ nowMs }): Promise<BatchableStatement[]> => {
      if (event.event_type === "crm.deal.closed_won") {
        const existing = await findAccountByCrmDeal(
          params.batch,
          event.crm_tenant_id,
          event.data.crm_deal_id,
        );
        if (existing) {
          return [];
        }

        const accountId = crypto.randomUUID();
        const walletId = crypto.randomUUID();
        const kybId = crypto.randomUUID();
        const meta = getCurrencyMeta(event.data.currency);
        const outboxEventId = makeEventId();
        const iso = new Date(nowMs).toISOString();

        const auditStmt = await buildAuditInsertStatement({
          tenantId: params.fintechTenantId,
          actorUserId: null,
          actorRole: "INTEGRATION",
          action: "crm.deal_onboarded",
          entityType: "fintech_account",
          entityId: accountId,
          diffSummary: {
            crmDealId: event.data.crm_deal_id,
            crmCompanyId: event.data.crm_company_id,
            currency: meta.code,
          },
          correlationId: event.correlation_id,
          createdAtMs: nowMs,
        });

        return [
          buildInsertAccountStatement({
            id: accountId,
            tenantId: params.fintechTenantId,
            crmTenantId: event.crm_tenant_id,
            crmCompanyId: event.data.crm_company_id,
            crmDealId: event.data.crm_deal_id,
            displayName: event.data.company_name,
            status: "pending",
            nowMs,
          }),
          ...buildCreateWalletWithLedgerStatements({
            walletId,
            tenantId: params.fintechTenantId,
            fintechAccountId: accountId,
            currency: meta.code,
            minorUnitExponent: meta.minorUnitExponent,
            availableLedgerAccountId: crypto.randomUUID(),
            heldLedgerAccountId: crypto.randomUUID(),
            nowMs,
          }),
          {
            sql: `INSERT INTO "kyb_applications" (
                    "id", "tenant_id", "fintech_account_id", "crm_tenant_id", "crm_deal_id", "crm_company_id",
                    "legal_name", "country_code", "beneficial_owner_count", "status", "tier",
                    "version", "created_at", "updated_at"
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, 'US', 1, 'draft', 'unverified', 1, ?, ?)
                  ON CONFLICT ("crm_tenant_id", "crm_deal_id") WHERE "crm_tenant_id" IS NOT NULL AND "crm_deal_id" IS NOT NULL DO NOTHING`,
            params: [
              kybId,
              params.fintechTenantId,
              accountId,
              event.crm_tenant_id,
              event.data.crm_deal_id,
              event.data.crm_company_id,
              event.data.company_name,
              nowMs,
              nowMs,
            ],
          },
          ...buildOutboxEnqueueStatements({
            eventId: outboxEventId,
            tenantId: params.fintechTenantId,
            destination: "crm",
            eventType: "fintech.account.created",
            aggregateType: "fintech_account",
            aggregateId: accountId,
            aggregateVersion: 1,
            correlationId: event.correlation_id,
            nowMs,
            payloadJson: JSON.stringify({
              event_id: outboxEventId,
              event_type: "fintech.account.created",
              schema_version: "1",
              occurred_at: iso,
              source: "fintech",
              tenant_id: params.fintechTenantId,
              crm_tenant_id: event.crm_tenant_id,
              aggregate_type: "fintech_account",
              aggregate_id: accountId,
              aggregate_version: 1,
              correlation_id: event.correlation_id,
              data: {
                fintech_account_id: accountId,
                crm_company_id: event.data.crm_company_id,
                crm_deal_id: event.data.crm_deal_id,
                external_source: "fintech",
                status: "pending",
                primary_currency: meta.code,
                minor_unit_exponent: meta.minorUnitExponent,
                opened_at: null,
              },
            }),
          }),
          auditStmt,
        ];
      }

      // crm.company.updated: mirror display metadata only (never alter legal KYB name).
      return [
        {
          sql: `UPDATE "fintech_accounts"
                SET "display_name" = ?, "updated_at" = ?
                WHERE "tenant_id" = ? AND "crm_tenant_id" = ? AND "crm_company_id" = ?`,
          params: [
            event.data.name,
            nowMs,
            params.fintechTenantId,
            event.crm_tenant_id,
            event.data.crm_company_id,
          ],
        },
      ];
    },
  });
}

export function buildVolumeRollupOutboxStatements(params: {
  tenantId: string;
  crmTenantId: string;
  crmCompanyId: string;
  fintechAccountId: string;
  periodKey: string;
  periodStartIso: string;
  periodEndIso: string;
  currency: string;
  minorUnitExponent: 0 | 2 | 3;
  settledVolumeMinor: bigint;
  settledPayoutVolumeMinor: bigint;
  txCount: number;
  aggregateVersion: number;
  correlationId: string;
  nowMs?: number;
}) {
  const nowMs = params.nowMs ?? Date.now();
  const eventId = makeEventId();
  const iso = new Date(nowMs).toISOString();
  return buildOutboxEnqueueStatements({
    eventId,
    tenantId: params.tenantId,
    destination: "crm",
    eventType: "fintech.volume.rolled_up",
    aggregateType: "account_volume",
    aggregateId: `${params.fintechAccountId}:${params.periodKey}`,
    aggregateVersion: params.aggregateVersion,
    correlationId: params.correlationId,
    nowMs,
    payloadJson: JSON.stringify({
      event_id: eventId,
      event_type: "fintech.volume.rolled_up",
      schema_version: "1",
      occurred_at: iso,
      source: "fintech",
      tenant_id: params.tenantId,
      crm_tenant_id: params.crmTenantId,
      aggregate_type: "account_volume",
      aggregate_id: `${params.fintechAccountId}:${params.periodKey}`,
      aggregate_version: params.aggregateVersion,
      correlation_id: params.correlationId,
      data: {
        fintech_account_id: params.fintechAccountId,
        crm_company_id: params.crmCompanyId,
        period_key: params.periodKey,
        period_start: params.periodStartIso,
        period_end: params.periodEndIso,
        currency: params.currency,
        minor_unit_exponent: params.minorUnitExponent,
        settled_volume_minor: params.settledVolumeMinor.toString(),
        settled_payout_volume_minor: params.settledPayoutVolumeMinor.toString(),
        tx_count: params.txCount,
        computed_at: iso,
      },
    }),
  });
}

export function buildMilestoneOutboxStatements(params: {
  tenantId: string;
  crmTenantId: string;
  crmCompanyId: string;
  fintechAccountId: string;
  milestoneCode:
    | "first_deposit"
    | "first_payout"
    | "volume_10k_usd_eq"
    | "volume_100k_usd_eq"
    | "volume_1m_usd_eq";
  currency: string;
  minorUnitExponent: 0 | 2 | 3;
  amountMinor: bigint;
  aggregateVersion: number;
  correlationId: string;
  nowMs?: number;
}) {
  const nowMs = params.nowMs ?? Date.now();
  const eventId = makeEventId();
  const iso = new Date(nowMs).toISOString();
  return buildOutboxEnqueueStatements({
    eventId,
    tenantId: params.tenantId,
    destination: "crm",
    eventType: "fintech.milestone.reached",
    aggregateType: "account_milestone",
    aggregateId: `${params.fintechAccountId}:${params.milestoneCode}`,
    aggregateVersion: params.aggregateVersion,
    correlationId: params.correlationId,
    nowMs,
    payloadJson: JSON.stringify({
      event_id: eventId,
      event_type: "fintech.milestone.reached",
      schema_version: "1",
      occurred_at: iso,
      source: "fintech",
      tenant_id: params.tenantId,
      crm_tenant_id: params.crmTenantId,
      aggregate_type: "account_milestone",
      aggregate_id: `${params.fintechAccountId}:${params.milestoneCode}`,
      aggregate_version: params.aggregateVersion,
      correlation_id: params.correlationId,
      data: {
        fintech_account_id: params.fintechAccountId,
        crm_company_id: params.crmCompanyId,
        milestone_code: params.milestoneCode,
        currency: params.currency,
        minor_unit_exponent: params.minorUnitExponent,
        amount_minor: params.amountMinor.toString(),
        reached_at: iso,
      },
    }),
  });
}
