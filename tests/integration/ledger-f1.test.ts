import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fromDbInt } from "@/lib/codecs";
import {
  isLedgerImmutableError,
  isUniqueConstraintError,
} from "@/lib/db-errors";
import {
  buildWalletLedgerPairStatements,
  captureHold,
  createHold,
  ensureSystemAccount,
  getAccountBalance,
  getHold,
  postJournalBatch,
  releaseHold,
  reverseJournal,
} from "@/modules/double-entry-ledger";
import { createParityFixtures, type ParityDriverFixture } from "../parity/harness";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const WALLET_ID = "22222222-2222-4222-8222-222222222222";
const CORR_ID = "44444444-4444-4444-8444-444444444444";

async function seedTenantAndWallet(fixture: ParityDriverFixture, fundMinor = 0n) {
  await fixture.port.executeBatch([
    {
      sql: `INSERT INTO tenants (id, slug, name, default_currency) VALUES (?, 'acme', 'Acme Corp', 'USD')`,
      params: [TENANT_ID],
    },
  ]);
  const cash = await ensureSystemAccount(fixture.port, {
    tenantId: TENANT_ID,
    code: "platform_cash_clearing:USD",
    name: "Cash Clearing",
    accountType: "asset",
    currency: "USD",
    allowNegative: true,
  });
  const clearing = await ensureSystemAccount(fixture.port, {
    tenantId: TENANT_ID,
    code: "payout_clearing:USD",
    name: "Payout Clearing",
    accountType: "asset",
    currency: "USD",
    allowNegative: true,
  });
  const pair = buildWalletLedgerPairStatements({
    tenantId: TENANT_ID,
    walletId: WALLET_ID,
    currency: "USD",
  });
  await fixture.port.executeBatch(pair.statements);

  if (fundMinor > 0n) {
    await postJournalBatch(fixture.port, {
      tenantId: TENANT_ID,
      journalType: "funding",
      currency: "USD",
      referenceType: "seed",
      referenceId: "seed-1",
      idempotencyKey: "seed-fund-1",
      description: "Opening funding",
      correlationId: CORR_ID,
      lines: [
        { accountId: cash.id, direction: "debit", amountMinor: fundMinor, currency: "USD" },
        { accountId: pair.ids.availableAccountId, direction: "credit", amountMinor: fundMinor, currency: "USD" },
      ],
    });
  }

  return { cash, clearing, availId: pair.ids.availableAccountId, heldId: pair.ids.heldAccountId };
}

const fixtures = createParityFixtures();

