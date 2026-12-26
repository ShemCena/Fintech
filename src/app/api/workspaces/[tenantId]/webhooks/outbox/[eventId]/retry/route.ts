import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
} from "@/modules/core-runtime";
import { requeueDlqEvent } from "@/modules/webhooks-events";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; eventId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req, { requireJsonContentType: false });
    const { tenantId, eventId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "integration:retry");

    const updated = await requeueDlqEvent({
      batch,
      actor,
      eventId,
      correlationId,
    });
    return jsonOk(updated, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
