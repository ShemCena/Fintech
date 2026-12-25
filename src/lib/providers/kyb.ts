export type KybNormalizedStatus =
  | "submitted"
  | "under_review"
  | "approved"
  | "action_required"
  | "rejected";

export type KybTier = "none" | "basic" | "verified" | "enhanced";

export type KybReasonCode =
  | "none"
  | "doc_expired"
  | "doc_mismatch"
  | "ubo_incomplete"
  | "sanctions_hit_review"
  | "policy_ineligible"
  | "sandbox_override";

export interface SubmitKybInput {
  applicationId: string;
  tenantId: string;
  fintechAccountId: string;
  idempotencyKey: string;
  legalName: string;
  countryCode: string;
  vaultRefId?: string | null;
  beneficialOwnerCount?: number;
}

export interface KybProviderResult {
  providerName: string;
  providerRef: string;
  status: KybNormalizedStatus;
  tier: KybTier;
  reasonCode: KybReasonCode;
  checkedAtIso: string;
}

export class ProviderTimeoutError extends Error {
  public readonly retryable = true;

  constructor(message = "Provider request timed out.") {
    super(message);
    this.name = "ProviderTimeoutError";
  }
}

export interface KybProvider {
  readonly name: string;
  submitApplication(input: SubmitKybInput): Promise<KybProviderResult>;
  getStatus(providerRef: string): Promise<KybProviderResult>;
  advanceMockStatus?(
    providerRef: string,
    status: KybNormalizedStatus,
    tier?: KybTier,
    reasonCode?: KybReasonCode,
  ): Promise<KybProviderResult>;
}

function classifyLegalName(legalName: string): {
  status: KybNormalizedStatus;
  tier: KybTier;
  reasonCode: KybReasonCode;
} {
  const upper = legalName.toUpperCase();
  if (upper.includes("[REVIEW]")) {
    return { status: "under_review", tier: "none", reasonCode: "none" };
  }
  if (upper.includes("[DOC_EXPIRED]")) {
    return { status: "action_required", tier: "basic", reasonCode: "doc_expired" };
  }
  if (upper.includes("[UBO_MISSING]")) {
    return { status: "action_required", tier: "none", reasonCode: "ubo_incomplete" };
  }
  if (upper.includes("[SANCTIONS]")) {
    return { status: "rejected", tier: "none", reasonCode: "sanctions_hit_review" };
  }
  if (upper.includes("[REJECT]")) {
    return { status: "rejected", tier: "none", reasonCode: "policy_ineligible" };
  }
  return { status: "approved", tier: "verified", reasonCode: "none" };
}

/**
 * Deterministic sandbox KYB provider (FD-004).
 * Zero external network calls; real KYB adapter slots behind KybProvider in F4.
 */
export class MockKybProvider implements KybProvider {
  public readonly name = "mock_kyb";
  private readonly byIdempotencyKey = new Map<string, KybProviderResult>();
  private readonly byRef = new Map<string, KybProviderResult>();
  private readonly sandboxMode: boolean;

  constructor(options?: { sandboxMode?: boolean }) {
    this.sandboxMode = options?.sandboxMode ?? true;
    if (!this.sandboxMode) {
      throw new Error(
        "MockKybProvider cannot be instantiated when SANDBOX_MODE is false.",
      );
    }
  }

  async submitApplication(input: SubmitKybInput): Promise<KybProviderResult> {
    if (!this.sandboxMode) {
      throw new Error("MockKybProvider disabled outside SANDBOX_MODE.");
    }
    const existing = this.byIdempotencyKey.get(input.idempotencyKey);
    if (existing) {
      return existing;
    }

    if (input.legalName.toUpperCase().includes("[TIMEOUT]")) {
      throw new ProviderTimeoutError("Mock KYB provider simulated timeout.");
    }

    const classified = classifyLegalName(input.legalName);
    const result: KybProviderResult = {
      providerName: this.name,
      providerRef: `mkyb_${input.applicationId.replace(/-/g, "").slice(0, 16)}`,
      status: classified.status,
      tier: classified.tier,
      reasonCode: classified.reasonCode,
      checkedAtIso: new Date().toISOString(),
    };

    this.byIdempotencyKey.set(input.idempotencyKey, result);
    this.byRef.set(result.providerRef, result);
    return result;
  }

  async getStatus(providerRef: string): Promise<KybProviderResult> {
    const found = this.byRef.get(providerRef);
    if (!found) {
      throw new Error(`Unknown mock KYB provider reference: ${providerRef}`);
    }
    return found;
  }

  async advanceMockStatus(
    providerRef: string,
    status: KybNormalizedStatus,
    tier?: KybTier,
    reasonCode: KybReasonCode = "sandbox_override",
  ): Promise<KybProviderResult> {
    const found = this.byRef.get(providerRef);
    if (!found) {
      throw new Error(`Unknown mock KYB provider reference: ${providerRef}`);
    }
    const updated: KybProviderResult = {
      ...found,
      status,
      tier: tier ?? (status === "approved" ? "verified" : found.tier),
      reasonCode,
      checkedAtIso: new Date().toISOString(),
    };
    this.byRef.set(providerRef, updated);
    return updated;
  }
}

export function createMockKybProvider(sandboxMode = true): MockKybProvider {
  return new MockKybProvider({ sandboxMode });
}
