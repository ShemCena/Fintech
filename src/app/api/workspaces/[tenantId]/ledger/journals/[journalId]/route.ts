import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { fromDbInt } from "@/lib/codecs";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  AppError,
  getCorrelationId,
  handleRouteError,
  jsonOk,
} from "@/modules/core-runtime";
import { findJournalById } from "@/modules/double-entry-ledger";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string; journalId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId, journalId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "ledger:read");

    const journal = await findJournalById(batch, tenantId, journalId);
    if (!journal) {
      throw new AppError("NOT_FOUND", "Journal not found.");
    }

    const [entries, seal, reversalRow, pendingApprovalRow] = await Promise.all([
      batch.queryAll<{
        id: string;
        journal_id: string;
        account_id: string;
        account_code: string;
        account_name: string;
        account_type: string;
        entry_seq: number;
        direction: "debit" | "credit";
        amount_minor: number;
        currency: string;
        minor_unit_exponent: number;
        created_at: number;
      }>(
        `SELECT e."id", e."journal_id", e."account_id",
                a."code" AS "account_code", a."name" AS "account_name",
                a."account_type", e."entry_seq", e."direction",
                e."amount_minor", e."currency", e."minor_unit_exponent",
                e."created_at"
         FROM "ledger_entries" e
         INNER JOIN "ledger_accounts" a ON a."id" = e."account_id"
         WHERE e."tenant_id" = ? AND e."journal_id" = ?
         ORDER BY e."entry_seq" ASC`,
        [tenantId, journalId],
      ),
      batch.queryFirst<{
        journal_id: string;
        currency: string;
        expected_entry_count: number;
        total_debit_minor: number;
        total_credit_minor: number;
        sealed_at: number;
      }>(
        `SELECT "journal_id", "currency", "expected_entry_count",
                "total_debit_minor", "total_credit_minor", "sealed_at"
         FROM "ledger_journal_seals"
         WHERE "tenant_id" = ? AND "journal_id" = ?
         LIMIT 1`,
        [tenantId, journalId],
      ),
      batch.queryFirst<{ id: string }>(
        `SELECT "id"
         FROM "ledger_journals"
         WHERE "tenant_id" = ? AND "reverses_journal_id" = ?
         LIMIT 1`,
        [tenantId, journalId],
      ),
      batch.queryFirst<{ id: string; status: string }>(
        `SELECT "id", "status"
         FROM "approval_requests"
         WHERE "tenant_id" = ?
           AND "subject_type" = 'ledger_reversal'
           AND "subject_id" = ?
           AND "status" = 'pending'
         LIMIT 1`,
        [tenantId, journalId],
      ),
    ]);

    return jsonOk(
      {
        journal: {
          id: journal.id,
          tenantId: journal.tenant_id,
          journalType: journal.journal_type,
          currency: journal.currency,
          minorUnitExponent: journal.minor_unit_exponent,
          referenceType: journal.reference_type,
          referenceId: journal.reference_id,
          reversesJournalId: journal.reverses_journal_id,
          description: journal.description,
          actorUserId: journal.actor_user_id,
          correlationId: journal.correlation_id,
          postedAtMs: journal.posted_at,
          sealed: seal !== null,
          isReversed: reversalRow !== null,
          reversedByJournalId: reversalRow?.id ?? null,
          approvalQueued: pendingApprovalRow !== null,
          pendingApprovalId: pendingApprovalRow?.id ?? null,
        },
        entries: entries.map((e) => ({
          id: e.id,
          journalId: e.journal_id,
          accountId: e.account_id,
          accountCode: e.account_code,
          accountName: e.account_name,
          accountType: e.account_type,
          entrySeq: e.entry_seq,
          direction: e.direction,
          amountMinor: fromDbInt(e.amount_minor, "amount_minor").toString(),
          currency: e.currency,
          minorUnitExponent: e.minor_unit_exponent,
          createdAtMs: e.created_at,
        })),
        seal: seal
          ? {
              journalId: seal.journal_id,
              currency: seal.currency,
              expectedEntryCount: seal.expected_entry_count,
              totalDebitMinor: fromDbInt(seal.total_debit_minor, "total_debit_minor").toString(),
              totalCreditMinor: fromDbInt(seal.total_credit_minor, "total_credit_minor").toString(),
              sealedAtMs: seal.sealed_at,
              balanced: seal.total_debit_minor === seal.total_credit_minor,
            }
          : null,
        reversalStatus: {
          isReversed: reversalRow !== null,
          reversedByJournalId: reversalRow?.id ?? null,
          reversesJournalId: journal.reverses_journal_id,
          approvalQueued: pendingApprovalRow !== null,
          pendingApprovalId: pendingApprovalRow?.id ?? null,
        },
      },
      correlationId,
    );
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
