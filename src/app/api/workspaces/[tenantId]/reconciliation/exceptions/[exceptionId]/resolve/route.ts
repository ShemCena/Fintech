import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";
import { updateExceptionStatus } from "@/modules/reconciliation-audit";

const resolveSchema = z.strictObject({
  status: z.enum(["investigating", "resolved", "waived"]),
  resolutionNote: z.string().trim().max(500).optional(),
  resolutionJournalId: z.string().uuid().optional(),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; exceptionId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const { tenantId, exceptionId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "recon:resolve");

    const input = resolveSchema.parse(await readJsonBody(req));
    const updated = await updateExceptionStatus(batch, {
      tenantId,
      exceptionId,
      nextStatus: input.status,
      actorUserId: actor.userId,
      resolutionNote: input.resolutionNote ?? null,
      resolutionJournalId: input.resolutionJournalId ?? null,
      correlationId,
    });
    return jsonOk({ exception: updated }, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
