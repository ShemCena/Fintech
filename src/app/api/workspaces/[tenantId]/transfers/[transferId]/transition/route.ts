import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import { fromDbInt } from "@/lib/codecs";
import { createMockPayoutProvider } from "@/lib/providers/payout";
import {
  requirePermission,
  requireRecentAuth,
  requireTenantActor,
} from "@/modules/auth-rbac";
import {
  getCorrelationId,
  getEnv,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";
import {
  transitionTransfer,
  type TransferAction,
} from "@/modules/transfers-payouts";

const transitionBodySchema = z.strictObject({
  action: z.enum([
    "edit_draft",
    "submit",
    "route_approval",
    "auto_authorize",
    "approve",
    "reject",
    "cancel",
    "dispatch",
    "request_cancel",
  ]),
  reason: z.string().max(280).nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
  edit: z
    .strictObject({
      amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),
      memo: z.string().max(280).nullable().optional(),
      externalBeneficiaryRef: z.string().min(3).max(200).nullable().optional(),
    })
    .optional(),
  approval: z
    .strictObject({
      approvalId: z.string().uuid(),
      approvedPayloadHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .optional(),
});

function requiredPermissionForAction(action: TransferAction) {
  switch (action) {
    case "approve":
    case "reject":
      return "transfer:approve" as const;
    case "cancel":
    case "request_cancel":
      return "transfer:cancel" as const;
    case "edit_draft":
      return "transfer:draft" as const;
    default:
      return "transfer:initiate" as const;
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; transferId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId, transferId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    const input = transitionBodySchema.parse(await readJsonBody(req));

    requirePermission(actor, requiredPermissionForAction(input.action));
    if (input.action === "approve" || input.action === "dispatch") {
      requireRecentAuth(actor, { maxAgeSeconds: 300 });
    }

    const provider = getEnv().SANDBOX_MODE
      ? createMockPayoutProvider(true)
      : undefined;

    const updated = await transitionTransfer(batch, {
      tenantId,
      transferId,
      action: input.action,
      actorType: "user",
      actorId: actor.userId,
      reason: input.reason ?? null,
      correlationId,
      expectedVersion: input.expectedVersion,
      edit: input.edit
        ? {
            amountMinor: input.edit.amountMinor
              ? fromDbInt(BigInt(input.edit.amountMinor), "amountMinor")
              : undefined,
            memo: input.edit.memo,
            externalBeneficiaryRef: input.edit.externalBeneficiaryRef,
          }
        : undefined,
      approval: input.approval
        ? {
            approvalId: input.approval.approvalId,
            approvedPayloadHash: input.approval.approvedPayloadHash,
            checkerUserId: actor.userId,
          }
        : undefined,
      provider: provider,
    });

    return jsonOk(
      {
        id: updated.id,
        tenantId: updated.tenant_id,
        status: updated.status,
        amountMinor: fromDbInt(updated.amount_minor, "amount_minor").toString(),
        currency: updated.currency,
        version: updated.version,
        aggregateVersion: updated.aggregate_version,
        payloadHash: updated.payload_hash,
        providerTransferRef: updated.provider_transfer_ref,
        providerSettlementRef: updated.provider_settlement_ref,
        failureCode: updated.failure_code,
      },
      correlationId,
    );
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
