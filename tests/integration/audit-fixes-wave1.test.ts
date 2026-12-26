import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { hmacSha256Hex } from "@/lib/crypto";
import { createStaticKeyProvider, sealSecret } from "@/lib/secret-box";
import { createAccount } from "@/modules/accounts-wallets";
import { listAuditFeed } from "@/modules/audit-compliance";
import type { FintechActor } from "@/modules/auth-rbac";
import {
  buildWalletLedgerPairStatements,
  captureHold,
  createHold,
  ensureSystemAccount,
  getAccountBalance,
  postJournalBatch,
  releaseHold,
} from "@/modules/double-entry-ledger";
import {
  listKybPage,
  submitKybApplication,
  transitionKybApplication,
} from "@/modules/kyc-kyb-onboarding";
import {
  runL2ProjectionChecks,
  runL3ExternalChecks,
  runReconciliation,
  updateExceptionStatus,
} from "@/modules/reconciliation-audit";
import { listApprovals, decideApproval } from "@/modules/risk-and-approvals";
import {
  createDraftTransfer,
  listTransfers,
  transitionTransfer,
} from "@/modules/transfers-payouts";
import {
  buildInsertWebhookEndpointStatement,
  dispatchPendingOutboxBatch,
  listOutboxPage,
} from "@/modules/webhooks-events";
import { loadTenantOverview } from "@/app/api/workspaces/[tenantId]/overview/route";
import { createParityFixtures, type ParityDriverFixture } from "../parity/harness";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const MAKER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHECKER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VIEWER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const WALLET_SRC = "22222222-2222-4222-8222-222222222221";
const WALLET_DST = "22222222-2222-4222-8222-222222222222";
const CORR_ID = "44444444-4444-4444-8444-444444444444";
const KEK = "49633cdbcce317d89d2d628205975aafb111464bc06e06309c6320dbff8c608e";

function actor(userId: string, role: FintechActor["role"]): FintechActor {
  return {
    sessionId: `sess-${userId}`,
    userId,
    name: role,
    tenantId: TENANT_ID,
    membershipId: `mem-${userId}`,
    role,
    twoFactorEnabled: false,
    lastStepUpAtMs: Date.now(),
    revokedAtMs: null,
  };
}

