import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import {
  requirePermission,
  requireRecentAuth,
  requireTenantActor,
} from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  readJsonBody,
  requireIdempotencyKey,
} from "@/modules/core-runtime";
import { reverseJournal } from "@/modules/double-entry-ledger";

const reverseBodySchema = z.strictObject({
  reason: z.string().trim().min(3).max(280),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; journalId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const { tenantId, journalId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "ledger:reverse");
    requireRecentAuth(actor, { maxAgeSeconds: 300 });

    const idempotencyKey = requireIdempotencyKey(req);
    const input = reverseBodySchema.parse(await readJsonBody(req));

    const result = await reverseJournal(batch, {
      tenantId,
      journalId,
      idempotencyKey,
      reason: input.reason,
      actorUserId: actor.userId,
      correlationId,
    });

    return jsonOk(
      {
        journalId: result.journalId,
        reversesJournalId: journalId,
        currency: result.currency,
        totalMinor: result.totalMinor.toString(),
        entryCount: result.entryCount,
      },
      correlationId,
      { status: 201 },
    );
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
