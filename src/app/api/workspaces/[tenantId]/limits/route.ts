import { getBatchPort } from "@/db";
import { requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";
import { listLimits, upsertLimit } from "@/modules/risk-and-approvals";

export async function GET(
  request: Request,
  context: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(request);
  try {
    const { tenantId } = await context.params;
    const actor = await requireTenantActor(request, tenantId);
    const items = await listLimits(getBatchPort(), actor);
    return jsonOk({ items }, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}

async function handleUpsert(
  request: Request,
  context: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(request);
  try {
    assertValidMutationRequest(request);
    const { tenantId } = await context.params;
    const actor = await requireTenantActor(request, tenantId);
    const rawBody = await readJsonBody(request);
    const saved = await upsertLimit({
      batch: getBatchPort(),
      actor,
      rawBody,
      correlationId,
    });
    return jsonOk(saved, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}

export const PUT = handleUpsert;
export const PATCH = handleUpsert;
