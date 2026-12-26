import type { DbBatchPort } from "@/db/batch";
import { fromDbInt } from "@/lib/codecs";
import type { CurrencyCode } from "@/lib/money";
import type { SettlementRecordDTO } from "@/lib/providers/payout";
import type { DetectedExceptionDraft } from "./repository";

/**
 * External settlement source port (`SPEC-F3-reconciliation-spec.md` §4).
 * Mocked via `MockPayoutProvider.listSettlements()` in F3; live BAI2/CAMT.053
 * / provider balance-transaction parsers plug in at F4.
 */
export interface SettlementSource {
  readonly providerName: string;
  readonly simulated?: boolean;
  listSettlements(sinceIso: string, untilIso: string): Promise<SettlementRecordDTO[]>;
}

function parseSafeMinorBigInt(raw: string | null | undefined): bigint | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^-?(0|[1-9][0-9]{0,18})$/.test(trimmed)) return null;
  try {
    return BigInt(trimmed);
  } catch {
    return null;
  }
}

/**
 * L1 — Internal Ledger Integrity Checks (read-only).
 */
export async function runL1LedgerChecks(
  port: DbBatchPort,
  tenantId: string,
): Promise<{ checkedCount: number; exceptions: DetectedExceptionDraft[] }> {
  const exceptions: DetectedExceptionDraft[] = [];

  const totalRow = await port.queryFirst<{ c: number }>(
    `SELECT COUNT(*) AS c FROM "ledger_journals" WHERE "tenant_id" = ?`,
    [tenantId],
  );
  const checkedCount = Number(totalRow?.c ?? 0);

  // L1a: Unsealed journals
  const unsealed = await port.queryAll<{ id: string; currency: CurrencyCode }>(
    `SELECT j."id", j."currency"
     FROM "ledger_journals" j
     LEFT JOIN "ledger_journal_seals" s ON s."journal_id" = j."id"
     WHERE j."tenant_id" = ? AND s."journal_id" IS NULL`,
    [tenantId],
  );
  for (const row of unsealed) {
    exceptions.push({
      level: "L1_ledger",
      code: "UNSEALED_JOURNAL",
      severity: "critical",
      entityType: "journal",
      entityId: row.id,
      currency: row.currency,
      details: { reason: "journal_missing_seal" },
    });
  }

  // L1b: Unbalanced / <2 entries / mixed-currency journals
  const invalidJournals = await port.queryAll<{
    entity_id: string;
    entry_count: number;
    ccy_count: number;
    debit_sum: number;
    credit_sum: number;
    sample_ccy: CurrencyCode;
  }>(
    `SELECT e."journal_id" AS entity_id,
            COUNT(*) AS entry_count,
            COUNT(DISTINCT e."currency") AS ccy_count,
            COALESCE(SUM(CASE WHEN e."direction" = 'debit' THEN e."amount_minor" ELSE 0 END), 0) AS debit_sum,
            COALESCE(SUM(CASE WHEN e."direction" = 'credit' THEN e."amount_minor" ELSE 0 END), 0) AS credit_sum,
            MIN(e."currency") AS sample_ccy
     FROM "ledger_entries" e
     WHERE e."tenant_id" = ?
     GROUP BY e."journal_id"
     HAVING entry_count < 2
         OR ccy_count != 1
         OR debit_sum != credit_sum`,
    [tenantId],
  );
  for (const row of invalidJournals) {
    if (Number(row.entry_count) < 2) {
      exceptions.push({
        level: "L1_ledger",
        code: "ENTRY_COUNT_INVALID",
        severity: "critical",
        entityType: "journal",
        entityId: row.entity_id,
        currency: row.sample_ccy,
        details: { entryCount: Number(row.entry_count) },
      });
    } else if (Number(row.ccy_count) !== 1) {
      exceptions.push({
        level: "L1_ledger",
        code: "MIXED_CURRENCY_JOURNAL",
        severity: "critical",
        entityType: "journal",
        entityId: row.entity_id,
        details: { currencyCount: Number(row.ccy_count) },
      });
    } else {
      const debit = fromDbInt(row.debit_sum, "debit_sum");
      const credit = fromDbInt(row.credit_sum, "credit_sum");
      exceptions.push({
        level: "L1_ledger",
        code: "UNBALANCED_JOURNAL",
        severity: "critical",
        entityType: "journal",
        entityId: row.entity_id,
        currency: row.sample_ccy,
        expectedMinor: debit,
        actualMinor: credit,
        deltaMinor: debit - credit,
        details: { debitSum: debit.toString(), creditSum: credit.toString() },
      });
    }
  }

  return { checkedCount, exceptions };
}

/**
 * L2 — Ledger-to-Projection & Hold Checks (read-only).
 */
