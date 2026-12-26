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
import { getSyncHealthSummary } from "@/modules/webhooks-events";

export interface OverviewCurrencyTotal {
  currency: string;
  minorUnitExponent: number;
  availableMinor: string;
  heldMinor: string;
  totalMinor: string;
}

export async function loadTenantOverview(
  batch: DbBatchPort,
  tenantId: string,
) {
  const [
    walletRows,
    inFlightRows,
    pendingApprovalRows,
    pendingApprovalTotals,
    openExcRows,
    openExcCountRow,
    unsealedRow,
    latestRunRow,
    kybCounts,
    kybItems,
    recentTransfers,
    recentJournals,
    crmAccounts,
    syncHealth,
    liquidityHistoryRows,
    transferHistoryRows,
  ] = await Promise.all([
    batch.queryAll<{
      id: string;
      fintech_account_id: string;
      account_name: string;
      currency: string;
      minor_unit_exponent: number;
      status: string;
      available_minor: number | null;
      held_minor: number | null;
    }>(
      `SELECT w."id", w."fintech_account_id", fa."display_name" AS "account_name",
              w."currency", w."minor_unit_exponent", w."status",
              ab."balance_minor" AS "available_minor",
              hb."balance_minor" AS "held_minor"
       FROM "wallets" w
       INNER JOIN "fintech_accounts" fa ON fa."id" = w."fintech_account_id"
       LEFT JOIN "ledger_accounts" ala
         ON ala."tenant_id" = w."tenant_id" AND ala."code" = 'wallet:' || w."id" || ':available'
       LEFT JOIN "ledger_account_balances" ab ON ab."account_id" = ala."id"
       LEFT JOIN "ledger_accounts" hla
         ON hla."tenant_id" = w."tenant_id" AND hla."code" = 'wallet:' || w."id" || ':held'
       LEFT JOIN "ledger_account_balances" hb ON hb."account_id" = hla."id"
       WHERE w."tenant_id" = ?
       ORDER BY w."currency" ASC, fa."display_name" ASC
       LIMIT 100`,
      [tenantId],
    ),
    batch.queryAll<{
      currency: string;
      minor_unit_exponent: number;
      cnt: number;
      total_minor: number | null;
    }>(
      `SELECT "currency", "minor_unit_exponent", COUNT(*) AS "cnt", SUM("amount_minor") AS "total_minor"
       FROM "transfers"
       WHERE "tenant_id" = ? AND "status" IN ('authorized','processing','cancellation_pending')
       GROUP BY "currency", "minor_unit_exponent"`,
      [tenantId],
    ),
    batch.queryAll<{
      id: string;
      subject_type: string;
      subject_id: string;
      amount_minor: number;
      currency: string;
      minor_unit_exponent: number;
      maker_user_id: string;
      reason: string | null;
      expires_at: number;
      created_at: number;
    }>(
      `SELECT "id", "subject_type", "subject_id", "amount_minor", "currency",
              "minor_unit_exponent", "maker_user_id", "reason", "expires_at", "created_at"
       FROM "approval_requests"
       WHERE "tenant_id" = ? AND "status" = 'pending'
       ORDER BY "created_at" DESC
       LIMIT 6`,
      [tenantId],
    ),
    batch.queryAll<{
      currency: string;
      cnt: number;
      total_minor: number | null;
    }>(
      `SELECT "currency", COUNT(*) AS "cnt", SUM("amount_minor") AS "total_minor"
       FROM "approval_requests"
       WHERE "tenant_id" = ? AND "status" = 'pending'
       GROUP BY "currency"`,
      [tenantId],
    ),
    batch.queryAll<{
      id: string;
      level: string;
      code: string;
      severity: string;
      entity_type: string;
      entity_id: string;
      delta_minor: number | null;
      currency: string | null;
      status: string;
      last_detected_at: number;
    }>(
      `SELECT "id", "level", "code", "severity", "entity_type", "entity_id",
              "delta_minor", "currency", "status", "last_detected_at"
       FROM "reconciliation_exceptions"
       WHERE "tenant_id" = ? AND "status" IN ('open','investigating')
       ORDER BY "last_detected_at" DESC
       LIMIT 6`,
      [tenantId],
    ),
    batch.queryFirst<{ cnt: number }>(
      `SELECT COUNT(*) AS "cnt"
       FROM "reconciliation_exceptions"
       WHERE "tenant_id" = ? AND "status" IN ('open','investigating')`,
      [tenantId],
    ),
    batch.queryFirst<{ cnt: number }>(
      `SELECT COUNT(*) AS "cnt"
       FROM "ledger_journals" j
       LEFT JOIN "ledger_journal_seals" s ON s."journal_id" = j."id"
       WHERE j."tenant_id" = ? AND s."journal_id" IS NULL`,
      [tenantId],
    ),
    batch.queryFirst<{
      id: string;
      level: string;
      status: string;
      exception_count: number;
      completed_at: number | null;
    }>(
      `SELECT "id", "level", "status", "exception_count", "completed_at"
       FROM "reconciliation_runs"
       WHERE "tenant_id" = ?
       ORDER BY "started_at" DESC
       LIMIT 1`,
      [tenantId],
    ),
    batch.queryAll<{ status: string; cnt: number }>(
      `SELECT "status", COUNT(*) AS "cnt"
       FROM "kyb_applications"
       WHERE "tenant_id" = ?
       GROUP BY "status"`,
      [tenantId],
    ),
    batch.queryAll<{
      id: string;
      fintech_account_id: string;
      legal_name: string;
      country_code: string;
      status: string;
      tier: string;
      reason_code: string | null;
      updated_at: number;
    }>(
      `SELECT "id", "fintech_account_id", "legal_name", "country_code",
              "status", "tier", "reason_code", "updated_at"
       FROM "kyb_applications"
       WHERE "tenant_id" = ?
       ORDER BY CASE WHEN "status" IN ('action_required','under_review','submitted','draft') THEN 0 ELSE 1 END,
                "updated_at" DESC
       LIMIT 6`,
      [tenantId],
    ),
    batch.queryAll<{
      id: string;
      kind: string;
      status: string;
      amount_minor: number;
      currency: string;
      minor_unit_exponent: number;
      memo: string | null;
      created_at: number;
      updated_at: number;
    }>(
      `SELECT "id", "kind", "status", "amount_minor", "currency",
              "minor_unit_exponent", "memo", "created_at", "updated_at"
       FROM "transfers"
       WHERE "tenant_id" = ?
       ORDER BY "created_at" DESC
       LIMIT 8`,
      [tenantId],
    ),
    batch.queryAll<{
      id: string;
      journal_type: string;
      currency: string;
      minor_unit_exponent: number;
      description: string;
      reference_type: string;
      reference_id: string;
      reverses_journal_id: string | null;
      posted_at: number;
      total_debit_minor: number | null;
    }>(
      `SELECT j."id", j."journal_type", j."currency", j."minor_unit_exponent",
              j."description", j."reference_type", j."reference_id",
              j."reverses_journal_id", j."posted_at",
              s."total_debit_minor"
       FROM "ledger_journals" j
       LEFT JOIN "ledger_journal_seals" s ON s."journal_id" = j."id"
       WHERE j."tenant_id" = ?
       ORDER BY j."posted_at" DESC, j."id" DESC
       LIMIT 8`,
      [tenantId],
    ),
    batch.queryAll<{
      id: string;
      display_name: string;
      crm_company_id: string | null;
      crm_deal_id: string | null;
      status: string;
      kyc_status: string;
      kyc_tier: string;
      updated_at: number;
    }>(
      `SELECT "id", "display_name", "crm_company_id", "crm_deal_id",
              "status", "kyc_status", "kyc_tier", "updated_at"
       FROM "fintech_accounts"
       WHERE "tenant_id" = ? AND "crm_company_id" IS NOT NULL
       ORDER BY "updated_at" DESC
       LIMIT 10`,
      [tenantId],
    ),
    getSyncHealthSummary(batch, tenantId),
    batch.queryAll<{
      day: string;
      currency: string;
      net_minor: number;
    }>(
      `SELECT strftime('%Y-%m-%d', j."posted_at" / 1000, 'unixepoch') AS "day",
              e."currency",
              SUM(CASE WHEN e."direction" = 'credit' THEN e."amount_minor" ELSE -e."amount_minor" END) AS "net_minor"
       FROM "ledger_entries" e
       INNER JOIN "ledger_journals" j ON j."id" = e."journal_id"
       INNER JOIN "ledger_accounts" a ON a."id" = e."account_id"
       WHERE e."tenant_id" = ? AND a."code" LIKE 'wallet:%'
       GROUP BY "day", e."currency"
       ORDER BY "day" ASC, e."currency" ASC
       LIMIT 180`,
      [tenantId],
    ),
    batch.queryAll<{
      day: string;
      currency: string;
      cnt: number;
      volume_minor: number;
    }>(
      `SELECT strftime('%Y-%m-%d', "created_at" / 1000, 'unixepoch') AS "day",
              "currency",
              COUNT(*) AS "cnt",
              COALESCE(SUM("amount_minor"), 0) AS "volume_minor"
       FROM "transfers"
       WHERE "tenant_id" = ?
       GROUP BY "day", "currency"
       ORDER BY "day" ASC, "currency" ASC
       LIMIT 180`,
      [tenantId],
    ),
  ]);

  // Aggregate multi-currency liquidity using bigint only (zero floats).
  const byCcy = new Map<
    string,
    { exponent: number; available: bigint; held: bigint }
  >();
  for (const w of walletRows) {
    const avail = fromDbInt(w.available_minor ?? 0, "available_minor");
    const held = fromDbInt(w.held_minor ?? 0, "held_minor");
    const curr = byCcy.get(w.currency) ?? {
      exponent: w.minor_unit_exponent,
      available: 0n,
      held: 0n,
    };
    curr.available += avail;
    curr.held += held;
    byCcy.set(w.currency, curr);
  }

  const liquidityByCurrency: OverviewCurrencyTotal[] = [...byCcy.entries()].map(
    ([currency, totals]) => ({
      currency,
      minorUnitExponent: totals.exponent,
      availableMinor: totals.available.toString(),
      heldMinor: totals.held.toString(),
      totalMinor: (totals.available + totals.held).toString(),
    }),
  );

  const pendingApprovalsCount = pendingApprovalTotals.reduce(
    (sum, r) => sum + r.cnt,
    0,
  );
  const inFlightCount = inFlightRows.reduce((sum, r) => sum + r.cnt, 0);
  const openExceptionsCount = openExcCountRow?.cnt ?? 0;
  const unsealedJournalsCount = unsealedRow?.cnt ?? 0;

  // Build honest cumulative liquidity buckets per currency from real ledger entries.
  const runningByCcy = new Map<string, bigint>();
  const liquidityByDay = liquidityHistoryRows.map((row) => {
    const net = fromDbInt(row.net_minor, "net_minor");
    const next = (runningByCcy.get(row.currency) ?? 0n) + net;
    runningByCcy.set(row.currency, next);
    return {
      date: row.day,
      currency: row.currency,
      netMinor: net.toString(),
      cumulativeMinor: next.toString(),
    };
  });

  const transfersByDay = transferHistoryRows.map((row) => ({
    date: row.day,
    currency: row.currency,
    count: row.cnt,
    volumeMinor: fromDbInt(row.volume_minor, "volume_minor").toString(),
  }));

  return {
    history: {
      liquidityByDay,
      transfersByDay,
    },
    kpis: {
      liquidityByCurrency,
      inFlightCount,
      inFlightByCurrency: inFlightRows.map((r) => ({
        currency: r.currency,
        minorUnitExponent: r.minor_unit_exponent,
        count: r.cnt,
        totalMinor: fromDbInt(r.total_minor ?? 0, "total_minor").toString(),
      })),
      pendingApprovalsCount,
      pendingApprovalsByCurrency: pendingApprovalTotals.map((r) => ({
        currency: r.currency,
        count: r.cnt,
        totalMinor: fromDbInt(r.total_minor ?? 0, "total_minor").toString(),
      })),
      openExceptionsCount,
      unsealedJournalsCount,
      ledgerSealHealthy: unsealedJournalsCount === 0,
    },
    wallets: walletRows.map((w) => ({
      id: w.id,
      fintechAccountId: w.fintech_account_id,
      accountName: w.account_name,
      currency: w.currency,
      minorUnitExponent: w.minor_unit_exponent,
      status: w.status,
      availableMinor: fromDbInt(w.available_minor ?? 0, "available_minor").toString(),
      heldMinor: fromDbInt(w.held_minor ?? 0, "held_minor").toString(),
    })),
    recentTransfers: recentTransfers.map((t) => ({
      id: t.id,
      kind: t.kind,
      status: t.status,
      amountMinor: fromDbInt(t.amount_minor, "amount_minor").toString(),
      currency: t.currency,
      minorUnitExponent: t.minor_unit_exponent,
      memo: t.memo,
      createdAtMs: t.created_at,
      updatedAtMs: t.updated_at,
    })),
    recentJournals: recentJournals.map((j) => ({
      id: j.id,
      journalType: j.journal_type,
      currency: j.currency,
      minorUnitExponent: j.minor_unit_exponent,
      description: j.description,
      referenceType: j.reference_type,
      referenceId: j.reference_id,
      reversesJournalId: j.reverses_journal_id,
      totalDebitMinor:
        j.total_debit_minor !== null
          ? fromDbInt(j.total_debit_minor, "total_debit_minor").toString()
          : null,
      postedAtMs: j.posted_at,
    })),
    pendingApprovals: pendingApprovalRows.map((a) => ({
      id: a.id,
      subjectType: a.subject_type,
      subjectId: a.subject_id,
      amountMinor: fromDbInt(a.amount_minor, "amount_minor").toString(),
      currency: a.currency,
      minorUnitExponent: a.minor_unit_exponent,
      makerUserId: a.maker_user_id,
      reason: a.reason,
      expiresAtMs: a.expires_at,
      createdAtMs: a.created_at,
    })),
    reconciliation: {
      openExceptionsCount,
      unsealedJournalsCount,
      latestRun: latestRunRow
        ? {
            id: latestRunRow.id,
            level: latestRunRow.level,
            status: latestRunRow.status,
            exceptionCount: latestRunRow.exception_count,
            completedAtMs: latestRunRow.completed_at,
          }
        : null,
      openExceptions: openExcRows.map((e) => ({
        id: e.id,
        level: e.level,
        code: e.code,
        severity: e.severity,
        entityType: e.entity_type,
        entityId: e.entity_id,
        deltaMinor:
          e.delta_minor !== null
            ? fromDbInt(e.delta_minor, "delta_minor").toString()
            : null,
        currency: e.currency,
        status: e.status,
        lastDetectedAtMs: e.last_detected_at,
      })),
    },
    kybReview: {
      countsByStatus: Object.fromEntries(kybCounts.map((r) => [r.status, r.cnt])),
      items: kybItems.map((k) => ({
        id: k.id,
        fintechAccountId: k.fintech_account_id,
        legalName: k.legal_name,
        countryCode: k.country_code,
        status: k.status,
        tier: k.tier,
        reasonCode: k.reason_code,
        updatedAtMs: k.updated_at,
      })),
    },
    crmSync: {
      health: {
        ...syncHealth,
        state: syncHealth.syncState,
      },
      linkedAccounts: crmAccounts.map((a) => ({
        id: a.id,
        displayName: a.display_name,
        crmCompanyId: a.crm_company_id,
        crmDealId: a.crm_deal_id,
        status: a.status,
        kycStatus: a.kyc_status,
        kycTier: a.kyc_tier,
        updatedAtMs: a.updated_at,
      })),
    },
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

    const batch = getBatchPort();
    const data = await loadTenantOverview(batch, tenantId);
    return jsonOk(data, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
