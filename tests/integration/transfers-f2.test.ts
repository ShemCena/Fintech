import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { MockPayoutProvider } from "@/lib/providers/payout";
import {
  buildWalletLedgerPairStatements,
  ensureSystemAccount,
  getAccountBalance,
  getHold,
  postJournalBatch,
} from "@/modules/double-entry-ledger";
import {
  computeTransferPayloadHash,
  createDraftTransfer,
  getTransferWithEvents,
  transitionTransfer,
} from "@/modules/transfers-payouts";
import { createParityFixtures, type ParityDriverFixture } from "../parity/harness";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const MAKER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHECKER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WALLET_SRC = "22222222-2222-4222-8222-222222222221";
const WALLET_DST = "22222222-2222-4222-8222-222222222222";
const CORR_ID = "44444444-4444-4444-8444-444444444444";

async function seedTransferEnv(fixture: ParityDriverFixture, fundMinor = 10000n) {
  await fixture.port.executeBatch([
    {
      sql: `INSERT INTO tenants (id, slug, name, default_currency) VALUES (?, 'acme', 'Acme', 'USD')`,
      params: [TENANT_ID],
    },
    {
      sql: `INSERT INTO user (id, name, email) VALUES (?, 'Maker', 'maker@acme.test')`,
      params: [MAKER_ID],
    },
    {
      sql: `INSERT INTO user (id, name, email) VALUES (?, 'Checker', 'checker@acme.test')`,
      params: [CHECKER_ID],
    },
    {
      sql: `INSERT INTO tenant_transfer_limits (id, tenant_id, currency, per_tx_limit_minor, daily_limit_minor, approval_threshold_minor, updated_by_user_id)
            VALUES (?, ?, 'USD', 100000, 500000, 10000, ?)`,
      params: [randomUUID(), TENANT_ID, MAKER_ID],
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
  const payoutClearing = await ensureSystemAccount(fixture.port, {
    tenantId: TENANT_ID,
    code: "payout_clearing:USD",
    name: "Payout Clearing",
    accountType: "asset",
    currency: "USD",
    allowNegative: true,
  });

  const src = buildWalletLedgerPairStatements({ tenantId: TENANT_ID, walletId: WALLET_SRC, currency: "USD" });
  const dst = buildWalletLedgerPairStatements({ tenantId: TENANT_ID, walletId: WALLET_DST, currency: "USD" });
  await fixture.port.executeBatch([...src.statements, ...dst.statements]);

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
      { accountId: src.ids.availableAccountId, direction: "credit", amountMinor: fundMinor, currency: "USD" },
    ],
  });

  return { src: src.ids, dst: dst.ids, payoutClearing };
}

const fixtures = createParityFixtures();

