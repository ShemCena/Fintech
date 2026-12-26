import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";
import {
  getKybApplication,
  transitionKybApplication,
  transitionKybSchema,
} from "@/modules/kyc-kyb-onboarding";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; applicationId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId, applicationId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "kyb:read");

    const app = await getKybApplication(batch, tenantId, applicationId);
    return jsonOk(app, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; applicationId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const { tenantId, applicationId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "kyb:review");

    const input = transitionKybSchema.parse(await readJsonBody(req));
    const app = await transitionKybApplication({
      batch,
      actor,
      applicationId,
      input,
      correlationId,
    });
    return jsonOk(app, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
