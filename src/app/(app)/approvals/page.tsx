"use client";

import {
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PaginationBar } from "@/components/data/pagination-bar";
import { Badge, badgeVariantForStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyId } from "@/components/ui/copy-id";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import {
  cn,
  fetchJson,
  formatMinorUnits,
  formatTimestampShort,
  useWorkspace,
} from "@/lib/fintech-api";

interface ApprovalDto {
  id: string;
  subjectType: "transfer" | "ledger_reversal";
  subjectId: string;
  subjectVersion: number;
  payloadHash: string;
  currency: string;
  amountMinor: string;
  minorUnitExponent: number;
  makerUserId: string;
  makerName?: string | null;
  makerEmail?: string | null;
  checkerUserId: string | null;
  checkerName?: string | null;
  checkerEmail?: string | null;
  counterparty?: string | null;
  rail?: string | null;
  isMaker?: boolean;
  journalLegsPreview?: Array<{
    direction: string;
    accountLabel: string;
    amountMinor: string;
    currency: string;
  }>;
  reason: string;
  decisionNote: string | null;
  policyVersion: string;
  status: string;
  expiresAtMs: number;
  decidedAtMs: number | null;
  createdAtMs: number;
}

interface LimitDto {
  id: string;
  currency: string;
  perTxLimitMinor: string;
  dailyLimitMinor: string;
  approvalThresholdMinor: string;
  minorUnitExponent: number;
  updatedAtMs: number;
}

const INPUT_CLASS =
  "block h-10 w-full rounded-lg border border-border-subtle bg-canvas px-3 text-xs text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:h-9";

