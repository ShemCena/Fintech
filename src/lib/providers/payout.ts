import type { CurrencyCode, MinorUnitExponent } from "@/lib/money";
import { ProviderTimeoutError } from "@/lib/providers/kyb";

export { ProviderTimeoutError };

export type PayoutProviderState =
  | "processing"
  | "settled"
  | "failed"
  | "cancellation_pending"
  | "cancelled";

export type PayoutFailureCode =
  | "insufficient_rail_liquidity"
  | "invalid_beneficiary"
  | "compliance_blocked"
  | "network_timeout";

export interface InitiatePayoutInput {
  transferId: string;
  tenantId: string;
  idempotencyKey: string;
  currency: CurrencyCode;
  amountMinor: bigint;
  minorUnitExponent: MinorUnitExponent;
  beneficiaryToken: string;
  referenceNote: string;
}

export interface PayoutStatusResult {
  providerName: string;
  providerPayoutRef: string;
  state: PayoutProviderState;
  providerSettlementRef: string | null;
  failureCode: PayoutFailureCode | null;
  updatedAtIso: string;
}

export interface CancelPayoutResult {
  accepted: boolean;
  state: PayoutProviderState;
  reason: string;
}

export interface SettlementRecordDTO {
  providerSettlementRef: string;
  providerPayoutRef: string;
  currency: CurrencyCode;
  amountMinor: string;
  settledAtIso: string;
}

export interface PayoutProvider {
  readonly name: string;
  initiatePayout(input: InitiatePayoutInput): Promise<PayoutStatusResult>;
  getPayoutStatus(providerPayoutRef: string): Promise<PayoutStatusResult>;
  cancelPayout(
    providerPayoutRef: string,
    idempotencyKey: string,
  ): Promise<CancelPayoutResult>;
  listSettlements(sinceIso: string, untilIso: string): Promise<SettlementRecordDTO[]>;
}

interface MockPayoutRecord {
  result: PayoutStatusResult;
  token: string;
  amountMinor: bigint;
  currency: CurrencyCode;
  polls: number;
}

/**
 * Deterministic sandbox Payout provider (FD-004).
 * Token prefixes trigger exact fault/state scenarios while preserving idempotency.
 */
export class MockPayoutProvider implements PayoutProvider {
  public readonly name = "mock_payout";
  private readonly byIdempotencyKey = new Map<string, MockPayoutRecord>();
  private readonly byRef = new Map<string, MockPayoutRecord>();
  private readonly timedOutOnce = new Set<string>();
  private readonly sandboxMode: boolean;

  constructor(options?: { sandboxMode?: boolean }) {
    this.sandboxMode = options?.sandboxMode ?? true;
    if (!this.sandboxMode) {
      throw new Error(
        "MockPayoutProvider cannot be instantiated when SANDBOX_MODE is false.",
      );
    }
  }

  async initiatePayout(input: InitiatePayoutInput): Promise<PayoutStatusResult> {
    if (!this.sandboxMode) {
      throw new Error("MockPayoutProvider disabled outside SANDBOX_MODE.");
    }
    const existing = this.byIdempotencyKey.get(input.idempotencyKey);
    if (existing) {
      return existing.result;
    }

    const token = input.beneficiaryToken;
    const ref = `mpay_${input.transferId.replace(/-/g, "").slice(0, 16)}`;
    const nowIso = new Date().toISOString();

    if (token.startsWith("tok_timeout_") && !this.timedOutOnce.has(input.idempotencyKey)) {
      this.timedOutOnce.add(input.idempotencyKey);
      const record: MockPayoutRecord = {
        result: {
          providerName: this.name,
          providerPayoutRef: ref,
          state: "processing",
          providerSettlementRef: null,
          failureCode: null,
          updatedAtIso: nowIso,
        },
        token,
        amountMinor: input.amountMinor,
        currency: input.currency,
        polls: 0,
      };
      this.byIdempotencyKey.set(input.idempotencyKey, record);
      this.byRef.set(ref, record);
      throw new ProviderTimeoutError("Mock payout simulated ambiguous timeout.");
    }

    let state: PayoutProviderState = "processing";
    let settlementRef: string | null = null;
    let failureCode: PayoutFailureCode | null = null;

    if (token.startsWith("tok_settle_sync_")) {
      state = "settled";
      settlementRef = `mset_${input.transferId.replace(/-/g, "").slice(0, 16)}`;
    } else if (token.startsWith("tok_fail_liq_")) {
      state = "failed";
      failureCode = "insufficient_rail_liquidity";
    } else if (token.startsWith("tok_fail_ben_")) {
      state = "failed";
      failureCode = "invalid_beneficiary";
    } else if (token.startsWith("tok_fail_comp_")) {
      state = "failed";
      failureCode = "compliance_blocked";
    }

    const record: MockPayoutRecord = {
      result: {
        providerName: this.name,
        providerPayoutRef: ref,
        state,
        providerSettlementRef: settlementRef,
        failureCode,
        updatedAtIso: nowIso,
      },
      token,
      amountMinor: input.amountMinor,
      currency: input.currency,
      polls: 0,
    };
    this.byIdempotencyKey.set(input.idempotencyKey, record);
    this.byRef.set(ref, record);
    return record.result;
  }

