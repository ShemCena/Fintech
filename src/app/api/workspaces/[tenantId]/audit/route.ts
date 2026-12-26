import { getBatchPort } from "@/db";
import { listAuditFeed } from "@/modules/audit-compliance";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
} from "@/modules/core-runtime";

export async function GET(
  request: Request,
  context: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(request);
  try {
    const { tenantId } = await context.params;
    const actor = await requireTenantActor(request, tenantId);
    requirePermission(actor, "audit:read");

    const url = new URL(request.url);
    const page = parsePageParams(url.searchParams);
    const entityType = url.searchParams.get("entityType") ?? undefined;
    const entityId = url.searchParams.get("entityId") ?? undefined;
    const accountId = url.searchParams.get("accountId")?.trim() || undefined;

    const result = await listAuditFeed({
      batch: getBatchPort(),
      tenantId: actor.tenantId,
      page,
      entityType,
      entityId,
      accountId,
    });
    return jsonOk(result, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
