import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
  readJsonBody,
  requireIdempotencyKey,
} from "@/modules/core-runtime";
import {
  listKybPage,
  submitKybApplication,
  submitKybSchema,
} from "@/modules/kyc-kyb-onboarding";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "kyb:read");

    const page = parsePageParams(req.nextUrl.searchParams);
    const result = await listKybPage({ batch, tenantId, page });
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
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "kyb:review");

    const idempotencyKey = requireIdempotencyKey(req);
    const input = submitKybSchema.parse(await readJsonBody(req));
    const result = await submitKybApplication({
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
