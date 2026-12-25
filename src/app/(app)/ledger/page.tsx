"use client";

import { RefreshCw, RotateCcw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PaginationBar } from "@/components/data/pagination-bar";
import { DetailDrawer } from "@/components/shell/detail-drawer";
import { Badge, badgeVariantForStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { ClientApiError, fetchJson, useWorkspace } from "@/lib/fintech-api";

interface LedgerJournalItem {
  id: string;
  tenant_id: string;
  journal_type: string;
  currency: string;
  minor_unit_exponent: number;
  reference_type: string;
  reference_id: string;
  idempotency_key: string;
  reverses_journal_id: string | null;
  description: string;
  actor_user_id: string | null;
  correlation_id: string;
  posted_at: number;
}

interface JournalsResponse {
  data: {
    items: LedgerJournalItem[];
    nextCursor: string | null;
  };
}

function formatTs(ms: number): string {
  return new Date(ms).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortId(id: string): string {
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

export default function LedgerPage() {
  const { tenantId, refreshKey, refreshCounts } = useWorkspace();
  const { toast } = useToast();

  const [items, setItems] = useState<LedgerJournalItem[]>([]);
  const [cursorState, setCursorState] = useState<{
    scope: string;
    stack: (string | null)[];
  }>({ scope: "", stack: [null] });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<LedgerJournalItem | null>(null);

  const [reverseTarget, setReverseTarget] = useState<LedgerJournalItem | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseIdemKey, setReverseIdemKey] = useState<string>("");
  const [reversing, setReversing] = useState(false);

  const scopeKey = `${tenantId}:${refreshKey}`;
  const cursorStack = cursorState.scope === scopeKey ? cursorState.stack : [null];
  const pageIndex = cursorStack.length - 1;
  const currentCursor = cursorStack[pageIndex] ?? null;
  const requestKey = `${scopeKey}:${currentCursor ?? "first"}`;
  const loading = loadedKey !== requestKey;

  const setCursorStack = useCallback(
    (updater: (prev: (string | null)[]) => (string | null)[]) => {
      setCursorState((prev) => {
        const base = prev.scope === scopeKey ? prev.stack : [null];
        return { scope: scopeKey, stack: updater(base) };
      });
    },
    [scopeKey],
  );

  const loadJournals = useCallback(
    async (cursor: string | null) => {
      setError(null);
      try {
        const qs = new URLSearchParams({ limit: "25" });
        if (cursor) qs.set("cursor", cursor);
        const res = await fetchJson<JournalsResponse>(
          `/api/workspaces/${tenantId}/ledger/journals?${qs.toString()}`,
        );
        setItems(res.data.items);
        setNextCursor(res.data.nextCursor);
      } catch (err) {
        setError(
          err instanceof ClientApiError
            ? err.message
            : "Failed to load ledger journals.",
        );
      } finally {
        setLoadedKey(`${tenantId}:${refreshKey}:${cursor ?? "first"}`);
      }
    },
    [refreshKey, tenantId],
  );

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ limit: "25" });
    if (currentCursor) qs.set("cursor", currentCursor);
    fetchJson<JournalsResponse>(
      `/api/workspaces/${tenantId}/ledger/journals?${qs.toString()}`,
    )
      .then((res) => {
        if (cancelled) return;
        setItems(res.data.items);
        setNextCursor(res.data.nextCursor);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof ClientApiError
            ? err.message
            : "Failed to load ledger journals.",
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedKey(requestKey);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentCursor, requestKey, tenantId]);

  const openReverseModal = (journal: LedgerJournalItem) => {
    setReverseTarget(journal);
    setReverseReason("");
    setReverseIdemKey(`rev_${crypto.randomUUID()}`);
  };

  const handleConfirmReverse = async () => {
    if (!reverseTarget) return;
    const trimmed = reverseReason.trim();
    if (trimmed.length < 3) {
      toast({
        title: "Reason required",
        description: "Provide at least 3 characters describing the compensating reversal.",
        variant: "error",
      });
      return;
    }

    setReversing(true);
    try {
      const res = await fetchJson<{ data: { journalId: string } }>(
        `/api/workspaces/${tenantId}/ledger/journals/${reverseTarget.id}/reverse`,
        {
          method: "POST",
          headers: { "Idempotency-Key": reverseIdemKey },
          body: JSON.stringify({ reason: trimmed }),
        },
      );
      toast({
        title: "Compensating reversal posted",
        description: `Journal ${shortId(res.data.journalId)} reverses ${shortId(reverseTarget.id)}.`,
        variant: "success",
      });
      setReverseTarget(null);
      setSelected(null);
      await Promise.all([loadJournals(currentCursor), refreshCounts()]);
    } catch (err) {
      // Preserve reverseIdemKey and input on ambiguous/error outcomes.
      toast({
        title: "Reversal failed",
        description:
          err instanceof ClientApiError
            ? err.message
            : "Request failed. Retrying will reuse the same Idempotency-Key.",
        variant: "error",
      });
    } finally {
      setReversing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            Immutable Double-Entry Ledger
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Append-only journals sealed inside Cloudflare D1 batch invariants. Corrections post compensating reversals only.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="success">
            <ShieldCheck className="mr-1 h-3 w-3" aria-hidden="true" />
            DEBIT = CREDIT
          </Badge>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadJournals(currentCursor)}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-border-strong bg-danger-bg px-4 py-3 text-xs text-danger-text">
          {error}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                <th className="px-4 py-2.5">Journal ID</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Description</th>
                <th className="px-4 py-2.5">Currency</th>
                <th className="px-4 py-2.5">Reference</th>
                <th className="px-4 py-2.5">Invariant</th>
                <th className="px-4 py-2.5 text-right">Posted</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-text-secondary">
                    Loading sealed ledger journals…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-text-secondary">
                    No journals recorded in this workspace yet.
                  </td>
                </tr>
              ) : (
                items.map((j) => (
                  <tr
                    key={j.id}
                    onClick={() => setSelected(j)}
                    className="cursor-pointer transition-colors hover:bg-muted/70"
                  >
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-primary tabular-nums">
                      {shortId(j.id)}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant={j.journal_type === "reversal" ? "warning" : "accent"}>
                        {j.journal_type}
                      </Badge>
                    </td>
                    <td className="max-w-[260px] truncate px-4 py-2.5 text-text-primary">
                      {j.description}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                      {j.currency}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                      {j.reference_type}:{shortId(j.reference_id)}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant={badgeVariantForStatus("sealed")}>sealed</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right text-text-secondary tabular-nums whitespace-nowrap">
                      {formatTs(j.posted_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          itemCount={items.length}
          pageIndex={pageIndex}
          hasNext={Boolean(nextCursor)}
          loading={loading}
          label="journals"
          onFirst={() => setCursorStack(() => [null])}
          onPrev={() => setCursorStack((s) => (s.length > 1 ? s.slice(0, -1) : s))}
          onNext={() => {
            if (nextCursor) setCursorStack((s) => [...s, nextCursor]);
          }}
        />
      </div>

      <DetailDrawer
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={selected ? `Journal ${shortId(selected.id)}` : "Journal"}
        description={selected?.id}
        headerBadge={
          selected ? (
            <Badge variant={selected.journal_type === "reversal" ? "warning" : "success"}>
              {selected.journal_type}
            </Badge>
          ) : null
        }
        footer={
          selected && selected.journal_type !== "reversal" ? (
            <div className="flex items-center justify-end gap-2">
              <Button variant="danger" size="sm" onClick={() => openReverseModal(selected)}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Post Compensating Reversal
              </Button>
            </div>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg border border-border-subtle bg-muted p-3">
              <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                Description
              </div>
              <p className="mt-1 text-text-primary">{selected.description}</p>
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-[11px] text-text-secondary">Currency</dt>
                <dd className="mt-0.5 font-mono text-text-primary">
                  {selected.currency} (exp {selected.minor_unit_exponent})
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-text-secondary">Posted At</dt>
                <dd className="mt-0.5 tabular-nums text-text-primary">
                  {formatTs(selected.posted_at)}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-text-secondary">Reference</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-text-primary">
                  {selected.reference_type}:{selected.reference_id}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-text-secondary">Idempotency Key</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-text-primary">
                  {selected.idempotency_key}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-[11px] text-text-secondary">Correlation ID</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-text-primary">
                  {selected.correlation_id}
                </dd>
              </div>
              {selected.reverses_journal_id ? (
                <div className="sm:col-span-2">
                  <dt className="text-[11px] text-text-secondary">Reverses Journal</dt>
                  <dd className="mt-0.5 break-all font-mono text-[11px] text-warning-text">
                    {selected.reverses_journal_id}
                  </dd>
                </div>
              ) : null}
            </dl>

            <div className="rounded-lg border border-border-subtle bg-success-bg px-3 py-2 text-[11px] text-success-text">
              Immutability guard active: SQLite triggers forbid UPDATE/DELETE on journal headers, entries, and seals.
            </div>
          </div>
        ) : null}
      </DetailDrawer>

      <Dialog
        open={Boolean(reverseTarget)}
        onOpenChange={(open) => {
          if (!open && !reversing) setReverseTarget(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Post Compensating Reversal</DialogTitle>
          <DialogDescription className="mt-1">
            Creates an immutable mirror journal flipping every debit and credit leg of{" "}
            <span className="font-mono text-text-primary">
              {reverseTarget ? shortId(reverseTarget.id) : ""}
            </span>
            . Non-optimistic submission preserves your Idempotency-Key on failure.
          </DialogDescription>

          <div className="mt-4 space-y-3">
            <div>
              <label
                htmlFor="rev-reason"
                className="block text-xs font-medium text-text-primary"
              >
                Reversal Reason
              </label>
              <textarea
                id="rev-reason"
                rows={3}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="Explain why this sealed journal must be reversed…"
                className="mt-1 w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-xs text-text-primary focus:border-focus-ring focus:outline-none focus:ring-2 focus:ring-focus-ring/20"
              />
            </div>

            <div className="rounded-md border border-border-subtle bg-muted px-3 py-2 font-mono text-[11px] text-text-secondary">
              Idempotency-Key: <span className="text-text-primary">{reverseIdemKey}</span>
            </div>
          </div>

          <div className="mt-5 flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={reversing}
              onClick={() => setReverseTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={reversing}
              onClick={() => void handleConfirmReverse()}
            >
              {reversing ? "Posting…" : "Confirm Reversal"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