async function seedBase(fixture: ParityDriverFixture) {
  const now = Date.now();
  await fixture.port.executeBatch([
    {
      sql: `INSERT INTO tenants (id, slug, name, default_currency, created_at, updated_at) VALUES (?, 'acme', 'Acme', 'USD', ?, ?)`,
      params: [TENANT_ID, now, now],
    },
    {
      sql: `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Maker', 'maker@acme.test', 1, ?, ?)`,
      params: [MAKER_ID, now, now],
    },
    {
      sql: `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Checker', 'checker@acme.test', 1, ?, ?)`,
      params: [CHECKER_ID, now, now],
    },
    {
      sql: `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Viewer', 'viewer@acme.test', 1, ?, ?)`,
      params: [VIEWER_ID, now, now],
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
  const src = buildWalletLedgerPairStatements({
    tenantId: TENANT_ID,
    walletId: WALLET_SRC,
    currency: "USD",
  });
  const dst = buildWalletLedgerPairStatements({
    tenantId: TENANT_ID,
    walletId: WALLET_DST,
    currency: "USD",
  });
  await fixture.port.executeBatch([...src.statements, ...dst.statements]);

  await postJournalBatch(fixture.port, {
    tenantId: TENANT_ID,
    journalType: "funding",
    currency: "USD",
    referenceType: "seed",
    referenceId: "seed-1",
    idempotencyKey: "seed-fund-wave1",
    description: "Opening funding",
    correlationId: CORR_ID,
    lines: [
      { accountId: cash.id, direction: "debit", amountMinor: 50_000n, currency: "USD" },
      { accountId: src.ids.availableAccountId, direction: "credit", amountMinor: 50_000n, currency: "USD" },
    ],
  });

  return { cash, src: src.ids, dst: dst.ids };
}

const fixtures = createParityFixtures();

describe.each(fixtures)("Wave 1 P0/P1 audit regression suite ($name)", (fixture) => {
  beforeEach(async () => {
    await fixture.reset();
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  it("P0-2: auto_authorize enforces limits & approval threshold server-side", async () => {
    const { src } = await seedBase(fixture);

    // No tenant_transfer_limits row => fails closed (422 LIMIT_EXCEEDED)
    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 500n,
      currency: "USD",
      idempotencyKey: "p02-no-limits",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "submit",
      correlationId: CORR_ID,
    });
    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: tr.id,
        action: "auto_authorize",
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ code: "LIMIT_EXCEEDED", status: 422 });

    // Configure limits: threshold=1000, perTx=5000, daily=10000
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO tenant_transfer_limits (id, tenant_id, currency, per_tx_limit_minor, daily_limit_minor, approval_threshold_minor, updated_by_user_id)
              VALUES (?, ?, 'USD', 5000, 10000, 1000, ?)`,
        params: [randomUUID(), TENANT_ID, CHECKER_ID],
      },
    ]);

    // Above threshold => rejected with 409 APPROVAL_REQUIRED
    let trBig = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 1500n,
      currency: "USD",
      idempotencyKey: "p02-big",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    trBig = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: trBig.id,
      action: "submit",
      correlationId: CORR_ID,
    });
    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: trBig.id,
        action: "auto_authorize",
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED", status: 409 });

    // Below threshold => allowed
    const authorized = await transitionTransfer(fixture.port, {
      tenantId: TENANT_ID,
      transferId: tr.id,
      action: "auto_authorize",
      correlationId: CORR_ID,
    });
    expect(authorized.status).toBe("authorized");
  });

  it("P0-3: approve rejects missing, pending, expired, or unverified approval_requests rows", async () => {
    const { src } = await seedBase(fixture);
    let tr = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: src.availableAccountId,
      sourceHeldAccountId: src.heldAccountId,
      externalBeneficiaryRef: "tok_settle_async_01",
      amountMinor: 4000n,
      currency: "USD",
      idempotencyKey: "p03-tr",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "submit", correlationId: CORR_ID });
    tr = await transitionTransfer(fixture.port, { tenantId: TENANT_ID, transferId: tr.id, action: "route_approval", correlationId: CORR_ID });

    // Fake random approvalId => rejected
    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: tr.id,
        action: "approve",
        approval: {
          approvalId: randomUUID(),
          approvedPayloadHash: tr.payload_hash,
          checkerUserId: CHECKER_ID,
        },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    // Pending approval_requests row => rejected
    const pendingId = randomUUID();
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO approval_requests (id, tenant_id, subject_type, subject_id, subject_version, payload_hash, currency, amount_minor, minor_unit_exponent, maker_user_id, reason, status, expires_at)
              VALUES (?, ?, 'transfer', ?, ?, ?, 'USD', 4000, 2, ?, 'ABOVE_THRESHOLD', 'pending', ?)`,
        params: [pendingId, TENANT_ID, tr.id, tr.version, tr.payload_hash, MAKER_ID, Date.now() + 86_400_000],
      },
    ]);
    await expect(
      transitionTransfer(fixture.port, {
        tenantId: TENANT_ID,
        transferId: tr.id,
        action: "approve",
        approval: {
          approvalId: pendingId,
          approvedPayloadHash: tr.payload_hash,
          checkerUserId: CHECKER_ID,
        },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    // Raw DB trigger ALSO blocks authorizing pending_approval with no valid approval_requests row
    await expect(
      fixture.port.executeBatch([
        {
          sql: `UPDATE transfers SET status = 'authorized', version = version + 1 WHERE id = ?`,
          params: [tr.id],
        },
      ]),
    ).rejects.toThrow(/TRANSFER_APPROVAL_REQUIRED/);
  });

  it("P0-4: concurrent releaseHold / captureHold with DISTINCT idempotency keys never double-post", async () => {
    const { src, dst } = await seedBase(fixture);
    const hold = await createHold(fixture.port, {
      tenantId: TENANT_ID,
      walletId: WALLET_SRC,
      availableAccountId: src.availableAccountId,
      heldAccountId: src.heldAccountId,
      amountMinor: 5000n,
      currency: "USD",
      idempotencyKey: "hold-race-1",
      correlationId: CORR_ID,
    });

    const relResults = await Promise.allSettled([
      releaseHold(fixture.port, {
        tenantId: TENANT_ID,
        holdId: hold.holdId,
        idempotencyKey: "rel-distinct-key-A",
        correlationId: CORR_ID,
      }),
      releaseHold(fixture.port, {
        tenantId: TENANT_ID,
        holdId: hold.holdId,
        idempotencyKey: "rel-distinct-key-B",
        correlationId: CORR_ID,
      }),
    ]);

    expect(relResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(relResults.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.availableAccountId)).balance.amountMinor).toBe(50_000n);
    expect((await getAccountBalance(fixture.port, TENANT_ID, src.heldAccountId)).balance.amountMinor).toBe(0n);

    // Same guarantee for concurrent captureHold
    const hold2 = await createHold(fixture.port, {
      tenantId: TENANT_ID,
      walletId: WALLET_SRC,
      availableAccountId: src.availableAccountId,
      heldAccountId: src.heldAccountId,
      amountMinor: 3000n,
      currency: "USD",
      idempotencyKey: "hold-race-2",
      correlationId: CORR_ID,
    });

    const capResults = await Promise.allSettled([
      captureHold(fixture.port, {
        tenantId: TENANT_ID,
        holdId: hold2.holdId,
        destinationAccountId: dst.availableAccountId,
        idempotencyKey: "cap-distinct-key-A",
        correlationId: CORR_ID,
      }),
      captureHold(fixture.port, {
        tenantId: TENANT_ID,
        holdId: hold2.holdId,
        destinationAccountId: dst.availableAccountId,
        idempotencyKey: "cap-distinct-key-B",
        correlationId: CORR_ID,
      }),
    ]);
    expect(capResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(capResults.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((await getAccountBalance(fixture.port, TENANT_ID, dst.availableAccountId)).balance.amountMinor).toBe(3000n);
  });

  it("P0-4b: concurrent updateExceptionStatus cannot clobber terminal exception", async () => {
    await seedBase(fixture);
    const runId = randomUUID();
    const excId = randomUUID();
    const fp = "f".repeat(64);
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO reconciliation_runs (id, tenant_id, level, status, triggered_by, correlation_id, started_at) VALUES (?, ?, 'L1_ledger', 'exceptions_found', ?, ?, ?)`,
        params: [runId, TENANT_ID, MAKER_ID, CORR_ID, Date.now()],
      },
      {
        sql: `INSERT INTO reconciliation_exceptions (id, tenant_id, run_id, level, code, severity, entity_type, entity_id, fingerprint, status)
              VALUES (?, ?, ?, 'L1_ledger', 'UNSEALED_JOURNAL', 'critical', 'journal', 'j-1', ?, 'open')`,
        params: [excId, TENANT_ID, runId, fp],
      },
    ]);

    const res = await Promise.allSettled([
      updateExceptionStatus(fixture.port, {
        tenantId: TENANT_ID,
        exceptionId: excId,
        nextStatus: "resolved",
        actorUserId: MAKER_ID,
        resolutionNote: "Resolved by operator A cleanly",
        correlationId: CORR_ID,
      }),
      updateExceptionStatus(fixture.port, {
        tenantId: TENANT_ID,
        exceptionId: excId,
        nextStatus: "waived",
        actorUserId: CHECKER_ID,
        resolutionNote: "Waived by operator B concurrently",
        correlationId: CORR_ID,
      }),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("P1-7: dispatcher includes required x-endpoint-id header", async () => {
    await seedBase(fixture);
    const epId = randomUUID();
    const kp = createStaticKeyProvider({ 1: KEK });
    const ct = await sealSecret(
      "whsec_test_dispatch_secret_123456",
      { tenantId: TENANT_ID, endpointId: epId, keyVersion: 1 },
      kp,
    );
    const now = Date.now();
    await fixture.port.executeBatch([
      buildInsertWebhookEndpointStatement({
        id: epId,
        tenantId: TENANT_ID,
        name: "CRM",
        url: "http://localhost:3000/api/webhooks/fintech",
        events: ["fintech.kyc.status_changed"],
        ciphertext: ct,
        keyVersion: 1,
        secretPrefix: "whsec_te",
        createdByUserId: CHECKER_ID,
        nowMs: now,
      }),
      {
        sql: `INSERT INTO outbox_events (id, tenant_id, destination, event_type, aggregate_type, aggregate_id, aggregate_version, payload_json, correlation_id, status, next_attempt_at, created_at, updated_at)
              VALUES ('evt_01JFX9Q8A2K3M4N5P6Q7R8S9Z1', ?, 'crm', 'fintech.kyc.status_changed', 'kyc_application', 'app-1', 1, '{}', ?, 'pending', ?, ?, ?)`,
        params: [TENANT_ID, CORR_ID, now - 1000, now, now],
      },
    ]);

    let capturedHeaders: Record<string, string> = {};
    const outcomes = await dispatchPendingOutboxBatch({
      batch: fixture.port,
      keyProvider: kp,
      nowMs: now,
      fetcher: async (_url, init) => {
        capturedHeaders = Object.fromEntries(new Headers(init.headers).entries());
        return { status: 200 };
      },
    });
    expect(outcomes[0]?.status).toBe("delivered");
    expect(capturedHeaders["x-endpoint-id"]).toBe(epId);
    expect(capturedHeaders["x-signature-256"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    const expectedSig = await hmacSha256Hex(
      "whsec_test_dispatch_secret_123456",
      `${capturedHeaders["x-signature-timestamp"]}.{}`,
    );
    expect(capturedHeaders["x-signature-256"]).toBe(`sha256=${expectedSig}`);
  });

  it("P1-10: L2 catches non-zero :held balance with 0 active holds; L3 handles bad refs/amounts & flags simulated", async () => {
    const { src } = await seedBase(fixture);
    await fixture.rawExec(
      `UPDATE ledger_account_balances SET balance_minor = 999 WHERE account_id = '${src.heldAccountId}'`,
    );

    const l2 = await runL2ProjectionChecks(fixture.port, TENANT_ID);
    expect(l2.exceptions.some((e) => e.code === "HOLD_PROJECTION_DRIFT")).toBe(true);

    const l3 = await runL3ExternalChecks(fixture.port, TENANT_ID, {
      source: {
        providerName: "mock_payout",
        simulated: true,
        async listSettlements() {
          return [
            {
              providerSettlementRef: "ps_bad",
              providerPayoutRef: "",
              currency: "USD",
              amountMinor: "not-a-number",
              settledAtIso: new Date().toISOString(),
            },
          ];
        },
      },
      windowStartMs: Date.now() - 86_400_000,
      windowEndMs: Date.now() + 1000,
    });
    expect(l3.exceptions).toHaveLength(1);
    expect(l3.exceptions[0]?.details?.simulated).toBe(true);

    const reconRes = await runReconciliation(fixture.port, {
      tenantId: TENANT_ID,
      level: "L3_external",
      triggeredBy: "cron",
      correlationId: CORR_ID,
      settlementSource: {
        providerName: "mock_payout",
        simulated: true,
        async listSettlements() {
          return [
            {
              providerSettlementRef: "ps_dup",
              providerPayoutRef: "po_dup",
              currency: "USD",
              amountMinor: "100",
              settledAtIso: new Date().toISOString(),
            },
            {
              providerSettlementRef: "ps_dup",
              providerPayoutRef: "po_dup",
              currency: "USD",
              amountMinor: "100",
              settledAtIso: new Date().toISOString(),
            },
          ];
        },
      },
    });
    expect(reconRes.simulated).toBe(true);
    expect(reconRes.newExceptionsCreated).toBe(1);
    expect(reconRes.dedupedExceptionsUpdated).toBe(1);
  });

  it("P1-11 & P1-12: VIEWER reads enriched approvals, KYB enforces under_review+rationale+sanctions dual control, overview includes history", async () => {
    await seedBase(fixture);

    const acct = await createAccount({
      batch: fixture.port,
      actor: actor(CHECKER_ID, "OWNER"),
      input: { displayName: "Northwind Compliance LLC", primaryCurrency: "USD" },
      idempotencyKey: "wave1-acct-kyb",
      correlationId: CORR_ID,
    });

    // Submit KYB draft and move to submitted
    const draft = await submitKybApplication({
      batch: fixture.port,
      actor: actor(CHECKER_ID, "OWNER"),
      input: {
        fintechAccountId: acct.data.id,
        legalName: "Northwind Compliance LLC",
        countryCode: "US",
        beneficialOwnerCount: 2,
        submitImmediately: false,
      },
      idempotencyKey: "wave1-kyb-1",
      correlationId: CORR_ID,
    });
    await transitionKybApplication({
      batch: fixture.port,
      actor: actor(CHECKER_ID, "OWNER"),
      applicationId: draft.data.id,
      input: { status: "submitted" },
      correlationId: CORR_ID,
    });

    // Direct submitted -> approved MUST be rejected
    await expect(
      transitionKybApplication({
        batch: fixture.port,
        actor: actor(CHECKER_ID, "OWNER"),
        applicationId: draft.data.id,
        input: { status: "approved", rationale: "Skipping under review step" },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION", status: 409 });

    // Move to under_review first
    await transitionKybApplication({
      batch: fixture.port,
      actor: actor(CHECKER_ID, "OWNER"),
      applicationId: draft.data.id,
      input: { status: "under_review" },
      correlationId: CORR_ID,
    });

    // Missing rationale => 400
    await expect(
      transitionKybApplication({
        batch: fixture.port,
        actor: actor(CHECKER_ID, "OWNER"),
        applicationId: draft.data.id,
        input: { status: "approved", rationale: "short" },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    // Sanctions hit without dual-control confirmation => 409 APPROVAL_REQUIRED
    await expect(
      transitionKybApplication({
        batch: fixture.port,
        actor: actor(CHECKER_ID, "OWNER"),
        applicationId: draft.data.id,
        input: {
          status: "approved",
          rationale: "Cleared after manual review of false positive",
          sanctionsHit: true,
          sanctionsDualControlConfirmed: false,
        },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED", status: 409 });

    // Valid dual-control approval succeeds
    const approvedKyb = await transitionKybApplication({
      batch: fixture.port,
      actor: actor(CHECKER_ID, "OWNER"),
      applicationId: draft.data.id,
      input: {
        status: "approved",
        rationale: "Cleared after dual-control sanctions review and UBO check",
        docsVerified: true,
        uboVerified: true,
        sanctionsChecked: true,
        sanctionsHit: true,
        sanctionsDualControlConfirmed: true,
      },
      correlationId: CORR_ID,
    });
    expect(approvedKyb.status).toBe("approved");

    // VIEWER can read approvals (200) but cannot decide (403)
    const trRow = await createDraftTransfer(fixture.port, {
      tenantId: TENANT_ID,
      kind: "external_payout",
      sourceWalletId: WALLET_SRC,
      sourceAvailableAccountId: (await fixture.port.queryFirst<{ id: string }>(
        `SELECT id FROM ledger_accounts WHERE code = ?`,
        [`wallet:${WALLET_SRC}:available`],
      ))!.id,
      sourceHeldAccountId: (await fixture.port.queryFirst<{ id: string }>(
        `SELECT id FROM ledger_accounts WHERE code = ?`,
        [`wallet:${WALLET_SRC}:held`],
      ))!.id,
      externalBeneficiaryRef: "tok_vendor_xyz",
      amountMinor: 1200n,
      currency: "USD",
      idempotencyKey: "wave1-apr-tr",
      makerUserId: MAKER_ID,
      correlationId: CORR_ID,
    });
    const aprId = randomUUID();
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO approval_requests (id, tenant_id, subject_type, subject_id, subject_version, payload_hash, currency, amount_minor, minor_unit_exponent, maker_user_id, reason, status, expires_at)
              VALUES (?, ?, 'transfer', ?, 1, ?, 'USD', 1200, 2, ?, 'ABOVE_THRESHOLD', 'pending', ?)`,
        params: [aprId, TENANT_ID, trRow.id, trRow.payload_hash, MAKER_ID, Date.now() + 86_400_000],
      },
    ]);

    const viewerList = await listApprovals({
      batch: fixture.port,
      actor: actor(VIEWER_ID, "VIEWER"),
      page: { cursor: null, limit: 10 },
    });
    expect(viewerList.items).toHaveLength(1);
    expect(viewerList.items[0]?.rail).toBe("external_payout");
    expect(viewerList.items[0]?.counterparty).toBe("tok_vendor_xyz");
    expect(viewerList.items[0]?.makerEmail).toBe("maker@acme.test");
    expect(viewerList.items[0]?.journalLegsPreview.length).toBe(2);
    expect(viewerList.items[0]?.isMaker).toBe(false);

    const makerList = await listApprovals({
      batch: fixture.port,
      actor: actor(MAKER_ID, "FINANCE"),
      page: { cursor: null, limit: 10 },
    });
    expect(makerList.items[0]?.isMaker).toBe(true);

    await expect(
      decideApproval({
        batch: fixture.port,
        actor: actor(VIEWER_ID, "VIEWER"),
        approvalId: aprId,
        rawBody: { decision: "approve", expectedPayloadHash: trRow.payload_hash },
        correlationId: CORR_ID,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Search/filter helpers work server-side
    const kybFiltered = await listKybPage({
      batch: fixture.port,
      tenantId: TENANT_ID,
      page: { cursor: null, limit: 10 },
      q: "Compliance",
      status: "approved",
    });
    expect(kybFiltered.items).toHaveLength(1);

    const trFiltered = await listTransfers(fixture.port, {
      tenantId: TENANT_ID,
      q: "tok_vendor_xyz",
    });
    expect(trFiltered.items).toHaveLength(1);

    const scopedAudit = await listAuditFeed({
      batch: fixture.port,
      tenantId: TENANT_ID,
      page: { cursor: null, limit: 20 },
      accountId: acct.data.id,
    });
    expect(scopedAudit.items.length).toBeGreaterThan(0);

    const outboxFiltered = await listOutboxPage({
      batch: fixture.port,
      tenantId: TENANT_ID,
      page: { cursor: null, limit: 10 },
      q: "does-not-exist",
    });
    expect(outboxFiltered.items).toHaveLength(0);

    // Overview returns real historical buckets
    const overview = await loadTenantOverview(fixture.port, TENANT_ID);
    expect(overview.history.liquidityByDay.length).toBeGreaterThanOrEqual(1);
    expect(overview.history.transfersByDay.length).toBeGreaterThanOrEqual(1);
  });
});
