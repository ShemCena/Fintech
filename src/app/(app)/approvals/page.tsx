"use client";

import { CheckCircle2, Loader2, ShieldAlert, XCircle } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/status-badge";
import { useToast } from "@/components/toast-region";

interface PendingApprovalItem {
  id: string;
  subjectType: string;
  subjectId: string;
  amount: string;
  currency: string;
  maker: string;
  reason: string;
  payloadHashPrefix: string;
  status: string;
}

const INITIAL_QUEUE: PendingApprovalItem[] = [
  {
    id: "80000000-0000-4000-8000-000000000001",
    subjectType: "transfer",
    subjectId: "70000000-0000-4000-8000-000000000002",
    amount: "15,000.00",
    currency: "USD",
    maker: "finance@acme.test",
    reason: "ABOVE_APPROVAL_THRESHOLD",
    payloadHashPrefix: "sha256:bound",
    status: "pending",
  },
];

export default function ApprovalsPage() {
  const { pushToast } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDecision = async (
    item: PendingApprovalItem,
    decision: "approve" | "reject",
  ) => {
    setError(null);
    setBusyId(item.id);
    try {
      const res = await fetch(
        `/api/workspaces/10000000-0000-4000-8000-000000000001/approvals/${item.id}/decision`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            expectedPayloadHash: "0".repeat(64),
          }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setError(
          body.error?.message ??
            `Decision blocked (HTTP ${res.status}). Maker ≠ Checker and valid payloadHash required.`,
        );
        return;
      }
      pushToast({
        title: `Request ${decision}d`,
        variant: "success",
      });
    } catch {
      setError("Network error while submitting decision.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            Maker-Checker Approvals
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Dual-control queue enforcing{" "}
            <span className="font-mono">checker_user_id ≠ maker_user_id</span>{" "}
            and SHA-256 <span className="font-mono">payloadHash</span> binding.
          </p>
        </div>
        <StatusBadge label="SoD DB CHECK Active" tone="warning" />
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-danger-text/20 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-text"
        >
          {error}
        </p>
      ) : null}

      <div className="space-y-3">
        {INITIAL_QUEUE.map((item) => {
          const busy = busyId === item.id;
          return (
            <section
              key={item.id}
              className="rounded-xl border border-border-subtle bg-surface p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-warning-text" />
                    <span className="text-sm font-semibold text-text-primary tabular-nums">
                      {item.amount} {item.currency}
                    </span>
                    <StatusBadge label={item.status} />
                  </div>
                  <p className="text-xs text-text-secondary">
                    {item.subjectType} ·{" "}
                    <span className="font-mono text-[11px]">
                      {item.subjectId}
                    </span>
                  </p>
                  <p className="text-[11px] text-text-muted">
                    Maker: {item.maker} · Rule:{" "}
                    <span className="font-mono">{item.reason}</span> ·{" "}
                    <span className="font-mono">{item.payloadHashPrefix}</span>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDecision(item, "reject")}
                    className="ft-press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-border-subtle bg-canvas px-3 text-xs font-medium text-danger-text hover:bg-danger-bg disabled:opacity-60 sm:min-h-9"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDecision(item, "approve")}
                    className="ft-press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg bg-accent-primary px-3 text-xs font-medium text-accent-foreground hover:bg-accent-primary-hover disabled:opacity-60 sm:min-h-9"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    Approve
                  </button>
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
