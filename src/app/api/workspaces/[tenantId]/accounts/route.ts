import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import {
  createAccount,
  createAccountSchema,
  listAccountsPage,
} from "@/modules/accounts-wallets";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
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

    const page = parsePageParams(req.nextUrl.searchParams);
    const sp = req.nextUrl.searchParams;
    const q = sp.get("q")?.trim() || undefined;
    const statusRaw = sp.get("status");
    const status =
      statusRaw === "pending" ||
      statusRaw === "active" ||
      statusRaw === "frozen" ||
      statusRaw === "closed"
        ? statusRaw
        : undefined;
    const kycRaw = sp.get("kycStatus");
    const kycStatus =
      kycRaw === "not_started" ||
      kycRaw === "draft" ||
      kycRaw === "submitted" ||
      kycRaw === "under_review" ||
      kycRaw === "approved" ||
      kycRaw === "action_required" ||
      kycRaw === "rejected"
        ? kycRaw
        : undefined;
    const result = await listAccountsPage({ batch, tenantId, page, q, status, kycStatus });
    return jsonOk(result, correlationId);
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
    const input = createAccountSchema.parse(await readJsonBody(req));
    const result = await createAccount({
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
