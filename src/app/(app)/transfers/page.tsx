"use client";

import { Loader2, Send } from "lucide-react";
import { useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/status-badge";
import { useToast } from "@/components/toast-region";

const SEEDED_TRANSFERS = [
  {
    id: "70000000-0000-4000-8000-000000000001",
    kind: "internal",
    status: "settled",
    amount: "5,000.00",
    currency: "USD",
    memo: "Vendor float top-up",
    maker: "finance@acme.test",
  },
  {
    id: "70000000-0000-4000-8000-000000000002",
    kind: "external_payout",
    status: "pending_approval",
    amount: "15,000.00",
    currency: "USD",
    memo: "Q4 supplier payout",
    maker: "finance@acme.test",
  },
];

// Strictly non-optimistic financial UI (SPEC-UX-01 §4):
// Never mutate displayed balances or flip pill to settled prior to server 2xx.
export default function TransfersPage() {
  const { pushToast } = useToast();
  const [amount, setAmount] = useState("2500.00");
  const [currency, setCurrency] = useState("USD");
  const [memo, setMemo] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    typeof crypto !== "undefined" ? crypto.randomUUID() : "idem-pending-key",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      // Deterministic pending guard bound to stable Idempotency-Key.
      const res = await fetch(
        "/api/workspaces/10000000-0000-4000-8000-000000000001/transfers",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            kind: "external_payout",
            currency,
            amountDecimal: amount.trim(),
            memo: memo.trim() || "Sandbox payout",
          }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setError(
          body.error?.message ??
            `Submission rejected (HTTP ${res.status}). Sign in as owner/finance to submit.`,
        );
        return;
      }
      pushToast({
        title: "Transfer submitted",
        description: `Committed with key ${idempotencyKey.slice(0, 8)}…`,
        variant: "success",
      });
      setMemo("");
      setIdempotencyKey(crypto.randomUUID());
    } catch {
      // Preserve exact Idempotency-Key on ambiguous network failure.
      setError(
        "Network timeout. Idempotency-Key preserved — safe to retry without double-spend.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-text-primary">
          Transfers & Payouts
        </h1>
        <p className="mt-0.5 text-xs text-text-secondary">
          Separated authorization/hold and settlement states. Non-optimistic
          submission bound to a stable{" "}
          <span className="font-mono">Idempotency-Key</span>.
        </p>
      </div>

      <section className="rounded-xl border border-border-subtle bg-surface p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-text-primary">
            Initiate Payout (Non-Optimistic)
          </h2>
          <span className="rounded border border-border-subtle bg-muted px-2 py-0.5 font-mono text-[10px] text-text-muted">
            Key: {idempotencyKey.slice(0, 12)}…
          </span>
        </div>

        <form
          onSubmit={handleSubmit}
          className="grid grid-cols-1 gap-3 sm:grid-cols-4"
        >
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            aria-label="Amount"
            className="min-h-10 rounded-lg border border-border-subtle bg-canvas px-3 text-xs text-text-primary tabular-nums focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:min-h-9"
          />
          <select
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            aria-label="Currency"
            className="min-h-10 rounded-lg border border-border-subtle bg-canvas px-3 text-xs font-mono text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:min-h-9"
          >
            <option value="USD">USD</option>
            <option value="EUR">EUR</option>
            <option value="GBP">GBP</option>
          </select>
          <input
            type="text"
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="Memo / invoice reference"
            aria-label="Memo"
            className="min-h-10 rounded-lg border border-border-subtle bg-canvas px-3 text-xs text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:min-h-9"
          />
          <button
            type="submit"
            disabled={submitting}
            className="ft-press inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-accent-primary px-4 text-xs font-medium text-accent-foreground hover:bg-accent-primary-hover disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-9"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Submitting…
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                Submit transfer
              </>
            )}
          </button>
        </form>
        {error ? (
          <p role="alert" className="mt-2.5 text-xs text-danger-text">
            {error}
          </p>
        ) : null}
      </section>

      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                <th className="px-4 py-2.5">Transfer</th>
                <th className="px-4 py-2.5">Kind</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Maker</th>
                <th className="px-4 py-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {SEEDED_TRANSFERS.map((tr) => (
                <tr key={tr.id} className="hover:bg-surface-hover">
                  <td className="px-4 py-3">
                    <p className="font-medium text-text-primary">{tr.memo}</p>
                    <p className="mt-0.5 font-mono text-[10px] text-text-muted">
                      {tr.id}
                    </p>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-text-secondary">
                    {tr.kind}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge label={tr.status} />
                  </td>
                  <td className="px-4 py-3 text-text-secondary">{tr.maker}</td>
                  <td className="px-4 py-3 text-right font-semibold text-text-primary tabular-nums">
                    {tr.amount}{" "}
                    <span className="font-mono text-[10px] font-normal text-text-muted">
                      {tr.currency}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
