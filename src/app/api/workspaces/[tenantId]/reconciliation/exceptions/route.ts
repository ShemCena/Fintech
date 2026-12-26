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
  listReconciliationExceptions,
  type ReconExceptionStatus,
  type ReconLevel,
  type ReconSeverity,
} from "@/modules/reconciliation-audit";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "recon:read");

    const page = parsePageParams(req.nextUrl.searchParams);
    const sp = req.nextUrl.searchParams;
    const statusRaw = sp.get("status");
    const severityRaw = sp.get("severity");
    const levelRaw = sp.get("level");

    const status =
      statusRaw === "open" ||
      statusRaw === "investigating" ||
      statusRaw === "resolved" ||
      statusRaw === "waived"
        ? (statusRaw as ReconExceptionStatus)
        : undefined;
    const severity =
      severityRaw === "critical" ||
      severityRaw === "high" ||
      severityRaw === "medium" ||
      severityRaw === "low"
        ? (severityRaw as ReconSeverity)
        : undefined;
    const level =
      levelRaw === "L1_ledger" ||
      levelRaw === "L2_projection" ||
      levelRaw === "L3_external"
        ? (levelRaw as ReconLevel)
        : undefined;

    const q = sp.get("q")?.trim() || undefined;
    const items = await listReconciliationExceptions(batch, {
      tenantId,
      status,
      severity,
      level,
      q,
      limit: page.limit,
    });
    return jsonOk({ items }, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
