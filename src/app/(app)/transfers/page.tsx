"use client";

import { Loader2, Plus, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { PaginationBar } from "@/components/data/pagination-bar";
import { DetailDrawer } from "@/components/shell/detail-drawer";
import { Badge, badgeVariantForStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyId } from "@/components/ui/copy-id";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { TableRowsSkeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import {
  cn,
  fetchJson,
  formatMinorUnits,
  formatTimestampShort,
  useWorkspace,
} from "@/lib/fintech-api";

interface TransferDto {
  id: string;
  kind: "internal" | "external_payout";
  status: string;
  sourceWalletId: string;
  destinationWalletId: string | null;
  externalBeneficiaryRef: string | null;
  amountMinor: string;
  currency: string;
  minorUnitExponent: number;
  payloadHash: string;
  requiresApproval: boolean;
  makerUserId: string;
  approvalId: string | null;
  providerTransferRef: string | null;
  providerSettlementRef: string | null;
  failureCode: string | null;
  memo: string | null;
  version: number;
  createdAtMs: number;
  updatedAtMs: number;
}

interface TransferEventDto {
  id: string;
  fromStatus?: string | null;
  from_status?: string | null;
  toStatus?: string;
  to_status?: string;
  aggregateVersion?: number;
  aggregate_version?: number;
  actorType?: string;
  actor_type?: string;
  actorId?: string | null;
  actor_id?: string | null;
  reason?: string | null;
  occurredAtMs?: number;
  occurred_at?: number;
}

const CURRENCY_EXPONENTS: Record<string, number> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
  KWD: 3,
};

function getCurrencyExponent(currency: string): number {
  return CURRENCY_EXPONENTS[currency.toUpperCase()] ?? 2;
}

interface WalletOption {
  id: string;
  currency: string;
  availableMinor?: string;
  availableBalanceMinor?: string;
  minorUnitExponent: number;
}

const STATUS_FILTERS = [
  "",
  "draft",
  "pending_approval",
  "authorized",
  "processing",
  "settled",
  "failed",
  "cancelled",
] as const;

const INPUT_CLASS =
  "block h-10 w-full rounded-lg border border-border-subtle bg-canvas px-3 text-xs text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:h-9";

/** Pure BigInt decimal-to-minor converter — ZERO parseFloat / floating point. */
function decimalToMinorString(input: string, exponent: number): string | null {
  const cleaned = input.trim().replace(/,/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const [whole = "0", frac = ""] = cleaned.split(".");
  if (frac.length > exponent) return null;
  const scale = 10n ** BigInt(exponent);
  const padded = frac.padEnd(exponent, "0");
  const minor = BigInt(whole) * scale + BigInt(padded || "0");
  return minor > 0n ? minor.toString() : null;
}

export default function TransfersPage() {
  const { tenantId, role, refreshCounts, refreshKey, bumpRefresh } = useWorkspace();
  const { toast } = useToast();
  const canMutate = role !== "VIEWER";

  const [items, setItems] = useState<TransferDto[]>([]);
  const [wallets, setWallets] = useState<WalletOption[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [pageIdx, setPageIdx] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<TransferDto | null>(null);
  const [events, setEvents] = useState<TransferEventDto[]>([]);
  const [transitioning, setTransitioning] = useState(false);

  // Create Transfer Modal (strictly non-optimistic, stable Idempotency-Key)
  const [createOpen, setCreateOpen] = useState(false);
  const [kind, setKind] = useState<"internal" | "external_payout">(
    "external_payout",
  );
  const [sourceWalletId, setSourceWalletId] = useState("");
  const [destWalletId, setDestWalletId] = useState("");
  const [beneficiaryRef, setBeneficiaryRef] = useState(
    "tok_settle_async_sandbox",
  );
  const [amountInput, setAmountInput] = useState("2500.00");
  const [currency, setCurrency] = useState<"USD" | "EUR" | "GBP" | "JPY" | "KWD">("USD");
  const [memo, setMemo] = useState("");
  const [idemKey, setIdemKey] = useState(() =>
    typeof crypto !== "undefined" ? crypto.randomUUID() : "tr-init-key",
  );
  const [submitting, setSubmitting] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  const currentCursor = cursorStack[pageIdx] ?? null;

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const openNew = sp.get("new") === "1" && canMutate;
    const walletParam = sp.get("wallet");
    const highlightParam = sp.get("highlight");
    if (!openNew && !walletParam && !highlightParam) return;
    const timer = window.setTimeout(() => {
      if (openNew) setCreateOpen(true);
      if (walletParam) setSourceWalletId(walletParam);
      if (highlightParam) setSearch(highlightParam);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [canMutate]);

  const loadList = useCallback(async () => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "25" });
      if (statusFilter) params.set("status", statusFilter);
      if (debouncedSearch) params.set("q", debouncedSearch);
      if (currentCursor) params.set("cursor", currentCursor);
      const [trRes, wRes] = await Promise.all([
        fetchJson<{ data: { items: TransferDto[]; nextCursor: string | null } }>(
          `/api/workspaces/${tenantId}/transfers?${params.toString()}`,
          { signal: controller.signal },
        ),
        fetchJson<{ data: { items: WalletOption[] } }>(
          `/api/workspaces/${tenantId}/wallets`,
          { signal: controller.signal },
        ),
      ]);
      setItems(trRes.data.items);
      setNextCursor(trRes.data.nextCursor);
      setWallets(wRes.data.items);
      setSourceWalletId((prev) => {
        const matching = wRes.data.items.filter((w) => w.currency === currency);
        if (prev && matching.some((w) => w.id === prev)) return prev;
        return matching[0]?.id ?? "";
      });
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      setError(
        err instanceof Error ? err.message : "Could not load transfers.",
      );
    } finally {
      setLoading(false);
    }
    return () => controller.abort();
  }, [currency, currentCursor, debouncedSearch, statusFilter, tenantId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadList();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadList, refreshKey]);

  const openDetail = async (tr: TransferDto) => {
    setSelected(tr);
    setEvents([]);
    try {
      const res = await fetchJson<{
        data: { transfer?: TransferDto; events?: TransferEventDto[] };
      }>(`/api/workspaces/${tenantId}/transfers/${tr.id}`);
      if (res.data.events) {
        setEvents(res.data.events);
      }
    } catch {
      // Keep summary visible if detail timeline fails.
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setCreateErr(null);
    const exponent = getCurrencyExponent(currency);
    const amountMinor = decimalToMinorString(amountInput, exponent);
    if (!amountMinor) {
      setCreateErr(
        `Enter a valid positive decimal amount (max ${exponent} decimal${exponent === 1 ? "" : "s"} for ${currency}).`,
      );
      return;
    }
    setSubmitting(true);
    try {
      await fetchJson(`/api/workspaces/${tenantId}/transfers`, {
        method: "POST",
        headers: { "Idempotency-Key": idemKey },
        body: JSON.stringify({
          kind,
          sourceWalletId,
          destinationWalletId: kind === "internal" ? destWalletId || null : null,
          externalBeneficiaryRef:
            kind === "external_payout" ? beneficiaryRef.trim() : null,
          amountMinor,
          currency,
          memo: memo.trim() || null,
        }),
      });
      toast({
        title: "Draft transfer created",
        description: `Idempotency-Key ${idemKey.slice(0, 8)}… committed.`,
        variant: "success",
      });
      setCreateOpen(false);
      setMemo("");
      setIdemKey(crypto.randomUUID());
      bumpRefresh();
      await refreshCounts();
    } catch (err) {
      // Preserve exact Idempotency-Key on error/timeout (SPEC-UX-01 §4).
      setCreateErr(
        err instanceof Error
          ? `${err.message} (Idempotency-Key preserved)`
          : "Submission failed. Idempotency-Key preserved.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransition = async (
    tr: TransferDto,
    action: "submit" | "route_approval" | "auto_authorize" | "dispatch" | "cancel",
  ) => {
    setTransitioning(true);
    try {
      await fetchJson(
        `/api/workspaces/${tenantId}/transfers/${tr.id}/transition`,
        {
          method: "POST",
          body: JSON.stringify({ action, expectedVersion: tr.version }),
        },
      );
      toast({
        title: `Transfer ${action.replace(/_/g, " ")} completed`,
        variant: "success",
      });
      setSelected(null);
      bumpRefresh();
      await refreshCounts();
    } catch (err) {
      toast({
        title: "Transition blocked",
        description: err instanceof Error ? err.message : "State transition failed.",
        variant: "error",
      });
    } finally {
      setTransitioning(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (t) =>
        t.id.toLowerCase().includes(q) ||
        (t.memo ?? "").toLowerCase().includes(q) ||
        t.currency.toLowerCase().includes(q),
    );
  }, [items, search]);

  return (
    <div className="max-w-[1600px] space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-text-primary">
            Transfers & Payouts
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Explicit authorization/hold vs settlement lifecycle. Non-optimistic
            writes bound to a stable{" "}
            <span className="font-mono">Idempotency-Key</span>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadList()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canMutate ? (
            <Button
              variant="primary"
              size="sm"
              disabled={wallets.length === 0}
              onClick={() => {
                setCreateErr(null);
                setIdemKey(crypto.randomUUID());
                setCreateOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              New Transfer
            </Button>
          ) : null}
        </div>
      </div>

      {/* Filter Pills + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {STATUS_FILTERS.map((st) => {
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
                {st ? st.replace(/_/g, " ") : "All"}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter memo, ID, currency…"
            className="h-9 w-full rounded-lg border border-border-subtle bg-surface pr-3 pl-8 text-xs text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          />
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-danger-text/20 bg-danger-bg px-4 py-3 text-xs text-danger-text">
          {error}
        </div>
      ) : null}

      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                <th className="px-4 py-2.5">Transfer</th>
                <th className="px-4 py-2.5">Kind</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Updated</th>
                <th className="px-4 py-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading && filtered.length === 0 ? (
                <TableRowsSkeleton rows={5} columns={5} label="Loading transfers" />
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center">
                    <p className="text-xs font-medium text-text-primary">
                      No transfers match this filter
                    </p>
                  </td>
                </tr>
              ) : (
                filtered.map((tr) => (
                  <tr
                    key={tr.id}
                    tabIndex={0}
                    onClick={() => void openDetail(tr)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void openDetail(tr);
                      }
                    }}
                    className="cursor-pointer transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
                  >
                    <td className="px-4 py-3">
                      <p className="font-medium text-text-primary">
                        {tr.memo || `${tr.kind.replace(/_/g, " ")} transfer`}
                      </p>
                      <CopyId value={tr.id} label="transfer ID" className="mt-0.5 -ml-1.5 text-[10px] text-text-muted" />
                    </td>
                    <td className="px-4 py-3 text-xs text-text-secondary">
                      {tr.kind.replace(/_/g, " ")}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={badgeVariantForStatus(tr.status)}>
                        {tr.status.replace(/_/g, " ")}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-text-muted tabular-nums">
                      {formatTimestampShort(tr.updatedAtMs)}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-text-primary tabular-nums">
                      {formatMinorUnits(
                        tr.amountMinor,
                        tr.currency,
                        tr.minorUnitExponent,
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          itemCount={filtered.length}
          pageIndex={pageIdx}
          hasNext={Boolean(nextCursor)}
          loading={loading}
          label="transfers"
          onFirst={() => setPageIdx(0)}
          onPrev={() => setPageIdx((i) => Math.max(0, i - 1))}
          onNext={() => {
            if (!nextCursor) return;
            setCursorStack((prev) => [...prev.slice(0, pageIdx + 1), nextCursor]);
            setPageIdx((i) => i + 1);
          }}
        />
      </section>

      {/* Compact New Transfer Dialog (fits 1280x720 with zero internal scrollbar) */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogTitle>New Transfer</DialogTitle>
          <DialogDescription className="mt-0.5 text-[11px]">
            Bound to{" "}
            <CopyId value={idemKey} label="Idempotency-Key" truncate={12} className="inline-flex align-middle text-[10px]" />{" "}
            (reused on retry).
          </DialogDescription>
          <form onSubmit={handleCreate} className="mt-3 space-y-2.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="tr-kind" className="block text-xs font-medium text-text-secondary">
                  Kind
                </label>
                <select
                  id="tr-kind"
                  value={kind}
                  onChange={(e) =>
                    setKind(e.target.value as "internal" | "external_payout")
                  }
                  className={INPUT_CLASS}
                >
                  <option value="external_payout">External payout</option>
                  <option value="internal">Internal wallet transfer</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="tr-currency" className="block text-xs font-medium text-text-secondary">
                  Currency
                </label>
                <select
                  id="tr-currency"
                  value={currency}
                  onChange={(e) => {
                    const nextCcy = e.target.value as "USD" | "EUR" | "GBP" | "JPY" | "KWD";
                    setCurrency(nextCcy);
                    const matching = wallets.filter((w) => w.currency === nextCcy);
                    setSourceWalletId(matching[0]?.id ?? "");
                    setDestWalletId("");
                  }}
                  className={INPUT_CLASS}
                >
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                  <option value="JPY">JPY</option>
                  <option value="KWD">KWD</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="tr-source" className="block text-xs font-medium text-text-secondary">
                  Source wallet
                </label>
                <select
                  id="tr-source"
                  value={sourceWalletId}
                  onChange={(e) => setSourceWalletId(e.target.value)}
                  className={cn(INPUT_CLASS, "font-mono")}
                >
                  {wallets
                    .filter((w) => w.currency === currency)
                    .map((w) => {
                      const avail = w.availableBalanceMinor ?? w.availableMinor ?? "0";
                      return (
                        <option key={w.id} value={w.id}>
                          {w.id.slice(0, 8)}… (
                          {formatMinorUnits(
                            avail,
                            w.currency,
                            w.minorUnitExponent,
                          )}
                          )
                        </option>
                      );
                    })}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="tr-amount" className="block text-xs font-medium text-text-secondary">
                  Amount ({currency})
                </label>
                <input
                  id="tr-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  className={cn(INPUT_CLASS, "tabular-nums")}
                />
              </div>
            </div>

            {kind === "internal" ? (
              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  Destination wallet
                </label>
                <select
                  value={destWalletId}
                  onChange={(e) => setDestWalletId(e.target.value)}
                  className={cn(INPUT_CLASS, "font-mono")}
                >
                  <option value="">Select destination…</option>
                  {wallets
                    .filter(
                      (w) => w.currency === currency && w.id !== sourceWalletId,
                    )
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.id.slice(0, 8)}… ({w.currency})
                      </option>
                    ))}
                </select>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  Beneficiary token (mock rail marker)
                </label>
                <input
                  required
                  value={beneficiaryRef}
                  onChange={(e) => setBeneficiaryRef(e.target.value)}
                  className={cn(INPUT_CLASS, "font-mono")}
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="block text-xs font-medium text-text-secondary">
                Memo / invoice reference
              </label>
              <input
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                placeholder="Q4 vendor settlement"
                className={INPUT_CLASS}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-muted px-3 py-2 text-[11px] tabular-nums">
              <div className="min-w-0">
                <span className="font-semibold text-text-primary">
                  Total debit: {amountInput || "0.00"} {currency}
                </span>
                <span className="ml-2 text-text-muted">Fee: 0.00</span>
              </div>
              <Badge variant="warning" className="shrink-0 px-1.5 py-0 text-[9px] uppercase">
                Simulated Rail
              </Badge>
            </div>

            {createErr ? (
              <p role="alert" className="text-xs text-danger-text">
                {createErr}
              </p>
            ) : null}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={submitting}
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                Create draft
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* 480px Transfer DetailDrawer */}
      <DetailDrawer
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={
          selected
            ? formatMinorUnits(
                selected.amountMinor,
                selected.currency,
                selected.minorUnitExponent,
              )
            : "Transfer"
        }
        description={selected?.id}
        headerBadge={
          selected ? (
            <Badge variant={badgeVariantForStatus(selected.status)}>
              {selected.status.replace(/_/g, " ")}
            </Badge>
          ) : undefined
        }
        footer={
          selected && canMutate ? (
            <div className="flex flex-wrap justify-end gap-2">
              {selected.status === "draft" ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={transitioning}
                  onClick={() => void handleTransition(selected, "submit")}
                >
                  Submit
                </Button>
              ) : null}
              {selected.status === "initiated" ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={transitioning}
                    onClick={() =>
                      void handleTransition(selected, "route_approval")
                    }
                  >
                    Route to approval
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={transitioning}
                    onClick={() =>
                      void handleTransition(selected, "auto_authorize")
                    }
                  >
                    Authorize (hold)
                  </Button>
                </>
              ) : null}
              {selected.status === "authorized" ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={transitioning}
                  onClick={() => void handleTransition(selected, "dispatch")}
                >
                  Dispatch payout
                </Button>
              ) : null}
              {selected.status === "draft" ||
              selected.status === "authorized" ? (
                <Button
                  variant="danger"
                  size="sm"
                  disabled={transitioning}
                  onClick={() => void handleTransition(selected, "cancel")}
                >
                  Cancel
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      >
        {selected ? (
          <div className="space-y-4 text-xs">
            <div className="space-y-2">
              <div className="flex justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <span className="text-text-secondary">Kind</span>
                <span className="font-medium text-text-primary">
                  {selected.kind.replace(/_/g, " ")}
                </span>
              </div>
              <div className="flex justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <span className="text-text-secondary">Version</span>
                <span className="text-text-primary tabular-nums">
                  v{selected.version}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <span className="text-[11px] text-text-secondary">
                  SHA-256 payloadHash
                </span>
                <CopyId value={selected.payloadHash} label="payloadHash" truncate={16} />
              </div>
              {selected.providerSettlementRef ? (
                <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <span className="text-text-secondary">Settlement Ref</span>
                  <CopyId value={selected.providerSettlementRef} label="settlement ref" truncate={18} />
                </div>
              ) : null}
            </div>

            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">
                Event Timeline
              </h3>
              {events.length === 0 ? (
                <p className="text-[11px] text-text-muted">
                  No additional timeline events loaded.
                </p>
              ) : (
                <ol className="space-y-1.5 border-l border-border-subtle pl-3">
                  {events.map((ev) => {
                    const toStatus = ev.toStatus ?? ev.to_status ?? "unknown";
                    const version = ev.aggregateVersion ?? ev.aggregate_version ?? 0;
                    const actorType = ev.actorType ?? ev.actor_type ?? "system";
                    const occurredAt = ev.occurredAtMs ?? ev.occurred_at ?? 0;
                    return (
                      <li key={ev.id} className="space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={badgeVariantForStatus(toStatus)}>
                            {toStatus.replace(/_/g, " ")}
                          </Badge>
                          <span className="font-mono text-[10px] text-text-muted">
                            v{version}
                          </span>
                        </div>
                        <p className="text-[11px] text-text-secondary">
                          {ev.reason || actorType} ·{" "}
                          {formatTimestampShort(occurredAt)}
                        </p>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          </div>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
