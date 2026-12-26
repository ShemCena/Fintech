import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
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
    const sp = req.nextUrl.searchParams;
    const q = sp.get("q")?.trim() || undefined;
    const statusRaw = sp.get("status");
    const status =
      statusRaw === "draft" ||
      statusRaw === "submitted" ||
      statusRaw === "under_review" ||
      statusRaw === "approved" ||
      statusRaw === "action_required" ||
      statusRaw === "rejected"
        ? statusRaw
        : undefined;
    const result = await listKybPage({ batch, tenantId, page, q, status });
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