describe.each(fixtures)("F1 double-entry ledger invariants ($name)", (fixture) => {
  beforeEach(async () => {
    await fixture.reset();
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  it("L1: blocks UPDATE/DELETE on ledger_journals, ledger_entries, ledger_journal_seals", async () => {
    const { cash, availId } = await seedTenantAndWallet(fixture, 1000n);
    const posted = await postJournalBatch(fixture.port, {
      tenantId: TENANT_ID,
      journalType: "funding",
      currency: "USD",
      referenceType: "deposit",
      referenceId: "dep-1",
      idempotencyKey: "dep-1",
      description: "Second deposit",
      correlationId: CORR_ID,
      lines: [
        { accountId: cash.id, direction: "debit", amountMinor: 500n, currency: "USD" },
        { accountId: availId, direction: "credit", amountMinor: 500n, currency: "USD" },
      ],
    });

    for (const stmt of [
      `UPDATE ledger_journals SET description = 'x' WHERE id = '${posted.journalId}'`,
      `DELETE FROM ledger_journals WHERE id = '${posted.journalId}'`,
      `UPDATE ledger_entries SET amount_minor = 1 WHERE journal_id = '${posted.journalId}'`,
      `DELETE FROM ledger_entries WHERE journal_id = '${posted.journalId}'`,
      `UPDATE ledger_journal_seals SET total_debit_minor = 1 WHERE journal_id = '${posted.journalId}'`,
      `DELETE FROM ledger_journal_seals WHERE journal_id = '${posted.journalId}'`,
    ]) {
      await expect(fixture.port.executeBatch([{ sql: stmt }])).rejects.toSatisfy(isLedgerImmutableError);
    }
  });

  it("L2: rejects unbalanced, 1-entry, and mixed-currency journals cleanly", async () => {
    const { cash, availId } = await seedTenantAndWallet(fixture, 0n);

    await expect(
      postJournalBatch(fixture.port, {
        tenantId: TENANT_ID,
        journalType: "funding",
        currency: "USD",
        referenceType: "bad",
        referenceId: "bad-1",
        idempotencyKey: "bad-1",
        description: "Unbalanced",
        correlationId: CORR_ID,
        lines: [
          { accountId: cash.id, direction: "debit", amountMinor: 100n, currency: "USD" },
          { accountId: availId, direction: "credit", amountMinor: 99n, currency: "USD" },
        ],
      }),
    ).rejects.toThrow(/SEAL_UNBALANCED_JOURNAL/);

    await expect(
      postJournalBatch(fixture.port, {
        tenantId: TENANT_ID,
        journalType: "funding",
        currency: "USD",
        referenceType: "bad",
        referenceId: "bad-2",
        idempotencyKey: "bad-2",
        description: "Single entry",
        correlationId: CORR_ID,
        lines: [{ accountId: cash.id, direction: "debit", amountMinor: 100n, currency: "USD" }],
      }),
    ).rejects.toThrow(/SEAL_MIN_ENTRIES/);

    await expect(
      postJournalBatch(fixture.port, {
        tenantId: TENANT_ID,
        journalType: "funding",
        currency: "USD",
        referenceType: "bad",
        referenceId: "bad-3",
        idempotencyKey: "bad-3",
        description: "Mixed currency",
        correlationId: CORR_ID,
        lines: [
          { accountId: cash.id, direction: "debit", amountMinor: 100n, currency: "USD" },
          { accountId: availId, direction: "credit", amountMinor: 100n, currency: "EUR" },
        ],
      }),
    ).rejects.toThrow(/MIXED_CURRENCY_NOT_SUPPORTED/);
  });

  it("L3: reversal flips legs identically and rejects duplicate reversal", async () => {
    const { cash, availId } = await seedTenantAndWallet(fixture, 2500n);
    const orig = await postJournalBatch(fixture.port, {
      tenantId: TENANT_ID,
      journalType: "funding",
      currency: "USD",
      referenceType: "dep",
      referenceId: "dep-r",
      idempotencyKey: "dep-r",
      description: "Reversible deposit",
      correlationId: CORR_ID,
      lines: [
        { accountId: cash.id, direction: "debit", amountMinor: 1000n, currency: "USD" },
        { accountId: availId, direction: "credit", amountMinor: 1000n, currency: "USD" },
      ],
    });

    const rev = await reverseJournal(fixture.port, {
      tenantId: TENANT_ID,
      journalId: orig.journalId,
      idempotencyKey: "rev-dep-r-1",
      reason: "Duplicate deposit error",
      correlationId: CORR_ID,
    });
    expect(rev.totalMinor).toBe(1000n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, availId)).balance.amountMinor).toBe(2500n);

    // Double reversal must fail with 409 CONFLICT (ALREADY_REVERSED)
    await expect(
      reverseJournal(fixture.port, {
        tenantId: TENANT_ID,
        journalId: orig.journalId,
        idempotencyKey: "rev-dep-r-2",
        reason: "Retry reversal",
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("L4: 20 concurrent $10 holds on $50 wallet allow exactly 5 holds, zero negative available", async () => {
    const { availId, heldId } = await seedTenantAndWallet(fixture, 5000n);

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        createHold(fixture.port, {
          tenantId: TENANT_ID,
          walletId: WALLET_ID,
          availableAccountId: availId,
          heldAccountId: heldId,
          amountMinor: 1000n,
          currency: "USD",
          idempotencyKey: `hold-conc-${i}-${randomUUID()}`,
          correlationId: CORR_ID,
        }),
      ),
    );

    const ok = results.filter((r) => r.status === "fulfilled");
    const fail = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(5);
    expect(fail).toHaveLength(15);

    expect((await getAccountBalance(fixture.port, TENANT_ID, availId)).balance.amountMinor).toBe(0n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, heldId)).balance.amountMinor).toBe(5000n);

    // Release 1 hold and capture 1 hold cleanly
    const firstHold = (ok[0] as PromiseFulfilledResult<{ holdId: string; journalId: string }>).value;
    const secondHold = (ok[1] as PromiseFulfilledResult<{ holdId: string; journalId: string }>).value;
    const clearing = await ensureSystemAccount(fixture.port, {
      tenantId: TENANT_ID,
      code: "payout_clearing:USD",
      name: "Payout Clearing",
      accountType: "asset",
      currency: "USD",
      allowNegative: true,
    });

    await releaseHold(fixture.port, {
      tenantId: TENANT_ID,
      holdId: firstHold.holdId,
      idempotencyKey: "rel-first",
      correlationId: CORR_ID,
    });
    await captureHold(fixture.port, {
      tenantId: TENANT_ID,
      holdId: secondHold.holdId,
      destinationAccountId: clearing.id,
      idempotencyKey: "cap-second",
      correlationId: CORR_ID,
    });

    expect((await getHold(fixture.port, TENANT_ID, firstHold.holdId))?.status).toBe("released");
    expect((await getHold(fixture.port, TENANT_ID, secondHold.holdId))?.status).toBe("captured");
    expect((await getAccountBalance(fixture.port, TENANT_ID, availId)).balance.amountMinor).toBe(1000n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, heldId)).balance.amountMinor).toBe(3000n);
  });

  it("L5: recomputed SUM(signed entries) matches ledger_account_balances projection 100%", async () => {
    const { availId, heldId } = await seedTenantAndWallet(fixture, 7500n);
    const hold = await createHold(fixture.port, {
      tenantId: TENANT_ID,
      walletId: WALLET_ID,
      availableAccountId: availId,
      heldAccountId: heldId,
      amountMinor: 2500n,
      currency: "USD",
      idempotencyKey: "recon-hold-1",
      correlationId: CORR_ID,
    });
    expect(hold.holdId).toBeTruthy();

    const driftRows = await fixture.port.queryAll<{ account_id: string; actual_minor: number; expected_minor: number }>(
      `SELECT a.id AS account_id,
              b.balance_minor AS actual_minor,
              COALESCE(SUM(
                CASE
                  WHEN a.normal_balance = 'debit' AND e.direction = 'debit' THEN e.amount_minor
                  WHEN a.normal_balance = 'debit' AND e.direction = 'credit' THEN -e.amount_minor
                  WHEN a.normal_balance = 'credit' AND e.direction = 'credit' THEN e.amount_minor
                  ELSE -e.amount_minor
                END
              ), 0) AS expected_minor
       FROM ledger_accounts a
       JOIN ledger_account_balances b ON b.account_id = a.id
       LEFT JOIN ledger_entries e ON e.account_id = a.id
         AND EXISTS (SELECT 1 FROM ledger_journal_seals s WHERE s.journal_id = e.journal_id)
       WHERE a.tenant_id = ?
       GROUP BY a.id, a.normal_balance, b.balance_minor
       HAVING actual_minor != expected_minor`,
      [TENANT_ID],
    );

    expect(driftRows).toEqual([]);
    const availBal = await getAccountBalance(fixture.port, TENANT_ID, availId);
    expect(fromDbInt(availBal.balance.amountMinor)).toBe(5000n);
    expect(isUniqueConstraintError(new Error("D1_ERROR: UNIQUE constraint failed: x"))).toBe(true);
  });
});
