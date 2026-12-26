import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fromDbInt } from "@/lib/codecs";
import { MockPayoutProvider } from "@/lib/providers/payout";
import {
  buildWalletLedgerPairStatements,
  createHold,
  ensureSystemAccount,
  getAccountBalance,
  postJournalBatch,
} from "@/modules/double-entry-ledger";
import {
  listReconciliationExceptions,
  runReconciliation,
  updateExceptionStatus,
  type SettlementSource,
} from "@/modules/reconciliation-audit";
import {
  createDraftTransfer,
  transitionTransfer,
} from "@/modules/transfers-payouts";
import { createParityFixtures, type ParityDriverFixture } from "../parity/harness";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WALLET_ID = "22222222-2222-4222-8222-222222222222";
const CORR_ID = "44444444-4444-4444-8444-444444444444";

async function seedLedger(fixture: ParityDriverFixture, fundMinor = 10000n) {
  await fixture.port.executeBatch([
    {
      sql: `INSERT INTO tenants (id, slug, name, default_currency) VALUES (?, 'acme', 'Acme', 'USD')`,
      params: [TENANT_ID],
    },
    {
      sql: `INSERT INTO user (id, name, email) VALUES (?, 'Finance', 'finance@acme.test')`,
      params: [USER_ID],
    },
    {
      sql: `INSERT INTO tenant_transfer_limits (id, tenant_id, currency, per_tx_limit_minor, daily_limit_minor, approval_threshold_minor, updated_by_user_id)
            VALUES (?, ?, 'USD', 100000, 500000, 10000, ?)`,
      params: [randomUUID(), TENANT_ID, USER_ID],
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
  const pair = buildWalletLedgerPairStatements({
    tenantId: TENANT_ID,
    walletId: WALLET_ID,
    currency: "USD",
  });
  await fixture.port.executeBatch(pair.statements);

  await postJournalBatch(fixture.port, {
    tenantId: TENANT_ID,
    journalType: "funding",
    currency: "USD",
    referenceType: "seed",
    referenceId: "seed-1",
    idempotencyKey: "seed-fund-1",
    description: "Initial wallet balance",
    correlationId: CORR_ID,
    lines: [
      { accountId: cash.id, direction: "debit", amountMinor: fundMinor, currency: "USD" },
      { accountId: pair.ids.availableAccountId, direction: "credit", amountMinor: fundMinor, currency: "USD" },
    ],
  });

  return { cash, availId: pair.ids.availableAccountId, heldId: pair.ids.heldAccountId };
}

const fixtures = createParityFixtures();

describe.each(fixtures)("F3 3-level reconciliation & exception queue ($name)", (fixture) => {
  beforeEach(async () => {
    await fixture.reset();
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  it("R1: clean balanced ledger, projection, and mocked settlement yield clean runs (0 exceptions)", async () => {
    const { availId, heldId } = await seedLedger(fixture, 10000n);
    const provider = new MockPayoutProvider({ sandboxMode: true });

    await createHold(fixture.port, {
      tenantId: TENANT_ID,
      walletId: WALLET_ID,
      availableAccountId: availId,
      heldAccountId: heldId,
      amountMinor: 2000n,
      currency: "USD",
      idempotencyKey: "clean-hold-1",
      correlationId: CORR_ID,
    });

    const l1 = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L1_ledger",
      triggeredBy: "cron",
      correlationId: CORR_ID,
    });
    const l2 = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L2_projection",
      triggeredBy: "cron",
      correlationId: CORR_ID,
    });
    const l3 = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L3_external",
      triggeredBy: "cron",
      correlationId: CORR_ID,
      settlementSource: {
        providerName: provider.name,
        listSettlements: (s, u) => provider.listSettlements(s, u),
      },
    });

    expect(l1.run.status).toBe("clean");
    expect(l1.exceptionsDetected).toBe(0);
    expect(l2.run.status).toBe("clean");
    expect(l2.exceptionsDetected).toBe(0);
    expect(l3.run.status).toBe("clean");
    expect(l3.exceptionsDetected).toBe(0);
  });

  it("R2: detects synthetic unsealed journal (UNSEALED_JOURNAL, critical)", async () => {
    await seedLedger(fixture, 5000n);
    const badJournalId = randomUUID();
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO ledger_journals (id, tenant_id, journal_type, currency, minor_unit_exponent, reference_type, reference_id, idempotency_key, description, correlation_id)
              VALUES (?, ?, 'adjustment', 'USD', 2, 'bad', 'unsealed-1', 'unsealed-idem-1', 'Bypassed seal', ?)`,
        params: [badJournalId, TENANT_ID, CORR_ID],
      },
    ]);

    const res = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L1_ledger",
      triggeredBy: USER_ID,
      correlationId: CORR_ID,
    });
    expect(res.run.status).toBe("exceptions_found");
    const open = await listReconciliationExceptions(fixture.port, {
      tenantId: TENANT_ID,
      status: "open",
    });
    expect(open).toHaveLength(1);
    expect(open[0]?.code).toBe("UNSEALED_JOURNAL");
    expect(open[0]?.severity).toBe("critical");
    expect(open[0]?.entity_id).toBe(badJournalId);
  });

  it("R3: detects synthetic balance projection drift WITHOUT auto-mutating ledger", async () => {
    const { availId } = await seedLedger(fixture, 5000n);

    // Simulate corrupt projection cache (never happens via app code)
    await fixture.rawExec(
      `UPDATE ledger_account_balances SET balance_minor = 4700 WHERE account_id = '${availId}'`,
    );

    const res = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L2_projection",
      triggeredBy: "cron",
      correlationId: CORR_ID,
    });
    expect(res.run.status).toBe("exceptions_found");
    const open = await listReconciliationExceptions(fixture.port, {
      tenantId: TENANT_ID,
      level: "L2_projection",
      status: "open",
    });
    expect(open).toHaveLength(1);
    expect(open[0]?.code).toBe("BALANCE_PROJECTION_DRIFT");
    expect(fromDbInt(open[0]?.expected_minor)).toBe(5000n);
    expect(fromDbInt(open[0]?.actual_minor)).toBe(4700n);
    expect(fromDbInt(open[0]?.delta_minor)).toBe(-300n);

    // Confirm reconciliation NEVER auto-fixed the projection/ledger
    expect((await getAccountBalance(fixture.port, TENANT_ID, availId)).balance.amountMinor).toBe(4700n);
  });

  it("R4: deduplicates repeated open exceptions by fingerprint", async () => {
    const { availId } = await seedLedger(fixture, 5000n);
    await fixture.rawExec(
      `UPDATE ledger_account_balances SET balance_minor = 4999 WHERE account_id = '${availId}'`,
    );

    const run1 = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L2_projection",
      triggeredBy: "cron",
      correlationId: CORR_ID,
    });
    const run2 = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L2_projection",
      triggeredBy: "cron",
      correlationId: CORR_ID,
    });

    expect(run1.newExceptionsCreated).toBe(1);
    expect(run2.newExceptionsCreated).toBe(0);
    expect(run2.dedupedExceptionsUpdated).toBe(1);

    const allOpen = await listReconciliationExceptions(fixture.port, {
      tenantId: TENANT_ID,
      status: "open",
    });
    expect(allOpen).toHaveLength(1);
  });

  it("R5: detects external settlement amount mismatch (EXTERNAL_AMOUNT_MISMATCH, critical)", async () => {
    const { availId, heldId } = await seedLedger(fixture, 10000n);
    const provider = new MockPayoutProvider({ sandboxMode: true });

    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_ID,
      sourceAvailableAccountId: availId,
      sourceHeldAccountId: heldId,
      externalBeneficiaryRef: "tok_settle_sync_01",
      amountMinor: 2500n,
      currency: "USD",
      idempotencyKey: "recon-l3-tr-1",
      makerUserId: USER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "auto_authorize", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "dispatch", provider, correlationId: CORR_ID });
    expect(tr.status).toBe("settled");

    const mismatchedSource: SettlementSource = {
      providerName: "mock_payout",
      async listSettlements() {
        return [
          {
            providerSettlementRef: tr.provider_settlement_ref ?? "ps_bad",
            providerPayoutRef: tr.provider_transfer_ref!,
            currency: "USD",
            amountMinor: "2499", // 1 cent short!
            settledAtIso: new Date().toISOString(),
          },
        ];
      },
    };

    const res = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L3_external",
      triggeredBy: USER_ID,
      correlationId: CORR_ID,
      windowStartMs: Date.now() - 60_000,
      windowEndMs: Date.now() + 60_000,
      settlementSource: mismatchedSource,
    });
    expect(res.run.status).toBe("exceptions_found");
    const open = await listReconciliationExceptions(fixture.port, {
      tenantId: TENANT_ID,
      level: "L3_external",
    });
    expect(open).toHaveLength(1);
    expect(open[0]?.code).toBe("EXTERNAL_AMOUNT_MISMATCH");
    expect(open[0]?.severity).toBe("critical");
    expect(fromDbInt(open[0]?.delta_minor)).toBe(1n);
  });

  it("R6: enforces resolution note >= 10 chars and audits resolution transition", async () => {
    const { availId } = await seedLedger(fixture, 5000n);
    await fixture.rawExec(
      `UPDATE ledger_account_balances SET balance_minor = 4800 WHERE account_id = '${availId}'`,
    );

    await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L2_projection",
      triggeredBy: "cron",
      correlationId: CORR_ID,
    });
    const [exc] = await listReconciliationExceptions(fixture.port, {
      tenantId: TENANT_ID,
      status: "open",
    });
    expect(exc).toBeDefined();

    await expect(
      updateExceptionStatus(fixture.port, {
        tenantId: TENANT_ID,
        exceptionId: exc!.id,
        nextStatus: "resolved",
        actorUserId: USER_ID,
        resolutionNote: "too short",
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    const investigating = await updateExceptionStatus(fixture.port, {
      tenantId: TENANT_ID,
      exceptionId: exc!.id,
      nextStatus: "investigating",
      actorUserId: USER_ID,
      correlationId: CORR_ID,
    });
    expect(investigating.status).toBe("investigating");

    const resolved = await updateExceptionStatus(fixture.port, {
      tenantId: TENANT_ID,
      exceptionId: exc!.id,
      nextStatus: "resolved",
      actorUserId: USER_ID,
      resolutionNote: "Verified synthetic test drift and scheduled rebuild.",
      correlationId: CORR_ID,
    });
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolved_by_user_id).toBe(USER_ID);
    expect(resolved.resolved_at).toBeGreaterThan(0);

    // Terminal exception cannot transition again
    await expect(
      updateExceptionStatus(fixture.port, {
        tenantId: TENANT_ID,
        exceptionId: exc!.id,
        nextStatus: "waived",
        actorUserId: USER_ID,
        resolutionNote: "Trying to re-close a resolved exception",
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: "INVALID_TRANSITION" });
  });
});
