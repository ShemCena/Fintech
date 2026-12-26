import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import { MockPayoutProvider } from "@/lib/providers/payout";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
  readJsonBody,
} from "@/modules/core-runtime";
import {
  listReconciliationRuns,
  runReconciliation,
  type ReconLevel,
} from "@/modules/reconciliation-audit";

const triggerRunSchema = z.strictObject({
  level: z.enum(["L1_ledger", "L2_projection", "L3_external"]),
  windowStartMs: z.number().int().positive().optional(),
  windowEndMs: z.number().int().positive().optional(),
  stuckTransferCutoffMs: z.number().int().positive().optional(),
});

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
    const levelParam = req.nextUrl.searchParams.get("level");
    const level =
      levelParam === "L1_ledger" ||
      levelParam === "L2_projection" ||
      levelParam === "L3_external"
        ? (levelParam as ReconLevel)
        : undefined;

    const items = await listReconciliationRuns(batch, {
      tenantId,
      level,
      limit: page.limit,
    });
    return jsonOk({ items }, correlationId);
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
    requirePermission(actor, "recon:run");

    const input = triggerRunSchema.parse(await readJsonBody(req));
    const result = await runReconciliation(batch, {
      tenantId,
      level: input.level,
      triggeredBy: actor.userId,
      correlationId,
      windowStartMs: input.windowStartMs,
      windowEndMs: input.windowEndMs,
      stuckTransferCutoffMs: input.stuckTransferCutoffMs,
      settlementSource:
        input.level === "L3_external"
          ? (() => {
              const provider = new MockPayoutProvider({ sandboxMode: true });
              return {
                providerName: provider.name,
                simulated: true,
                listSettlements: (sinceIso: string, untilIso: string) =>
                  provider.listSettlements(sinceIso, untilIso),
              };
            })()
          : undefined,
    });
    return jsonOk(result, correlationId, { status: 201 });
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