export async function runL2ProjectionChecks(
  port: DbBatchPort,
  tenantId: string,
  params?: { stuckTransferCutoffMs?: number },
): Promise<{ checkedCount: number; exceptions: DetectedExceptionDraft[] }> {
  const exceptions: DetectedExceptionDraft[] = [];

  const acctCountRow = await port.queryFirst<{ c: number }>(
    `SELECT COUNT(*) AS c FROM "ledger_accounts" WHERE "tenant_id" = ?`,
    [tenantId],
  );
  const checkedCount = Number(acctCountRow?.c ?? 0);

  // L2a: Cached ledger_account_balances vs sealed ledger_entries
  const balanceDrift = await port.queryAll<{
    account_id: string;
    currency: CurrencyCode;
    actual_minor: number;
    expected_minor: number;
  }>(
    `SELECT a."id" AS account_id,
            a."currency",
            b."balance_minor" AS actual_minor,
            COALESCE(SUM(
              CASE
                WHEN a."normal_balance" = 'debit' AND e."direction" = 'debit' THEN e."amount_minor"
                WHEN a."normal_balance" = 'debit' AND e."direction" = 'credit' THEN -e."amount_minor"
                WHEN a."normal_balance" = 'credit' AND e."direction" = 'credit' THEN e."amount_minor"
                ELSE -e."amount_minor"
              END
            ), 0) AS expected_minor
     FROM "ledger_accounts" a
     JOIN "ledger_account_balances" b ON b."account_id" = a."id"
     LEFT JOIN "ledger_entries" e ON e."account_id" = a."id"
       AND EXISTS (SELECT 1 FROM "ledger_journal_seals" s WHERE s."journal_id" = e."journal_id")
     WHERE a."tenant_id" = ?
     GROUP BY a."id", a."currency", a."normal_balance", b."balance_minor"
     HAVING actual_minor != expected_minor`,
    [tenantId],
  );
  for (const row of balanceDrift) {
    const expected = fromDbInt(row.expected_minor, "expected_minor");
    const actual = fromDbInt(row.actual_minor, "actual_minor");
    exceptions.push({
      level: "L2_projection",
      code: "BALANCE_PROJECTION_DRIFT",
      severity: "critical",
      entityType: "account",
      entityId: row.account_id,
      currency: row.currency,
      expectedMinor: expected,
      actualMinor: actual,
      deltaMinor: actual - expected,
      details: { source: "sealed_entries_vs_balance_projection" },
    });
  }

  // L2b: Active holds sum vs wallet:*:held balance projection.
  // LEFT JOIN from ledger_accounts so a non-zero :held balance with 0 active holds is caught!
  const holdDrift = await port.queryAll<{
    account_id: string;
    currency: CurrencyCode;
    actual_minor: number;
    expected_minor: number;
  }>(
    `SELECT a."id" AS account_id,
            a."currency",
            b."balance_minor" AS actual_minor,
            COALESCE(SUM(CASE WHEN h."status" = 'active' THEN h."amount_minor" ELSE 0 END), 0) AS expected_minor
     FROM "ledger_accounts" a
     JOIN "ledger_account_balances" b ON b."account_id" = a."id"
     LEFT JOIN "ledger_holds" h ON h."held_account_id" = a."id" AND h."tenant_id" = a."tenant_id"
     WHERE a."tenant_id" = ? AND a."code" LIKE 'wallet:%:held'
     GROUP BY a."id", a."currency", b."balance_minor"
     HAVING actual_minor != expected_minor`,
    [tenantId],
  );
  for (const row of holdDrift) {
    const expected = fromDbInt(row.expected_minor, "expected_minor");
    const actual = fromDbInt(row.actual_minor, "actual_minor");
    exceptions.push({
      level: "L2_projection",
      code: "HOLD_PROJECTION_DRIFT",
      severity: "high",
      entityType: "hold",
      entityId: row.account_id,
      currency: row.currency,
      expectedMinor: expected,
      actualMinor: actual,
      deltaMinor: actual - expected,
      details: { source: "active_holds_vs_held_account" },
    });
  }

  // L2c: Transfers stuck in processing / cancellation_pending past SLA cutoff
  const cutoff = params?.stuckTransferCutoffMs ?? Date.now() - 3_600_000;
  const stuckTransfers = await port.queryAll<{
    id: string;
    status: string;
    currency: CurrencyCode;
    amount_minor: number;
  }>(
    `SELECT "id", "status", "currency", "amount_minor"
     FROM "transfers"
     WHERE "tenant_id" = ?
       AND "status" IN ('processing','cancellation_pending')
       AND "updated_at" < ?`,
    [tenantId, cutoff],
  );
  for (const row of stuckTransfers) {
    exceptions.push({
      level: "L2_projection",
      code: "STUCK_IN_FLIGHT_TRANSFER",
      severity: "medium",
      entityType: "transfer",
      entityId: row.id,
      currency: row.currency,
      actualMinor: fromDbInt(row.amount_minor, "amount_minor"),
      details: { status: row.status },
    });
  }

  return { checkedCount, exceptions };
}

/**
 * L3 — External Settlement Match (port-based; mocked in F3, real parsers in F4).
 */
