import { z } from "zod";
import { getBatchPort } from "@/db";
import { requireTenantActor } from "@/modules/auth-rbac";
import {
  AppError,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
} from "@/modules/core-runtime";
import {
  listApprovals,
  type ApprovalRequestStatus,
} from "@/modules/risk-and-approvals";

const statusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "invalidated",
  "expired",
  "cancelled",
]);

export async function GET(
  request: Request,
  context: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(request);
  try {
    const { tenantId } = await context.params;
    const actor = await requireTenantActor(request, tenantId);
    const url = new URL(request.url);
    const page = parsePageParams(url.searchParams);

    const rawStatus = url.searchParams.get("status");
    let status: ApprovalRequestStatus | undefined;
    if (rawStatus !== null && rawStatus !== "") {
      const parsed = statusSchema.safeParse(rawStatus);
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", "Invalid approval status filter");
      }
      status = parsed.data;
    }

    const result = await listApprovals({
      batch: getBatchPort(),
      actor,
      page,
      status,
    });
    return jsonOk(result, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
