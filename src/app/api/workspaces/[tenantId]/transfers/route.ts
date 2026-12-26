import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import type { TransferKind, TransferStatus } from "@/db/schema/transfers";
import { fromDbInt } from "@/lib/codecs";
import type { CurrencyCode } from "@/lib/money";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  AppError,
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  parsePageParams,
  readJsonBody,
  requireIdempotencyKey,
} from "@/modules/core-runtime";
import { findLedgerAccountByCode } from "@/modules/double-entry-ledger";
import {
  createDraftTransfer,
  listTransfers,
  type TransferRow,
} from "@/modules/transfers-payouts";

const createTransferSchema = z.strictObject({
  kind: z.enum(["internal", "external_payout"]),
  sourceWalletId: z.string().uuid(),
  destinationWalletId: z.string().uuid().nullable().optional(),
  externalBeneficiaryRef: z.string().min(3).max(200).nullable().optional(),
  amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
  currency: z.enum(["USD", "EUR", "GBP"]),
  memo: z.string().max(280).nullable().optional(),
});

function serializeTransfer(row: TransferRow) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    kind: row.kind,
    status: row.status,
    sourceWalletId: row.source_wallet_id,
    destinationWalletId: row.destination_wallet_id,
    externalBeneficiaryRef: row.external_beneficiary_ref,
    amountMinor: fromDbInt(row.amount_minor, "amount_minor").toString(),
    currency: row.currency,
    minorUnitExponent: row.minor_unit_exponent,
    payloadHash: row.payload_hash,
    requiresApproval: Boolean(row.requires_approval),
    makerUserId: row.maker_user_id,
    approvalId: row.approval_id,
    providerTransferRef: row.provider_transfer_ref,
    providerSettlementRef: row.provider_settlement_ref,
    failureCode: row.failure_code,
    memo: row.memo,
    version: row.version,
    aggregateVersion: row.aggregate_version,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "transfer:read");

    const page = parsePageParams(req.nextUrl.searchParams);
    const sp = req.nextUrl.searchParams;
    const statusParam = sp.get("status") as TransferStatus | null;
    const kindParam = sp.get("kind");
    const kind =
      kindParam === "internal" || kindParam === "external_payout"
        ? (kindParam as TransferKind)
        : undefined;
    const ccyParam = sp.get("currency")?.toUpperCase();
    const currency =
      ccyParam === "USD" || ccyParam === "EUR" || ccyParam === "GBP"
        ? (ccyParam as CurrencyCode)
        : undefined;
    const accountId = sp.get("accountId")?.trim() || undefined;
    const q = sp.get("q")?.trim() || undefined;

    const result = await listTransfers(batch, {
      tenantId,
      status: statusParam ?? undefined,
      kind,
      currency,
      accountId,
      q,
      limit: page.limit,
      cursor: sp.get("cursor"),
    });
    return jsonOk(
      {
        items: result.items.map(serializeTransfer),
        nextCursor: result.nextCursor,
      },
      correlationId,
    );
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
    requirePermission(actor, "transfer:draft");

    const idempotencyKey = requireIdempotencyKey(req);
    const input = createTransferSchema.parse(await readJsonBody(req));

    const srcAvail = await findLedgerAccountByCode(
      batch,
      tenantId,
      `wallet:${input.sourceWalletId}:available`,
    );
    const srcHeld = await findLedgerAccountByCode(
      batch,
      tenantId,
      `wallet:${input.sourceWalletId}:held`,
    );
    if (!srcAvail || !srcHeld) {
      throw new AppError("NOT_FOUND", "Source wallet ledger accounts not found.");
    }

    let destinationAccountId: string | null = null;
    if (input.kind === "internal" && input.destinationWalletId) {
      const dstAvail = await findLedgerAccountByCode(
        batch,
        tenantId,
        `wallet:${input.destinationWalletId}:available`,
      );
      if (!dstAvail) {
        throw new AppError("NOT_FOUND", "Destination wallet ledger account not found.");
      }
      destinationAccountId = dstAvail.id;
    }

    const created = await createDraftTransfer(batch, {
      tenantId,
      kind: input.kind,
      sourceWalletId: input.sourceWalletId,
      sourceAvailableAccountId: srcAvail.id,
      sourceHeldAccountId: srcHeld.id,
      destinationWalletId: input.destinationWalletId ?? null,
      destinationAccountId,
      externalBeneficiaryRef: input.externalBeneficiaryRef ?? null,
      amountMinor: fromDbInt(BigInt(input.amountMinor), "amountMinor"),
      currency: input.currency,
      idempotencyKey,
      makerUserId: actor.userId,
      memo: input.memo ?? null,
      correlationId,
    });

    return jsonOk(serializeTransfer(created), correlationId, { status: 201 });
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
