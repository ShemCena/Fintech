import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import {
  getWallet,
  updateWalletStatus,
  updateWalletStatusSchema,
} from "@/modules/accounts-wallets";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; walletId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId, walletId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "account:read");

    const wallet = await getWallet(batch, tenantId, walletId);
    return jsonOk(wallet, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; walletId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const { tenantId, walletId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    const input = updateWalletStatusSchema.parse(await readJsonBody(req));
    requirePermission(
      actor,
      input.status === "frozen" ? "account:freeze" : "account:write",
    );

    const wallet = await updateWalletStatus({
      batch,
      actor,
      walletId,
      input,
      correlationId,
    });
    return jsonOk(wallet, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
