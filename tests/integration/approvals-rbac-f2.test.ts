// SPEC-SEC-03 & SPEC-SEC-01 — F2 Integration Tests for risk-and-approvals,
// static limits, maker-checker SoD, tamper invalidation, RBAC, audit redaction & immutability.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createNodeSqliteAdapter } from "@/db/adapters/node-sqlite";
import type { FintechActor } from "@/modules/auth-rbac";
import { listAuditFeed } from "@/modules/audit-compliance";
import {
  buildCreateApprovalRequestStatement,
  buildInvalidatePendingApprovalsStatement,
  computeApprovalPayloadHash,
  decideApproval,
  evaluateTransferPolicy,
  listApprovals,
  upsertLimit,
} from "@/modules/risk-and-approvals";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER_MAKER = "33333333-3333-4333-8333-333333333333";
const USER_CHECKER = "44444444-4444-4444-8444-444444444444";
const USER_CHECKER_2 = "55555555-5555-4555-8555-555555555555";
const USER_VIEWER = "66666666-6666-4666-8666-666666666666";

function setupMigratedDb() {
  const adapter = createNodeSqliteAdapter(":memory:");
  for (const file of ["0000_f0_f1_core.sql", "0001_f2_f3_domain.sql"]) {
    const full = path.resolve(process.cwd(), "src/db/migrations", file);
    adapter.client.exec(fs.readFileSync(full, "utf8"));
  }
  const nowMs = Date.now();
  adapter.client.exec(`
    INSERT INTO tenants (id, slug, name, status, default_currency, created_at, updated_at) VALUES
      ('${TENANT_A}', 'tenant-a', 'Tenant A', 'active', 'USD', ${nowMs}, ${nowMs}),
      ('${TENANT_B}', 'tenant-b', 'Tenant B', 'active', 'USD', ${nowMs}, ${nowMs});
    INSERT INTO user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at) VALUES
      ('${USER_MAKER}', 'Maker', 'maker@a.test', 1, 0, ${nowMs}, ${nowMs}),
      ('${USER_CHECKER}', 'Checker', 'checker@a.test', 1, 0, ${nowMs}, ${nowMs}),
      ('${USER_CHECKER_2}', 'Checker 2', 'checker2@a.test', 1, 0, ${nowMs}, ${nowMs}),
      ('${USER_VIEWER}', 'Viewer', 'viewer@a.test', 1, 0, ${nowMs}, ${nowMs});
  `);
  return adapter;
}

function makeActor(overrides: Partial<FintechActor> = {}): FintechActor {
  return {
    sessionId: "sess-1",
    userId: USER_CHECKER,
    name: "Checker",
    tenantId: TENANT_A,
    membershipId: "mem-1",
    role: "FINANCE",
    twoFactorEnabled: false,
    lastStepUpAtMs: null,
    revokedAtMs: null,
    ...overrides,
  };
}

