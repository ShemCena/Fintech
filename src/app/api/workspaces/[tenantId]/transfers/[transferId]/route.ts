import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { fromDbInt } from "@/lib/codecs";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  getCorrelationId,
  handleRouteError,
  jsonOk,
} from "@/modules/core-runtime";
import { getTransferWithEvents } from "@/modules/transfers-payouts";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; transferId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId, transferId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "transfer:read");

    const { transfer, events } = await getTransferWithEvents(
      batch,
      tenantId,
      transferId,
    );

    return jsonOk(
      {
        transfer: {
          id: transfer.id,
          tenantId: transfer.tenant_id,
          kind: transfer.kind,
          status: transfer.status,
          sourceWalletId: transfer.source_wallet_id,
          destinationWalletId: transfer.destination_wallet_id,
          externalBeneficiaryRef: transfer.external_beneficiary_ref,
          amountMinor: fromDbInt(transfer.amount_minor, "amount_minor").toString(),
          currency: transfer.currency,
          minorUnitExponent: transfer.minor_unit_exponent,
          payloadHash: transfer.payload_hash,
          requiresApproval: Boolean(transfer.requires_approval),
          makerUserId: transfer.maker_user_id,
          approvalId: transfer.approval_id,
          providerTransferRef: transfer.provider_transfer_ref,
          providerSettlementRef: transfer.provider_settlement_ref,
          failureCode: transfer.failure_code,
          memo: transfer.memo,
          version: transfer.version,
          aggregateVersion: transfer.aggregate_version,
          createdAtMs: transfer.created_at,
          updatedAtMs: transfer.updated_at,
        },
        events: events.map((ev) => ({
          id: ev.id,
          tenantId: ev.tenant_id,
          transferId: ev.transfer_id,
          fromStatus: ev.from_status,
          toStatus: ev.to_status,
          aggregateVersion: ev.aggregate_version,
          actorType: ev.actor_type,
          actorId: ev.actor_id,
          actorUserId: ev.actor_type === "user" ? ev.actor_id : null,
          reason: ev.reason,
          journalId: ev.journal_id,
          correlationId: ev.correlation_id,
          occurredAt: new Date(ev.occurred_at).toISOString(),
          occurredAtMs: ev.occurred_at,
          metadata: {
            actorType: ev.actor_type,
            journalId: ev.journal_id,
            correlationId: ev.correlation_id,
          },
        })),
      },
      correlationId,
    );
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
