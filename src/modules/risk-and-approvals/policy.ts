// SPEC-SEC-03 §2 & §4 — Canonical payload hash, FlatLimitApprovalPolicy (F2),
// and ApprovalPolicy DI seam (F4 dynamic risk scoring plug-in).

import { sha256Hex } from "@/lib/crypto";
import { getCurrencyMeta } from "@/lib/money";

export type ApprovalSubjectType = "transfer" | "ledger_reversal";

export interface ApprovalSubjectPayload {
  subjectType: ApprovalSubjectType;
  subjectId: string;
  subjectVersion: number;
  tenantId: string;
  sourceAccountId: string;
  destinationAccountId: string;
  currency: string;
  amountMinor: string; // base-10 canonical string from Money.amountMinor.toString()
  minorUnitExponent: number; // 0 | 2 | 3
  purposeCode?: string | null;
}

/**
 * Deterministic SHA-256 hash binding approval to exact monetary & routing fields.
 * Any edit to amount, currency, source, destination, purpose, or version diverges
 * the hash and invalidates the pending approval (SPEC-SEC-03 §2).
 */
export async function computeApprovalPayloadHash(
  payload: ApprovalSubjectPayload,
): Promise<string> {
  const canonical = JSON.stringify({
    amountMinor: payload.amountMinor,
    currency: payload.currency.toUpperCase(),
    destinationAccountId: payload.destinationAccountId,
    minorUnitExponent: payload.minorUnitExponent,
    purposeCode: payload.purposeCode ?? null,
    sourceAccountId: payload.sourceAccountId,
    subjectId: payload.subjectId,
    subjectType: payload.subjectType,
    subjectVersion: payload.subjectVersion,
    tenantId: payload.tenantId,
  });
  return sha256Hex(canonical);
}

export interface PolicyEvaluationContext {
  tenantId: string;
  actorUserId: string;
  subjectType: ApprovalSubjectType;
  currency: string;
  amountMinor: bigint;
  minorUnitExponent?: number;
  dailySettledMinor: bigint;
  destinationAccountAgeSeconds?: number; // F4 risk factor seam
  recentVelocityCount?: number; // F4 risk factor seam
}

export type PolicyDecision =
  | { outcome: "allow_auto"; policyVersion: string }
  | {
      outcome: "require_approval";
      policyVersion: string;
      reason:
        | "MANUAL_REVERSAL_REQUIRES_DUAL_CONTROL"
        | "ABOVE_APPROVAL_THRESHOLD"
        | "RISK_POLICY_FLAG";
      ttlSeconds: number;
    }
  | {
      outcome: "deny_limit_exceeded";
      policyVersion: string;
      code: "PER_TX_LIMIT_EXCEEDED" | "DAILY_LIMIT_EXCEEDED";
    };

export interface TransferLimitRecord {
  tenantId: string;
  currency: string;
  perTxLimitMinor: bigint;
  dailyLimitMinor: bigint;
  approvalThresholdMinor: bigint;
}

export interface TransferLimitLoader {
  getLimitsForCurrency(
    tenantId: string,
    currency: string,
  ): Promise<TransferLimitRecord | null>;
}

export interface ApprovalPolicy {
  readonly policyVersion: string;
  evaluate(ctx: PolicyEvaluationContext): Promise<PolicyDecision>;
}

const DEFAULT_APPROVAL_TTL_SECONDS = 86_400; // 24h

/**
 * F2 Default Implementation (`flat-v1`):
 * - Manual `ledger_reversal` ALWAYS requires dual-control approval regardless of amount.
 * - Missing `tenant_transfer_limits` row fails CLOSED (`PER_TX_LIMIT_EXCEEDED`).
 * - `amount > per_tx_limit_minor` => deny.
 * - `daily_settled + amount > daily_limit_minor` => deny.
 * - `amount >= approval_threshold_minor` => require_approval.
 * - Otherwise => allow_auto.
 */
export class FlatLimitApprovalPolicy implements ApprovalPolicy {
  readonly policyVersion = "flat-v1";

  constructor(private readonly limitsLoader: TransferLimitLoader) {}

  async evaluate(ctx: PolicyEvaluationContext): Promise<PolicyDecision> {
    const currency = ctx.currency.toUpperCase();
    // Validate currency exponent consistency early (throws on unknown ISO 4217).
    const expectedExp = getCurrencyMeta(currency).minorUnitExponent;
    if (
      ctx.minorUnitExponent !== undefined &&
      ctx.minorUnitExponent !== expectedExp
    ) {
      return {
        outcome: "deny_limit_exceeded",
        policyVersion: this.policyVersion,
        code: "PER_TX_LIMIT_EXCEEDED",
      };
    }

    if (ctx.amountMinor <= 0n) {
      return {
        outcome: "deny_limit_exceeded",
        policyVersion: this.policyVersion,
        code: "PER_TX_LIMIT_EXCEEDED",
      };
    }

    if (ctx.subjectType === "ledger_reversal") {
      return {
        outcome: "require_approval",
        policyVersion: this.policyVersion,
        reason: "MANUAL_REVERSAL_REQUIRES_DUAL_CONTROL",
        ttlSeconds: DEFAULT_APPROVAL_TTL_SECONDS,
      };
    }

    const limits = await this.limitsLoader.getLimitsForCurrency(
      ctx.tenantId,
      currency,
    );
    if (!limits) {
      return {
        outcome: "deny_limit_exceeded",
        policyVersion: this.policyVersion,
        code: "PER_TX_LIMIT_EXCEEDED",
      };
    }

    if (ctx.amountMinor > limits.perTxLimitMinor) {
      return {
        outcome: "deny_limit_exceeded",
        policyVersion: this.policyVersion,
        code: "PER_TX_LIMIT_EXCEEDED",
      };
    }

    if (ctx.dailySettledMinor + ctx.amountMinor > limits.dailyLimitMinor) {
      return {
        outcome: "deny_limit_exceeded",
        policyVersion: this.policyVersion,
        code: "DAILY_LIMIT_EXCEEDED",
      };
    }

    if (ctx.amountMinor >= limits.approvalThresholdMinor) {
      return {
        outcome: "require_approval",
        policyVersion: this.policyVersion,
        reason: "ABOVE_APPROVAL_THRESHOLD",
        ttlSeconds: DEFAULT_APPROVAL_TTL_SECONDS,
      };
    }

    return {
      outcome: "allow_auto",
      policyVersion: this.policyVersion,
    };
  }
}