describe.each(fixtures)("F2 transfer state machine & holds ($name)", (fixture) => {
  beforeEach(async () => {
    await fixture.reset();
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  it("T1: rejects illegal transitions cleanly with 409 INVALID_TRANSFER_TRANSITION", async () => {
    const { src } = await seedTransferEnv(fixture);
    const tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 1000n,
      currency: "USD",
      idempotencyKey: "tr-t1",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });

    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: tr.id,
        action: "provider_settled",
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: "INVALID_TRANSITION" });

    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: tr.id,
        action: "dispatch",
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: "INVALID_TRANSITION" });
  });

  it("T2: separates authorization (hold) from settlement (clearing)", async () => {
    const { src, payoutClearing } = await seedTransferEnv(fixture, 10000n);
    const provider = new MockPayoutProvider();

    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_sync_01",
      amountMinor: 3000n,
      currency: "USD",
      idempotencyKey: "tr-t2",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "submit",
      actorId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "auto_authorize",
      actorId: MAKER_ID,
      correlationId: CORR_ID,
    });

    expect(tr.status).toBe("authorized");
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.availableAccountId)).balance.amountMinor).toBe(7000n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.heldAccountId)).balance.amountMinor).toBe(3000n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, payoutClearing.id)).balance.amountMinor).toBe(0n);

    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "dispatch",
      actorId: MAKER_ID,
      provider,
      correlationId: CORR_ID,
    });
    expect(tr.status).toBe("settled");
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.heldAccountId)).balance.amountMinor).toBe(0n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, payoutClearing.id)).balance.amountMinor).toBe(-3000n);
    expect((await getHold(fixture.port, TENANT_ID, tr.hold_id!))?.status).toBe("captured");
  });

  it("T3: cancellation_pending keeps hold active; already_settled captures without double-refund", async () => {
    const { src } = await seedTransferEnv(fixture, 5000n);
    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_cancel_pend_01",
      amountMinor: 2000n,
      currency: "USD",
      idempotencyKey: "tr-t3",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "auto_authorize", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "dispatch", correlationId: CORR_ID });
    expect(tr.status).toBe("processing");

    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "request_cancel", correlationId: CORR_ID });
    expect(tr.status).toBe("cancellation_pending");
    expect((await getHold(fixture.port, TENANT_ID, tr.hold_id!))?.status).toBe("active");
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.availableAccountId)).balance.amountMinor).toBe(3000n);

    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "already_settled",
      actorType: "provider_webhook",
      providerSettlementRef: "ps_999",
      correlationId: CORR_ID,
    });
    expect(tr.status).toBe("settled");
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.availableAccountId)).balance.amountMinor).toBe(3000n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.heldAccountId)).balance.amountMinor).toBe(0n);
  });

  it("T4: editing pending_approval transfer invalidates pending approval and resets to draft", async () => {
    const { src } = await seedTransferEnv(fixture, 10000n);
    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 5000n,
      currency: "USD",
      idempotencyKey: "tr-t4",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "route_approval", correlationId: CORR_ID });

    const apprId = randomUUID();
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO approval_requests (id, tenant_id, subject_type, subject_id, subject_version, payload_hash, currency, amount_minor, minor_unit_exponent, maker_user_id, reason, status, expires_at)
              VALUES (?, ?, 'transfer', ?, ?, ?, 'USD', 5000, 2, ?, 'ABOVE_THRESHOLD', 'pending', ?)`,
        params: [apprId, TENANT_ID, tr.id, tr.version, tr.payload_hash, MAKER_ID, Date.now() + 86_400_000],
      },
    ]);

    const oldHash = tr.payload_hash;
    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "edit_draft",
      edit: { amountMinor: 6000n },
      correlationId: CORR_ID,
    });
    expect(tr.status).toBe("draft");
    expect(tr.payload_hash).not.toBe(oldHash);

    const apprRow = await fixture.port.queryFirst<{ status: string }>(
      `SELECT status FROM approval_requests WHERE id = ?`,
      [apprId],
    );
    expect(apprRow?.status).toBe("invalidated");

    // Re-submit and reject stale payload hash approval
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "route_approval", correlationId: CORR_ID });
    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: tr.id,
        action: "approve",
        approval: { approvalId: apprId, approvedPayloadHash: oldHash, checkerUserId: CHECKER_ID },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("T5: concurrent CAS transition race allows exactly 1 winner and rolls back loser", async () => {
    const { src } = await seedTransferEnv(fixture, 5000n);
    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 1500n,
      currency: "USD",
      idempotencyKey: "tr-t5",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });

    const [a, b] = await Promise.allSettled([
      transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "auto_authorize", expectedVersion: tr.version, correlationId: CORR_ID }),
      transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "auto_authorize", expectedVersion: tr.version, correlationId: CORR_ID }),
    ]);

    const ok = [a, b].filter((r) => r.status === "fulfilled");
    const fail = [a, b].filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(fail).toHaveLength(1);
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.availableAccountId)).balance.amountMinor).toBe(3500n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.heldAccountId)).balance.amountMinor).toBe(1500n);
  });

  it("T6: blocks maker self-approval (403 SELF_APPROVAL_FORBIDDEN)", async () => {
    const { src } = await seedTransferEnv(fixture, 5000n);
    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 4000n,
      currency: "USD",
      idempotencyKey: "tr-t6",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "route_approval", correlationId: CORR_ID });

    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: tr.id,
        action: "approve",
        approval: {
          approvalId: randomUUID(),
          approvedPayloadHash: tr.payload_hash,
          checkerUserId: MAKER_ID,
        },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // Valid checker succeeds ONLY with a persisted, approved, unexpired approval_requests row
    const validHash = await computeTransferPayloadHash({
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      destinationWalletId: null,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: "4000",
      currency: "USD",
      minorUnitExponent: 2,
      memo: null,
    });
    const validApprovalId = randomUUID();
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO approval_requests (id, tenant_id, subject_type, subject_id, subject_version, payload_hash, currency, amount_minor, minor_unit_exponent, maker_user_id, checker_user_id, reason, status, expires_at, decided_at)
              VALUES (?, ?, 'transfer', ?, ?, ?, 'USD', 4000, 2, ?, ?, 'ABOVE_THRESHOLD', 'approved', ?, ?)`,
        params: [
          validApprovalId,
          TENANT_ID,
          tr.id,
          tr.version,
          validHash,
          MAKER_ID,
          CHECKER_ID,
          Date.now() + 86_400_000,
          Date.now(),
        ],
      },
    ]);
    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "approve",
      approval: {
        approvalId: validApprovalId,
        approvedPayloadHash: validHash,
        checkerUserId: CHECKER_ID,
      },
      correlationId: CORR_ID,
    });
    expect(tr.status).toBe("authorized");
  });

  it("T7: ambiguous provider timeout keeps status processing and preserves idempotencyKey; transfer_events immutable", async () => {
    const { src, dst } = await seedTransferEnv(fixture, 5000n);
    const provider = new MockPayoutProvider();

    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_timeout_01",
      amountMinor: 1000n,
      currency: "USD",
      idempotencyKey: "tr-t7-timeout",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "auto_authorize", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "dispatch",
      provider,
      correlationId: CORR_ID,
    });
    expect(tr.status).toBe("processing");
    expect((await getHold(fixture.port, TENANT_ID, tr.hold_id!))?.status).toBe("active");

    // Re-calling provider with SAME idempotencyKey returns existing processing record
    const retryRes = await provider.initiatePayout({
      transferId: tr.id,
      tenantId: TENANT_ID,
      idempotencyKey: tr.idempotency_key,
      currency: "USD",
      amountMinor: 1000n,
      minorUnitExponent: 2,
      beneficiaryToken: "tok_timeout_01",
      referenceNote: "retry",
    });
    expect(retryRes.state).toBe("processing");

    // Also verify internal transfer happy path settles atomically
    let internal = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "internal",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      destinationWalletId: WALLET_DST,
      destinationAccountId: dst.availableAccountId,
      amountMinor: 500n,
      currency: "USD",
      idempotencyKey: "tr-t7-internal",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    internal = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: internal.id, action: "submit", correlationId: CORR_ID });
    internal = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: internal.id, action: "auto_authorize", correlationId: CORR_ID });
    internal = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: internal.id, action: "dispatch", correlationId: CORR_ID });
    expect(internal.status).toBe("settled");
    expect((await getAccountBalance(fixture.port, TENANT_ID, dst.availableAccountId)).balance.amountMinor).toBe(500n);

    const { events } = await getTransferWithEvents(fixture.port, TENANT_ID, internal.id);
    expect(events.map((e) => e.to_status)).toEqual(["draft", "initiated", "authorized", "settled"]);

    await expect(
      fixture.port.executeBatch([{ sql: `DELETE FROM transfer_events WHERE transfer_id = '${internal.id}'` }]),
    ).rejects.toThrow(/TRANSFER_EVENTS_IMMUTABLE/);
  });
});
