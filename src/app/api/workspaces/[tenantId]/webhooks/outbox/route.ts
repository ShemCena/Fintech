import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
} from "@/modules/core-runtime";
import {
  getSyncHealthSummary,
  listOutboxPage,
  type OutboxStatus,
} from "@/modules/webhooks-events";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "integration:read");

    const page = parsePageParams(req.nextUrl.searchParams);
    const status = (req.nextUrl.searchParams.get("status") ?? undefined) as
      | OutboxStatus
      | undefined;
    const q = req.nextUrl.searchParams.get("q")?.trim() || undefined;

    const [feed, health] = await Promise.all([
      listOutboxPage({ batch, tenantId, status, q, page }),
      getSyncHealthSummary(batch, tenantId),
    ]);

    return jsonOk({ ...feed, health }, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