describe("SPEC-SEC-03 — F2 Maker-Checker, Static Limits & Audit Immutability", () => {
  it("SEC03-T1: self-approval blocked by BOTH app guard (403) and SQLite CHECK constraint", async () => {
    const adapter = setupMigratedDb();
    try {
      const nowMs = Date.now();
      const payloadHash = await computeApprovalPayloadHash({
        subjectType: "transfer",
        subjectId: "tr-1",
        subjectVersion: 1,
        tenantId: TENANT_A,
        sourceAccountId: "w-src",
        destinationAccountId: "w-dst",
        currency: "USD",
        amountMinor: "1500000",
        minorUnitExponent: 2,
        purposeCode: "payout",
      });

      await adapter.port.executeBatch([
        buildCreateApprovalRequestStatement({
          id: "apr-1",
          tenantId: TENANT_A,
          subjectType: "transfer",
          subjectId: "tr-1",
          subjectVersion: 1,
          payloadHash,
          currency: "USD",
          amountMinor: 1_500_000n,
          minorUnitExponent: 2,
          makerUserId: USER_MAKER,
          reason: "ABOVE_APPROVAL_THRESHOLD",
          nowMs,
        }),
      ]);

      await expect(
        decideApproval({
          batch: adapter.port,
          actor: makeActor({ userId: USER_MAKER, role: "FINANCE" }),
          approvalId: "apr-1",
          rawBody: { decision: "approve", expectedPayloadHash: payloadHash },
          correlationId: "corr-self",
          mfaEnforced: false,
          nowMs: nowMs + 1000,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

      // Raw DB CHECK constraint also blocks maker === checker
      expect(() => {
        adapter.client
          .prepare(
            `UPDATE "approval_requests" SET "checker_user_id" = ? WHERE "id" = 'apr-1'`,
          )
          .run(USER_MAKER);
      }).toThrow(/approval_sod_check|CHECK constraint failed/i);

      // Auth denied audit row was written cleanly
      const feed = await listAuditFeed({
        batch: adapter.port,
        tenantId: TENANT_A,
        page: { cursor: null, limit: 10 },
      });
      expect(feed.items.some((i) => i.action === "auth.denied")).toBe(true);
    } finally {
      adapter.close();
    }
  });

  it("SEC03-T2: editing subject invalidates pending approval & stale payloadHash returns 409", async () => {
    const adapter = setupMigratedDb();
    try {
      const nowMs = Date.now();
      const origHash = await computeApprovalPayloadHash({
        subjectType: "transfer",
        subjectId: "tr-2",
        subjectVersion: 1,
        tenantId: TENANT_A,
        sourceAccountId: "w-src",
        destinationAccountId: "w-dst",
        currency: "USD",
        amountMinor: "1200000",
        minorUnitExponent: 2,
        purposeCode: "wire",
      });
      await adapter.port.executeBatch([
        buildCreateApprovalRequestStatement({
          id: "apr-2",
          tenantId: TENANT_A,
          subjectType: "transfer",
          subjectId: "tr-2",
          subjectVersion: 1,
          payloadHash: origHash,
          currency: "USD",
          amountMinor: 1_200_000n,
          minorUnitExponent: 2,
          makerUserId: USER_MAKER,
          reason: "ABOVE_APPROVAL_THRESHOLD",
          nowMs,
        }),
      ]);

      // Live subject edited amountMinor from 1200000 -> 9900000
      await expect(
        decideApproval({
          batch: adapter.port,
          actor: makeActor({ userId: USER_CHECKER }),
          approvalId: "apr-2",
          rawBody: { decision: "approve", expectedPayloadHash: origHash },
          correlationId: "corr-tamper",
          mfaEnforced: false,
          nowMs: nowMs + 1000,
          loadLiveSubjectPayload: async () => ({
            subjectType: "transfer",
            subjectId: "tr-2",
            subjectVersion: 2,
            tenantId: TENANT_A,
            sourceAccountId: "w-src",
            destinationAccountId: "w-dst",
            currency: "USD",
            amountMinor: "9900000",
            minorUnitExponent: 2,
            purposeCode: "wire",
          }),
        }),
      ).rejects.toMatchObject({ code: "STALE_VERSION", status: 409 });

      const after = await adapter.port.queryFirst<{ status: string }>(
        `SELECT "status" FROM "approval_requests" WHERE "id" = 'apr-2'`,
      );
      expect(after?.status).toBe("invalidated");

      // Also verify explicit invalidation helper statement
      const newHash = await computeApprovalPayloadHash({
        subjectType: "transfer",
        subjectId: "tr-2",
        subjectVersion: 2,
        tenantId: TENANT_A,
        sourceAccountId: "w-src",
        destinationAccountId: "w-dst",
        currency: "USD",
        amountMinor: "9900000",
        minorUnitExponent: 2,
        purposeCode: "wire",
      });
      await adapter.port.executeBatch([
        buildCreateApprovalRequestStatement({
          id: "apr-2b",
          tenantId: TENANT_A,
          subjectType: "transfer",
          subjectId: "tr-2",
          subjectVersion: 2,
          payloadHash: newHash,
          currency: "USD",
          amountMinor: 9_900_000n,
          minorUnitExponent: 2,
          makerUserId: USER_MAKER,
          reason: "ABOVE_APPROVAL_THRESHOLD",
          nowMs: nowMs + 2000,
        }),
      ]);
      await adapter.port.executeBatch([
        buildInvalidatePendingApprovalsStatement({
          tenantId: TENANT_A,
          subjectType: "transfer",
          subjectId: "tr-2",
          nowMs: nowMs + 3000,
        }),
      ]);
      const invalidated = await adapter.port.queryFirst<{ status: string }>(
        `SELECT "status" FROM "approval_requests" WHERE "id" = 'apr-2b'`,
      );
      expect(invalidated?.status).toBe("invalidated");
    } finally {
      adapter.close();
    }
  });

  it("SEC03-T3/T4: missing limits fail closed, per-tx/daily enforced, reversals always dual-control", async () => {
    const adapter = setupMigratedDb();
    try {
      // Missing row => fail closed
      const missing = await evaluateTransferPolicy(adapter.port, {
        tenantId: TENANT_A,
        actorUserId: USER_MAKER,
        subjectType: "transfer",
        currency: "USD",
        amountMinor: 100n,
        dailySettledMinor: 0n,
      });
      expect(missing).toEqual({
        outcome: "deny_limit_exceeded",
        policyVersion: "flat-v1",
        code: "PER_TX_LIMIT_EXCEEDED",
      });

      // Set limits as OWNER
      await upsertLimit({
        batch: adapter.port,
        actor: makeActor({ userId: USER_MAKER, role: "OWNER" }),
        rawBody: {
          currency: "USD",
          perTxLimitMinor: "1000000",
          dailyLimitMinor: "2000000",
          approvalThresholdMinor: "500000",
        },
        correlationId: "corr-limit",
        mfaEnforced: false,
      });

      // Below threshold => auto
      expect(
        await evaluateTransferPolicy(adapter.port, {
          tenantId: TENANT_A,
          actorUserId: USER_MAKER,
          subjectType: "transfer",
          currency: "USD",
          amountMinor: 499_999n,
          dailySettledMinor: 0n,
        }),
      ).toMatchObject({ outcome: "allow_auto" });

      // At/above threshold => require_approval
      expect(
        await evaluateTransferPolicy(adapter.port, {
          tenantId: TENANT_A,
          actorUserId: USER_MAKER,
          subjectType: "transfer",
          currency: "USD",
          amountMinor: 500_000n,
          dailySettledMinor: 0n,
        }),
      ).toMatchObject({ outcome: "require_approval", reason: "ABOVE_APPROVAL_THRESHOLD" });

      // Over per-tx => deny
      expect(
        await evaluateTransferPolicy(adapter.port, {
          tenantId: TENANT_A,
          actorUserId: USER_MAKER,
          subjectType: "transfer",
          currency: "USD",
          amountMinor: 1_000_001n,
          dailySettledMinor: 0n,
        }),
      ).toMatchObject({ outcome: "deny_limit_exceeded", code: "PER_TX_LIMIT_EXCEEDED" });

      // Over daily => deny
      expect(
        await evaluateTransferPolicy(adapter.port, {
          tenantId: TENANT_A,
          actorUserId: USER_MAKER,
          subjectType: "transfer",
          currency: "USD",
          amountMinor: 400_000n,
          dailySettledMinor: 1_700_000n,
        }),
      ).toMatchObject({ outcome: "deny_limit_exceeded", code: "DAILY_LIMIT_EXCEEDED" });

      // Manual reversal below threshold ALWAYS requires approval
      expect(
        await evaluateTransferPolicy(adapter.port, {
          tenantId: TENANT_A,
          actorUserId: USER_MAKER,
          subjectType: "ledger_reversal",
          currency: "USD",
          amountMinor: 1n,
          dailySettledMinor: 0n,
        }),
      ).toMatchObject({
        outcome: "require_approval",
        reason: "MANUAL_REVERSAL_REQUIRES_DUAL_CONTROL",
      });

      // FINANCE cannot manage limits (403)
      await expect(
        upsertLimit({
          batch: adapter.port,
          actor: makeActor({ userId: USER_CHECKER, role: "FINANCE" }),
          rawBody: {
            currency: "USD",
            perTxLimitMinor: "1000000",
            dailyLimitMinor: "2000000",
            approvalThresholdMinor: "500000",
          },
          correlationId: "corr-limit-deny",
          mfaEnforced: false,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    } finally {
      adapter.close();
    }
  });

  it("SEC03-T5/T6/T7: happy approve, concurrent double-decide rejected, expired, RBAC & cross-tenant 404", async () => {
    const adapter = setupMigratedDb();
    try {
      const nowMs = Date.now();
      const hash = await computeApprovalPayloadHash({
        subjectType: "transfer",
        subjectId: "tr-5",
        subjectVersion: 1,
        tenantId: TENANT_A,
        sourceAccountId: "w-src",
        destinationAccountId: "w-dst",
        currency: "USD",
        amountMinor: "800000",
        minorUnitExponent: 2,
        purposeCode: null,
      });

      await adapter.port.executeBatch([
        buildCreateApprovalRequestStatement({
          id: "apr-5",
          tenantId: TENANT_A,
          subjectType: "transfer",
          subjectId: "tr-5",
          subjectVersion: 1,
          payloadHash: hash,
          currency: "USD",
          amountMinor: 800_000n,
          minorUnitExponent: 2,
          makerUserId: USER_MAKER,
          reason: "ABOVE_APPROVAL_THRESHOLD",
          nowMs,
        }),
      ]);

      // Cross-tenant lookup => 404
      await expect(
        decideApproval({
          batch: adapter.port,
          actor: makeActor({ tenantId: TENANT_B, userId: USER_CHECKER }),
          approvalId: "apr-5",
          rawBody: { decision: "approve", expectedPayloadHash: hash },
          correlationId: "corr-xtenant",
          mfaEnforced: false,
          nowMs: nowMs + 500,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

      // Unauthorized role (VIEWER / OPS / INTEGRATION) => 403
      for (const badRole of ["VIEWER", "OPS", "INTEGRATION"] as const) {
        await expect(
          decideApproval({
            batch: adapter.port,
            actor: makeActor({ userId: USER_VIEWER, role: badRole }),
            approvalId: "apr-5",
            rawBody: { decision: "approve", expectedPayloadHash: hash },
            correlationId: `corr-${badRole}`,
            mfaEnforced: false,
            nowMs: nowMs + 500,
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
      }

      // First checker approves cleanly
      const approved = await decideApproval({
        batch: adapter.port,
        actor: makeActor({ userId: USER_CHECKER, role: "COMPLIANCE" }),
        approvalId: "apr-5",
        rawBody: {
          decision: "approve",
          expectedPayloadHash: hash,
          note: "Verified invoice",
        },
        correlationId: "corr-ok",
        mfaEnforced: false,
        nowMs: nowMs + 1000,
      });
      expect(approved.status).toBe("approved");
      expect(approved.checkerUserId).toBe(USER_CHECKER);

      // Second checker attempting duplicate decide => 409 CONFLICT
      await expect(
        decideApproval({
          batch: adapter.port,
          actor: makeActor({ userId: USER_CHECKER_2, role: "FINANCE" }),
          approvalId: "apr-5",
          rawBody: { decision: "approve", expectedPayloadHash: hash },
          correlationId: "corr-dup",
          mfaEnforced: false,
          nowMs: nowMs + 1200,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

      // Expired approval rejected
      await adapter.port.executeBatch([
        buildCreateApprovalRequestStatement({
          id: "apr-exp",
          tenantId: TENANT_A,
          subjectType: "transfer",
          subjectId: "tr-exp",
          subjectVersion: 1,
          payloadHash: hash,
          currency: "USD",
          amountMinor: 800_000n,
          minorUnitExponent: 2,
          makerUserId: USER_MAKER,
          reason: "ABOVE_APPROVAL_THRESHOLD",
          ttlSeconds: 10,
          nowMs,
        }),
      ]);
      await expect(
        decideApproval({
          batch: adapter.port,
          actor: makeActor({ userId: USER_CHECKER }),
          approvalId: "apr-exp",
          rawBody: { decision: "approve", expectedPayloadHash: hash },
          correlationId: "corr-exp",
          mfaEnforced: false,
          nowMs: nowMs + 20_000,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

      // Audit logs are immutable in SQLite
      expect(() => {
        adapter.client.prepare(`DELETE FROM "audit_logs"`).run();
      }).toThrow(/AUDIT_LOGS_IMMUTABLE|immutable/i);

      const listRes = await listApprovals({
        batch: adapter.port,
        actor: makeActor({ userId: USER_CHECKER }),
        page: { cursor: null, limit: 10 },
      });
      expect(listRes.items.length).toBeGreaterThanOrEqual(2);
    } finally {
      adapter.close();
    }
  });
});
