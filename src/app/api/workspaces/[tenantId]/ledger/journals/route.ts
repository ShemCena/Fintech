import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import { fromDbInt } from "@/lib/codecs";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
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

    const view = req.nextUrl.searchParams.get("view") ?? "journals";
    const page = parsePageParams(req.nextUrl.searchParams);
    const pageNum = Math.max(
      1,
      Math.trunc(Number(req.nextUrl.searchParams.get("page") ?? "1") || 1),
    );
    const cursor = req.nextUrl.searchParams.get("cursor");

    if (view === "accounts") {
      const [rows, countRow] = await Promise.all([
        batch.queryAll<{
          id: string;
          wallet_id: string | null;
          code: string;
          name: string;
          type: string;
          currency: string;
          minor_unit_exponent: number;
          normal_balance: string;
          allow_negative: number;
          status: string;
          balance_minor: number | null;
          updated_at: number | null;
        }>(
          `SELECT a."id", a."wallet_id", a."code", a."name",
                  a."account_type" AS "type", a."currency",
                  a."minor_unit_exponent", a."normal_balance", a."allow_negative",
                  a."status", b."balance_minor", b."updated_at"
           FROM "ledger_accounts" a
           LEFT JOIN "ledger_account_balances" b ON b."account_id" = a."id"
           WHERE a."tenant_id" = ?
           ORDER BY a."code" ASC
           LIMIT ? OFFSET ?`,
          [tenantId, page.limit, (pageNum - 1) * page.limit],
        ),
        batch.queryFirst<{ cnt: number }>(
          `SELECT COUNT(*) AS "cnt" FROM "ledger_accounts" WHERE "tenant_id" = ?`,
          [tenantId],
        ),
      ]);
      const totalCount = Number(countRow?.cnt ?? rows.length);
      return jsonOk(
        {
          items: rows.map((r) => ({
            id: r.id,
            walletId: r.wallet_id,
            code: r.code,
            name: r.name,
            type: r.type,
            currency: r.currency,
            minorUnitExponent: r.minor_unit_exponent,
            normalBalance: r.normal_balance,
            allowNegative: r.allow_negative === 1,
            status: r.status,
            balanceMinor: fromDbInt(r.balance_minor ?? 0, "balance_minor").toString(),
            updatedAtMs: r.updated_at,
          })),
          page: pageNum,
          limit: page.limit,
          totalCount,
          hasMore: pageNum * page.limit < totalCount,
        },
        correlationId,
      );
    }

    if (view === "entries") {
      const [rows, countRow] = await Promise.all([
        batch.queryAll<{
          id: string;
          journal_id: string;
          account_id: string;
          account_code: string;
          direction: string;
          amount_minor: number;
          currency: string;
          minor_unit_exponent: number;
          entry_seq: number;
          journal_type: string;
          posted_at: number;
        }>(
          `SELECT e."id", e."journal_id", e."account_id", a."code" AS "account_code",
                  e."direction", e."amount_minor", e."currency",
                  e."minor_unit_exponent", e."entry_seq",
                  j."journal_type", j."posted_at"
           FROM "ledger_entries" e
           INNER JOIN "ledger_journals" j ON j."id" = e."journal_id"
           INNER JOIN "ledger_accounts" a ON a."id" = e."account_id"
           WHERE e."tenant_id" = ?
           ORDER BY j."posted_at" DESC, e."journal_id" DESC, e."entry_seq" ASC
           LIMIT ? OFFSET ?`,
          [tenantId, page.limit, (pageNum - 1) * page.limit],
        ),
        batch.queryFirst<{ cnt: number }>(
          `SELECT COUNT(*) AS "cnt" FROM "ledger_entries" WHERE "tenant_id" = ?`,
          [tenantId],
        ),
      ]);
      const totalCount = Number(countRow?.cnt ?? rows.length);
      return jsonOk(
        {
          items: rows.map((r) => ({
            id: r.id,
            journalId: r.journal_id,
            accountId: r.account_id,
            accountCode: r.account_code,
            direction: r.direction,
            amountMinor: fromDbInt(r.amount_minor, "amount_minor").toString(),
            currency: r.currency,
            minorUnitExponent: r.minor_unit_exponent,
            entrySeq: r.entry_seq,
            journalType: r.journal_type,
            postedAtMs: r.posted_at,
          })),
          page: pageNum,
          limit: page.limit,
          totalCount,
          hasMore: pageNum * page.limit < totalCount,
        },
        correlationId,
      );
    }

    const result = await listLedgerJournals(batch, {
      tenantId,
      limit: page.limit,
      cursor,
    });
    const journalIds = result.items.map((j) => j.id);
    const sealMap = new Map<
      string,
      { entryCount: number; totalDebitMinor: string; totalCreditMinor: string; sealedAtMs: number }
    >();
    const reversalMap = new Map<string, string>();
    const pendingApprovalMap = new Map<string, string>();

    if (journalIds.length > 0) {
      const placeholders = journalIds.map(() => "?").join(", ");
      const [seals, reversals, pendingApprovals] = await Promise.all([
        batch.queryAll<{
          journal_id: string;
          expected_entry_count: number;
          total_debit_minor: number;
          total_credit_minor: number;
          sealed_at: number;
        }>(
          `SELECT "journal_id", "expected_entry_count", "total_debit_minor",
                  "total_credit_minor", "sealed_at"
           FROM "ledger_journal_seals"
           WHERE "tenant_id" = ? AND "journal_id" IN (${placeholders})`,
          [tenantId, ...journalIds],
        ),
        batch.queryAll<{ id: string; reverses_journal_id: string }>(
          `SELECT "id", "reverses_journal_id"
           FROM "ledger_journals"
           WHERE "tenant_id" = ? AND "reverses_journal_id" IN (${placeholders})`,
          [tenantId, ...journalIds],
        ),
        batch.queryAll<{ id: string; subject_id: string }>(
          `SELECT "id", "subject_id"
           FROM "approval_requests"
           WHERE "tenant_id" = ?
             AND "subject_type" = 'ledger_reversal'
             AND "status" = 'pending'
             AND "subject_id" IN (${placeholders})`,
          [tenantId, ...journalIds],
        ),
      ]);
      for (const s of seals) {
        sealMap.set(s.journal_id, {
          entryCount: s.expected_entry_count,
          totalDebitMinor: fromDbInt(s.total_debit_minor, "total_debit_minor").toString(),
          totalCreditMinor: fromDbInt(s.total_credit_minor, "total_credit_minor").toString(),
          sealedAtMs: s.sealed_at,
        });
      }
      for (const r of reversals) {
        reversalMap.set(r.reverses_journal_id, r.id);
      }
      for (const a of pendingApprovals) {
        pendingApprovalMap.set(a.subject_id, a.id);
      }
    }

    return jsonOk(
      {
        items: result.items.map((j) => {
          const seal = sealMap.get(j.id) ?? null;
          const reversedByJournalId = reversalMap.get(j.id) ?? null;
          const pendingApprovalId = pendingApprovalMap.get(j.id) ?? null;
          return {
            ...j,
            sealed: seal !== null,
            entryCount: seal?.entryCount ?? null,
            totalDebitMinor: seal?.totalDebitMinor ?? null,
            totalCreditMinor: seal?.totalCreditMinor ?? null,
            sealedAtMs: seal?.sealedAtMs ?? null,
            isReversed: reversedByJournalId !== null,
            reversedByJournalId,
            approvalQueued: pendingApprovalId !== null,
            pendingApprovalId,
          };
        }),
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
