import type { TransferKind, TransferStatus } from "@/db/schema/transfers";
import type { CurrencyCode, MinorUnitExponent } from "@/lib/money";

export type TransferAction =
  | "edit_draft"
  | "submit"
  | "route_approval"
  | "auto_authorize"
  | "approve"
  | "reject"
  | "cancel"
  | "dispatch"
  | "provider_settled"
  | "provider_failed"
  | "request_cancel"
  | "cancel_confirmed"
  | "cancel_rejected"
  | "already_settled";

export const TERMINAL_TRANSFER_STATUSES: ReadonlySet<TransferStatus> = new Set([
  "settled",
  "failed",
  "cancelled",
]);

export interface TransitionRule {
  readonly from: TransferStatus;
  readonly action: TransferAction;
  readonly to: TransferStatus;
  readonly kind?: TransferKind;
}

export const ALLOWED_TRANSITIONS: readonly TransitionRule[] = [
  { from: "draft", action: "edit_draft", to: "draft" },
  { from: "draft", action: "submit", to: "initiated" },
  { from: "draft", action: "cancel", to: "cancelled" },
  { from: "initiated", action: "route_approval", to: "pending_approval" },
  { from: "initiated", action: "auto_authorize", to: "authorized" },
  { from: "pending_approval", action: "approve", to: "authorized" },
  { from: "pending_approval", action: "reject", to: "cancelled" },
  { from: "pending_approval", action: "cancel", to: "cancelled" },
  { from: "pending_approval", action: "edit_draft", to: "draft" },
  { from: "authorized", action: "cancel", to: "cancelled" },
  { from: "authorized", action: "dispatch", to: "settled", kind: "internal" },
  { from: "authorized", action: "dispatch", to: "processing", kind: "external_payout" },
  { from: "processing", action: "provider_settled", to: "settled" },
  { from: "processing", action: "provider_failed", to: "failed" },
  { from: "processing", action: "request_cancel", to: "cancellation_pending" },
  { from: "cancellation_pending", action: "cancel_confirmed", to: "cancelled" },
  { from: "cancellation_pending", action: "cancel_rejected", to: "processing" },
  { from: "cancellation_pending", action: "already_settled", to: "settled" },
];

export function resolveNextTransferStatus(
  from: TransferStatus,
  action: TransferAction,
  kind: TransferKind,
): TransferStatus | null {
  for (const rule of ALLOWED_TRANSITIONS) {
    if (rule.from !== from || rule.action !== action) continue;
    if (rule.kind && rule.kind !== kind) continue;
    return rule.to;
  }
  return null;
}

export function isAllowedTransferTransition(
  from: TransferStatus,
  to: TransferStatus,
  kind?: TransferKind,
): boolean {
  return ALLOWED_TRANSITIONS.some(
    (rule) =>
      rule.from === from &&
      rule.to === to &&
      (!kind || !rule.kind || rule.kind === kind),
  );
}

export interface CanonicalTransferPayload {
  tenantId: string;
  kind: TransferKind;
  sourceWalletId: string;
  destinationWalletId: string | null;
  externalBeneficiaryRef: string | null;
  amountMinor: string; // canonical base-10 string
  currency: CurrencyCode;
  minorUnitExponent: MinorUnitExponent;
  memo: string | null;
}

/**
 * Computes deterministic SHA-256 hex digest binding a transfer's exact monetary
 * and destination attributes to approval records (`FD-004`, `SPEC-SEC-03`).
 */
export async function computeTransferPayloadHash(
  payload: CanonicalTransferPayload,
): Promise<string> {
  const canonical = JSON.stringify({
    amountMinor: payload.amountMinor,
    currency: payload.currency,
    destinationWalletId: payload.destinationWalletId ?? null,
    externalBeneficiaryRef: payload.externalBeneficiaryRef ?? null,
    kind: payload.kind,
    memo: payload.memo ?? null,
    minorUnitExponent: payload.minorUnitExponent,
    sourceWalletId: payload.sourceWalletId,
    tenantId: payload.tenantId,
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