export default function ApprovalsPage() {
  const { tenantId, user, role, refreshCounts, refreshKey, bumpRefresh } =
    useWorkspace();
  const { toast } = useToast();
  const canDecide = role !== "VIEWER";

  const [approvals, setApprovals] = useState<ApprovalDto[]>([]);
  const [limits, setLimits] = useState<LimitDto[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [pageIdx, setPageIdx] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Deliberate Confirm Modal
  const [pendingAction, setPendingAction] = useState<{
    item: ApprovalDto;
    decision: "approve" | "reject";
  } | null>(null);
  const [decisionNote, setDecisionNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [decisionErr, setDecisionErr] = useState<string | null>(null);

  // Inline Limit Editor
  const [editingLimit, setEditingLimit] = useState<LimitDto | null>(null);
  const [perTx, setPerTx] = useState("");
  const [daily, setDaily] = useState("");
  const [threshold, setThreshold] = useState("");
  const [savingLimit, setSavingLimit] = useState(false);
  const [limitErr, setLimitErr] = useState<string | null>(null);

  const canManageLimits = role === "OWNER" || role === "ADMIN";
  const currentCursor = cursorStack[pageIdx] ?? null;

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "25" });
      if (statusFilter) params.set("status", statusFilter);
      if (currentCursor) params.set("cursor", currentCursor);
      const [aprRes, limRes] = await Promise.all([
        fetchJson<{ data: { items: ApprovalDto[]; nextCursor: string | null } }>(
          `/api/workspaces/${tenantId}/approvals?${params.toString()}`,
        ),
        fetchJson<{ data: { items: LimitDto[] } }>(
          `/api/workspaces/${tenantId}/limits`,
        ).catch(() => ({ data: { items: [] as LimitDto[] } })),
      ]);
      setApprovals(aprRes.data.items);
      setNextCursor(aprRes.data.nextCursor);
      setLimits(limRes.data.items);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load approvals queue.",
      );
    } finally {
      setLoading(false);
    }
  }, [currentCursor, statusFilter, tenantId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData, refreshKey]);

  const handleConfirmDecision = async (e: FormEvent) => {
    e.preventDefault();
    if (!pendingAction) return;
    setDecisionErr(null);
    setSubmitting(true);
    try {
      await fetchJson(
        `/api/workspaces/${tenantId}/approvals/${pendingAction.item.id}/decision`,
        {
          method: "POST",
          body: JSON.stringify({
            decision: pendingAction.decision,
            expectedPayloadHash: pendingAction.item.payloadHash,
            note: decisionNote.trim() || undefined,
          }),
        },
      );
      toast({
        title: `Request ${pendingAction.decision}d`,
        description: `Bound payloadHash verified (${pendingAction.item.payloadHash.slice(0, 10)}…).`,
        variant: "success",
      });
      setPendingAction(null);
      setDecisionNote("");
      bumpRefresh();
      await refreshCounts();
    } catch (err) {
      setDecisionErr(
        err instanceof Error ? err.message : "Decision rejected by server.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveLimit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingLimit) return;
    setLimitErr(null);
    setSavingLimit(true);
    try {
      await fetchJson(`/api/workspaces/${tenantId}/limits`, {
        method: "PUT",
        body: JSON.stringify({
          currency: editingLimit.currency,
          perTxLimitMinor: perTx.trim(),
          dailyLimitMinor: daily.trim(),
          approvalThresholdMinor: threshold.trim(),
        }),
      });
      toast({
        title: `${editingLimit.currency} transfer limits updated`,
        variant: "success",
      });
      setEditingLimit(null);
      bumpRefresh();
    } catch (err) {
      setLimitErr(err instanceof Error ? err.message : "Limit update failed.");
    } finally {
      setSavingLimit(false);
    }
  };

  return (
    <div className="max-w-[1600px] space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-text-primary">
            Approvals & Transfer Limits
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Maker-checker dual control enforcing{" "}
            <span className="font-mono">checker_user_id ≠ maker_user_id</span>{" "}
            and SHA-256 <span className="font-mono">payloadHash</span> binding.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="warning">SoD DB CHECK Active</Badge>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Status Filter Tabs */}
      <div className="flex flex-wrap gap-1">
        {["pending", "approved", "rejected", "invalidated", "expired", ""].map(
          (st) => {
            const active = statusFilter === st;
            return (
              <button
                key={st || "all"}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setStatusFilter(st);
                  setPageIdx(0);
                  setCursorStack([null]);
                }}
                className={cn(
                  "aa-chip min-h-9 cursor-pointer rounded-md border px-2.5 text-[11px] font-medium capitalize md:min-h-7",
                  active
                    ? "border-accent-primary/30 bg-accent-subtle text-accent-text"
                    : "border-border-subtle bg-surface text-text-secondary hover:text-text-primary",
                )}
              >
                {st || "All"}
              </button>
            );
          },
        )}
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-danger-text/20 bg-danger-bg px-4 py-3 text-xs text-danger-text">
          {error}
        </div>
      ) : null}

      {/* Approvals Queue */}
      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        {loading && approvals.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-text-muted">
            Loading approvals…
          </p>
        ) : approvals.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-xs font-medium text-text-primary">
              No {statusFilter || ""} approval requests
            </p>
            <p className="mt-1 text-[11px] text-text-muted">
              Transfers above the threshold or manual reversals queue here.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border-subtle">
            {approvals.map((item) => {
              const isSelfMaker = item.isMaker ?? item.makerUserId === user.id;
              return (
              <div
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-3 p-4 hover:bg-surface-hover"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-warning-text" />
                    <span className="text-sm font-semibold text-text-primary tabular-nums">
                      {formatMinorUnits(
                        item.amountMinor,
                        item.currency,
                        item.minorUnitExponent,
                      )}
                    </span>
                    <Badge variant={badgeVariantForStatus(item.status)}>
                      {item.status}
                    </Badge>
                    <Badge variant="neutral" className="text-[10px]">
                      {item.policyVersion}
                    </Badge>
                    {isSelfMaker && item.status === "pending" ? (
                      <Badge variant="warning" className="text-[10px]">
                        Your request · Dual control required
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-secondary">
                    <span>{item.subjectType.replace(/_/g, " ")}</span>
                    {item.counterparty ? (
                      <>
                        <span>·</span>
                        <span className="font-medium text-text-primary">{item.counterparty}</span>
                      </>
                    ) : null}
                    {item.rail ? (
                      <>
                        <span>·</span>
                        <Badge variant="neutral" className="text-[10px]">{item.rail}</Badge>
                      </>
                    ) : null}
                    <span>·</span>
                    <CopyId value={item.subjectId} label="subject ID" truncate={14} />
                    <span>· Maker:</span>
                    {item.makerName ? (
                      <span className="font-medium text-text-primary">{item.makerName}</span>
                    ) : (
                      <CopyId value={item.makerUserId} label="maker user ID" truncate={10} className="text-[10px]" />
                    )}
                    {item.checkerUserId ? (
                      <>
                        <span>· Checker:</span>
                        {item.checkerName ? (
                          <span className="font-medium text-text-primary">{item.checkerName}</span>
                        ) : (
                          <CopyId value={item.checkerUserId} label="checker user ID" truncate={10} className="text-[10px]" />
                        )}
                      </>
                    ) : null}
                  </div>
                  {item.journalLegsPreview && item.journalLegsPreview.length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {item.journalLegsPreview.map((leg, i) => (
                        <span
                          key={`${item.id}-leg-${i}`}
                          className="inline-flex items-center gap-1 rounded border border-border-subtle bg-canvas px-1.5 py-0.5 text-[10px] text-text-secondary tabular-nums"
                        >
                          <span className={leg.direction === "debit" ? "font-semibold text-accent-text" : "font-semibold text-success-text"}>
                            {leg.direction.toUpperCase()}
                          </span>
                          <span>{leg.accountLabel}</span>
                          <span className="font-medium text-text-primary">
                            {formatMinorUnits(leg.amountMinor, leg.currency, item.minorUnitExponent)}
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-text-muted">
                    <span>Rule: <strong className="font-medium text-text-secondary">{item.reason}</strong></span>
                    <span>·</span>
                    <span>Hash:</span>
                    <CopyId value={item.payloadHash} label="payloadHash" truncate={12} className="text-[10px]" />
                    <span>· Expires {formatTimestampShort(item.expiresAtMs)}</span>
                  </div>
                  {item.decisionNote ? (
                    <p className="text-[11px] text-text-secondary">
                      Decision note: <span className="text-text-primary">{item.decisionNote}</span>
                    </p>
                  ) : null}
                </div>

                {item.status === "pending" && canDecide ? (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isSelfMaker}
                      title={isSelfMaker ? "Maker cannot reject their own request" : undefined}
                      onClick={() => {
                        setDecisionErr(null);
                        setDecisionNote("");
                        setPendingAction({ item, decision: "reject" });
                      }}
                      className="text-danger-text hover:bg-danger-bg"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isSelfMaker}
                      title={isSelfMaker ? "Segregation of Duties: maker cannot self-approve" : undefined}
                      onClick={() => {
                        setDecisionErr(null);
                        setDecisionNote("");
                        setPendingAction({ item, decision: "approve" });
                      }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve
                    </Button>
                  </div>
                ) : null}
              </div>
              );
            })}
          </div>
        )}
        <PaginationBar
          itemCount={approvals.length}
          pageIndex={pageIdx}
          hasNext={Boolean(nextCursor)}
          loading={loading}
          label="requests"
          onFirst={() => setPageIdx(0)}
          onPrev={() => setPageIdx((i) => Math.max(0, i - 1))}
          onNext={() => {
            if (!nextCursor) return;
            setCursorStack((prev) => [...prev.slice(0, pageIdx + 1), nextCursor]);
            setPageIdx((i) => i + 1);
          }}
        />
      </section>

      {/* Inline tenant_transfer_limits Editor */}
      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <div>
            <h2 className="text-xs font-semibold text-text-primary">
              Static Transfer Limits
            </h2>
            <p className="text-[11px] text-text-muted">
              Integer minor-unit caps per currency.
            </p>
          </div>
          <Badge variant="accent">flat-v1</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                <th className="px-4 py-2">Currency</th>
                <th className="px-4 py-2 text-right">Approval Threshold</th>
                <th className="px-4 py-2 text-right">Per-Tx Limit</th>
                <th className="px-4 py-2 text-right">Daily Limit</th>
                <th className="px-4 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {limits.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-text-muted">
                    No limits configured. Missing limits fail closed.
                  </td>
                </tr>
              ) : (
                limits.map((lim) => (
                  <tr key={lim.currency} className="hover:bg-surface-hover">
                    <td className="px-4 py-2.5 font-medium text-text-primary">
                      {lim.currency}
                    </td>
                    <td className="px-4 py-2.5 text-right text-text-primary tabular-nums">
                      {formatMinorUnits(
                        lim.approvalThresholdMinor,
                        lim.currency,
                        lim.minorUnitExponent,
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right text-text-primary tabular-nums">
                      {formatMinorUnits(
                        lim.perTxLimitMinor,
                        lim.currency,
                        lim.minorUnitExponent,
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right text-text-primary tabular-nums">
                      {formatMinorUnits(
                        lim.dailyLimitMinor,
                        lim.currency,
                        lim.minorUnitExponent,
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {canManageLimits ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setLimitErr(null);
                            setEditingLimit(lim);
                            setPerTx(lim.perTxLimitMinor);
                            setDaily(lim.dailyLimitMinor);
                            setThreshold(lim.approvalThresholdMinor);
                          }}
                        >
                          Edit
                        </Button>
                      ) : (
                        <span className="text-[11px] text-text-muted">
                          OWNER/ADMIN
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Deliberate Approve/Reject Confirmation Dialog */}
      <Dialog
        open={Boolean(pendingAction)}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogTitle>
            Confirm{" "}
            {pendingAction?.decision === "approve" ? "Approval" : "Rejection"}
          </DialogTitle>
          <DialogDescription className="mt-1">
            Dual-control decision verifying exact SHA-256{" "}
            <span className="font-mono text-text-primary">
              {pendingAction?.item.payloadHash.slice(0, 14)}…
            </span>
          </DialogDescription>
          {pendingAction ? (
            <form onSubmit={handleConfirmDecision} className="mt-4 space-y-3">
              <div className="rounded-lg border border-border-subtle bg-muted p-3 text-xs">
                <p className="font-semibold text-text-primary tabular-nums">
                  {formatMinorUnits(
                    pendingAction.item.amountMinor,
                    pendingAction.item.currency,
                    pendingAction.item.minorUnitExponent,
                  )}
                </p>
                <p className="mt-0.5 text-text-secondary">
                  {pendingAction.item.subjectType.replace(/_/g, " ")} ·{" "}
                  <span className="font-mono text-[10px]">
                    {pendingAction.item.subjectId}
                  </span>
                </p>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  Decision note (audit logged)
                </label>
                <textarea
                  rows={2}
                  value={decisionNote}
                  onChange={(e) => setDecisionNote(e.target.value)}
                  placeholder="Verified invoice / beneficiary match…"
                  className="block w-full rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-xs text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                />
              </div>
              {decisionErr ? (
                <p role="alert" className="text-xs text-danger-text">
                  {decisionErr}
                </p>
              ) : null}
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPendingAction(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={
                    pendingAction.decision === "reject" ? "danger" : "primary"
                  }
                  size="sm"
                  disabled={submitting}
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : null}
                  Confirm {pendingAction.decision}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Edit Static Limit Dialog */}
      <Dialog
        open={Boolean(editingLimit)}
        onOpenChange={(open) => {
          if (!open) setEditingLimit(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogTitle>Edit {editingLimit?.currency} Limits</DialogTitle>
          <DialogDescription className="mt-1">
            Raw integer minor units (e.g.{" "}
            <span className="font-mono">1000000</span> = $10,000.00 USD).
          </DialogDescription>
          <form onSubmit={handleSaveLimit} className="mt-4 space-y-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-text-secondary">
                Approval threshold (minor units)
              </label>
              <input
                required
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className={cn(INPUT_CLASS, "tabular-nums")}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  Per-Tx limit
                </label>
                <input
                  required
                  value={perTx}
                  onChange={(e) => setPerTx(e.target.value)}
                  className={cn(INPUT_CLASS, "tabular-nums")}
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  Daily limit
                </label>
                <input
                  required
                  value={daily}
                  onChange={(e) => setDaily(e.target.value)}
                  className={cn(INPUT_CLASS, "tabular-nums")}
                />
              </div>
            </div>
            {limitErr ? (
              <p role="alert" className="text-xs text-danger-text">
                {limitErr}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setEditingLimit(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={savingLimit}
              >
                {savingLimit ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                Save limits
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
