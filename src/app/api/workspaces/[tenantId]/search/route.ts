import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import type { DbBatchPort } from "@/db/batch";
import { fromDbInt } from "@/lib/codecs";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  getCorrelationId,
  handleRouteError,
  jsonOk,
} from "@/modules/core-runtime";

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

export async function searchTenantEntities(
  batch: DbBatchPort,
  tenantId: string,
  rawQuery: string,
) {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { accounts: [], wallets: [], transfers: [], journals: [], kyb: [] };
  }
  const like = `%${escapeLike(trimmed)}%`;

  const [accounts, wallets, transfers, journals, kyb] = await Promise.all([
    batch.queryAll<{
      id: string;
      display_name: string;
      status: string;
      kyc_status: string;
    }>(
      `SELECT "id", "display_name", "status", "kyc_status"
       FROM "fintech_accounts"
       WHERE "tenant_id" = ? AND ("display_name" LIKE ? ESCAPE '\\' OR "id" LIKE ? ESCAPE '\\')
       ORDER BY "updated_at" DESC
       LIMIT 8`,
      [tenantId, like, like],
    ),
    batch.queryAll<{
      id: string;
      fintech_account_id: string;
      currency: string;
      status: string;
    }>(
      `SELECT "id", "fintech_account_id", "currency", "status"
       FROM "wallets"
       WHERE "tenant_id" = ? AND ("currency" LIKE ? ESCAPE '\\' OR "id" LIKE ? ESCAPE '\\')
       ORDER BY "created_at" DESC
       LIMIT 8`,
      [tenantId, like, like],
    ),
    batch.queryAll<{
      id: string;
      kind: string;
      status: string;
      amount_minor: number;
      currency: string;
      memo: string | null;
    }>(
      `SELECT "id", "kind", "status", "amount_minor", "currency", "memo"
       FROM "transfers"
       WHERE "tenant_id" = ? AND ("id" LIKE ? ESCAPE '\\' OR COALESCE("memo",'') LIKE ? ESCAPE '\\' OR "status" LIKE ? ESCAPE '\\')
       ORDER BY "created_at" DESC
       LIMIT 8`,
      [tenantId, like, like, like],
    ),
    batch.queryAll<{
      id: string;
      journal_type: string;
      currency: string;
      description: string;
      reference_id: string;
    }>(
      `SELECT "id", "journal_type", "currency", "description", "reference_id"
       FROM "ledger_journals"
       WHERE "tenant_id" = ? AND ("description" LIKE ? ESCAPE '\\' OR "id" LIKE ? ESCAPE '\\' OR "reference_id" LIKE ? ESCAPE '\\')
       ORDER BY "posted_at" DESC
       LIMIT 8`,
      [tenantId, like, like, like],
    ),
    batch.queryAll<{
      id: string;
      fintech_account_id: string;
      legal_name: string;
      status: string;
    }>(
      `SELECT "id", "fintech_account_id", "legal_name", "status"
       FROM "kyb_applications"
       WHERE "tenant_id" = ? AND ("legal_name" LIKE ? ESCAPE '\\' OR "id" LIKE ? ESCAPE '\\' OR "status" LIKE ? ESCAPE '\\')
       ORDER BY "updated_at" DESC
       LIMIT 8`,
      [tenantId, like, like, like],
    ),
  ]);

  return {
    accounts: accounts.map((a) => ({
      id: a.id,
      displayName: a.display_name,
      status: a.status,
      kycStatus: a.kyc_status,
      href: `/accounts?highlight=${a.id}`,
    })),
    wallets: wallets.map((w) => ({
      id: w.id,
      fintechAccountId: w.fintech_account_id,
      currency: w.currency,
      status: w.status,
      href: `/accounts?wallet=${w.id}`,
    })),
    transfers: transfers.map((t) => ({
      id: t.id,
      kind: t.kind,
      status: t.status,
      amountMinor: fromDbInt(t.amount_minor, "amount_minor").toString(),
      currency: t.currency,
      memo: t.memo,
      href: `/transfers?highlight=${t.id}`,
    })),
    journals: journals.map((j) => ({
      id: j.id,
      journalType: j.journal_type,
      currency: j.currency,
      description: j.description,
      referenceId: j.reference_id,
      href: `/ledger?journal=${j.id}`,
    })),
    kyb: kyb.map((k) => ({
      id: k.id,
      fintechAccountId: k.fintech_account_id,
      legalName: k.legal_name,
      status: k.status,
      href: `/onboarding?application=${k.id}`,
    })),
  };
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId } = await ctx.params;
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "workspace:read");

    const q = req.nextUrl.searchParams.get("q") ?? "";
    const batch = getBatchPort();
    const results = await searchTenantEntities(batch, tenantId, q);
    return jsonOk(results, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