export async function runL3ExternalChecks(
  port: DbBatchPort,
  tenantId: string,
  params: {
    source: SettlementSource;
    windowStartMs: number;
    windowEndMs: number;
  },
): Promise<{ checkedCount: number; exceptions: DetectedExceptionDraft[] }> {
  const exceptions: DetectedExceptionDraft[] = [];

  const externalLines = await params.source.listSettlements(
    new Date(params.windowStartMs).toISOString(),
    new Date(params.windowEndMs).toISOString(),
  );

  const internalRows = await port.queryAll<{
    id: string;
    status: string;
    currency: CurrencyCode;
    amount_minor: number;
    provider_transfer_ref: string | null;
    provider_settlement_ref: string | null;
  }>(
    `SELECT "id", "status", "currency", "amount_minor",
            "provider_transfer_ref", "provider_settlement_ref"
     FROM "transfers"
     WHERE "tenant_id" = ?
       AND "kind" = 'external_payout'
       AND "status" IN ('processing','cancellation_pending','settled','failed')
       AND COALESCE("settled_at", "updated_at") >= ?
       AND COALESCE("settled_at", "updated_at") <= ?`,
    [tenantId, params.windowStartMs, params.windowEndMs],
  );

  const byProviderRef = new Map<string, (typeof internalRows)[number]>();
  for (const row of internalRows) {
    if (row.provider_transfer_ref && row.provider_transfer_ref.trim().length > 0) {
      byProviderRef.set(row.provider_transfer_ref, row);
    }
  }
  const matchedRefs = new Set<string>();
  const isSimulated = params.source.simulated ?? params.source.providerName === "mock_payout";

  for (const ext of externalLines) {
    const extRef = (ext.providerPayoutRef ?? "").trim();
    const extSettlementRef = (ext.providerSettlementRef ?? "").trim();
    const extAmount = parseSafeMinorBigInt(ext.amountMinor);
    if (extAmount === null) {
      exceptions.push({
        level: "L3_external",
        code: "EXTERNAL_AMOUNT_MISMATCH",
        severity: "critical",
        entityType: "external_settlement",
        entityId: extSettlementRef || extRef || "invalid_external_row",
        currency: ext.currency,
        details: {
          providerName: params.source.providerName,
          simulated: isSimulated,
          reason: "invalid_external_amount_minor",
          rawAmount: String(ext.amountMinor ?? ""),
        },
      });
      continue;
    }

    const internal = extRef ? byProviderRef.get(extRef) : undefined;

    if (!internal) {
      exceptions.push({
        level: "L3_external",
        code: "EXTERNAL_MISSING_INTERNAL",
        severity: "critical",
        entityType: "external_settlement",
        entityId: extSettlementRef || extRef || "missing_ref",
        currency: ext.currency,
        expectedMinor: extAmount,
        actualMinor: 0n,
        deltaMinor: -extAmount,
        details: {
          providerName: params.source.providerName,
          providerPayoutRef: extRef || null,
          simulated: isSimulated,
        },
      });
      continue;
    }

    matchedRefs.add(extRef);
    const intAmount = fromDbInt(internal.amount_minor, "amount_minor");

    if (ext.currency !== internal.currency || extAmount !== intAmount) {
      exceptions.push({
        level: "L3_external",
        code: "EXTERNAL_AMOUNT_MISMATCH",
        severity: "critical",
        entityType: "transfer",
        entityId: internal.id,
        currency: internal.currency,
        expectedMinor: extAmount,
        actualMinor: intAmount,
        deltaMinor: intAmount - extAmount,
        details: {
          providerName: params.source.providerName,
          providerSettlementRef: extSettlementRef || null,
          externalCurrency: ext.currency,
          simulated: isSimulated,
        },
      });
    } else if (internal.status !== "settled") {
      exceptions.push({
        level: "L3_external",
        code: "EXTERNAL_STATUS_MISMATCH",
        severity: "high",
        entityType: "transfer",
        entityId: internal.id,
        currency: internal.currency,
        expectedMinor: extAmount,
        actualMinor: intAmount,
        deltaMinor: 0n,
        details: {
          internalStatus: internal.status,
          externalStatus: "settled",
          providerSettlementRef: extSettlementRef || null,
          simulated: isSimulated,
        },
      });
    }
  }

  for (const row of internalRows) {
    if (
      row.status === "settled" &&
      (!row.provider_transfer_ref || !matchedRefs.has(row.provider_transfer_ref))
    ) {
      const amt = fromDbInt(row.amount_minor, "amount_minor");
      exceptions.push({
        level: "L3_external",
        code: "INTERNAL_MISSING_EXTERNAL",
        severity: "high",
        entityType: "transfer",
        entityId: row.id,
        currency: row.currency,
        expectedMinor: amt,
        actualMinor: 0n,
        deltaMinor: -amt,
        details: {
          providerName: params.source.providerName,
          providerTransferRef: row.provider_transfer_ref,
          simulated: isSimulated,
          ...(row.provider_transfer_ref ? {} : { reason: "missing_provider_transfer_ref" }),
        },
      });
    }
  }

  return {
    checkedCount: externalLines.length + internalRows.length,
    exceptions,
  };
}
