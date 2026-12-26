import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import {
  getAccountWithWallets,
  updateAccountStatus,
  updateAccountStatusSchema,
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
  ctx: { params: Promise<{ tenantId: string; accountId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId, accountId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "account:read");

    const account = await getAccountWithWallets(batch, tenantId, accountId);
    return jsonOk(account, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; accountId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const { tenantId, accountId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    const input = updateAccountStatusSchema.parse(await readJsonBody(req));
    requirePermission(
      actor,
      input.status === "frozen" ? "account:freeze" : "account:write",
    );

    const account = await updateAccountStatus({
      batch,
      actor,
      accountId,
      input,
      correlationId,
    });
    return jsonOk(account, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