  async getPayoutStatus(providerPayoutRef: string): Promise<PayoutStatusResult> {
    const rec = this.byRef.get(providerPayoutRef);
    if (!rec) {
      throw new Error(`Unknown mock payout reference: ${providerPayoutRef}`);
    }
    rec.polls += 1;
    if (rec.result.state === "processing" && rec.token.startsWith("tok_settle_async_") && rec.polls >= 2) {
      rec.result = {
        ...rec.result,
        state: "settled",
        providerSettlementRef: `mset_${providerPayoutRef.slice(5)}`,
        updatedAtIso: new Date().toISOString(),
      };
    } else if (rec.result.state === "cancellation_pending") {
      rec.result = {
        ...rec.result,
        state: "cancelled",
        updatedAtIso: new Date().toISOString(),
      };
    }
    return rec.result;
  }

  async cancelPayout(
    providerPayoutRef: string,
    _idempotencyKey: string,
  ): Promise<CancelPayoutResult> {
    void _idempotencyKey;
    const rec = this.byRef.get(providerPayoutRef);
    if (!rec) {
      throw new Error(`Unknown mock payout reference: ${providerPayoutRef}`);
    }
    if (rec.result.state === "settled" || rec.result.state === "failed") {
      return {
        accepted: false,
        state: rec.result.state,
        reason: `Cannot cancel payout already in terminal state '${rec.result.state}'.`,
      };
    }
    if (rec.token.startsWith("tok_cancel_pend_")) {
      rec.result = {
        ...rec.result,
        state: "cancellation_pending",
        updatedAtIso: new Date().toISOString(),
      };
      return {
        accepted: true,
        state: "cancellation_pending",
        reason: "Cancellation requested; awaiting rail confirmation.",
      };
    }
    rec.result = {
      ...rec.result,
      state: "cancelled",
      updatedAtIso: new Date().toISOString(),
    };
    return {
      accepted: true,
      state: "cancelled",
      reason: "Payout cancelled prior to settlement.",
    };
  }

  async listSettlements(
    sinceIso: string,
    untilIso: string,
  ): Promise<SettlementRecordDTO[]> {
    const since = Date.parse(sinceIso);
    const until = Date.parse(untilIso);
    const rows: SettlementRecordDTO[] = [];
    for (const rec of this.byRef.values()) {
      if (rec.result.state !== "settled" || !rec.result.providerSettlementRef) {
        continue;
      }
      const ts = Date.parse(rec.result.updatedAtIso);
      if (Number.isFinite(since) && ts < since) continue;
      if (Number.isFinite(until) && ts > until) continue;
      rows.push({
        providerSettlementRef: rec.result.providerSettlementRef,
        providerPayoutRef: rec.result.providerPayoutRef,
        currency: rec.currency,
        amountMinor: rec.amountMinor.toString(),
        settledAtIso: rec.result.updatedAtIso,
      });
    }
    return rows;
  }
}

export function createMockPayoutProvider(sandboxMode = true): MockPayoutProvider {
  return new MockPayoutProvider({ sandboxMode });
}
