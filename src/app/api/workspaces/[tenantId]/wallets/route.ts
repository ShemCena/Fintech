import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import {
  createWallet,
  createWalletSchema,
  listWalletsDto,
} from "@/modules/accounts-wallets";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  readJsonBody,
  requireIdempotencyKey,
} from "@/modules/core-runtime";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "account:read");

    const accountId = req.nextUrl.searchParams.get("accountId") ?? undefined;
    const wallets = await listWalletsDto(batch, tenantId, accountId);
    return jsonOk({ items: wallets }, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "account:write");

    const idempotencyKey = requireIdempotencyKey(req);
    const input = createWalletSchema.parse(await readJsonBody(req));
    const result = await createWallet({
      batch,
      actor,
      input,
      idempotencyKey,
      correlationId,
    });
    return jsonOk(result.data, correlationId, {
      status: result.replayed ? 200 : result.status,
    });
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
