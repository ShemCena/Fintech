import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import { fromDbInt } from "@/lib/codecs";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
  readJsonBody,
  requireIdempotencyKey,
} from "@/modules/core-runtime";
import {
  listLedgerJournals,
  postJournalBatch,
} from "@/modules/double-entry-ledger";

const postJournalLineSchema = z.strictObject({
  accountId: z.string().uuid(),
  direction: z.enum(["debit", "credit"]),
  amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
  currency: z.enum(["USD", "EUR", "GBP"]),
});

const postJournalBodySchema = z.strictObject({
  journalType: z.enum([
    "funding",
    "transfer",
    "hold",
    "release",
    "settlement",
    "fee",
    "adjustment",
  ]),
  currency: z.enum(["USD", "EUR", "GBP"]),
  referenceType: z.string().trim().min(1).max(80),
  referenceId: z.string().trim().min(1).max(128),
  description: z.string().trim().min(1).max(280),
  lines: z.array(postJournalLineSchema).min(2).max(50),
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
    requirePermission(actor, "ledger:read");

    const page = parsePageParams(req.nextUrl.searchParams);
    const cursor = req.nextUrl.searchParams.get("cursor");
    const result = await listLedgerJournals(batch, {
      tenantId,
      limit: page.limit,
      cursor,
    });
    return jsonOk(result, correlationId);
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
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "ledger:post_adjustment");

    const idempotencyKey = requireIdempotencyKey(req);
    const input = postJournalBodySchema.parse(await readJsonBody(req));

    const result = await postJournalBatch(batch, {
      tenantId,
      journalType: input.journalType,
      currency: input.currency,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      idempotencyKey,
      description: input.description,
      actorUserId: actor.userId,
      correlationId,
      lines: input.lines.map((line) => ({
        accountId: line.accountId,
        direction: line.direction,
        amountMinor: fromDbInt(BigInt(line.amountMinor), "amountMinor"),
        currency: line.currency,
      })),
    });

    return jsonOk(
      {
        journalId: result.journalId,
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
