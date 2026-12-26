"use client";

import { ArrowUpRight, Loader2, Plus, RefreshCw, Wallet } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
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
import { useToast } from "@/components/ui/toast";
import {
  cn,
  fetchJson,
  formatMinorUnits,
  formatTimestampShort,
  useWorkspace,
} from "@/lib/fintech-api";

interface AccountDto {
  id: string;
  displayName: string;
  status: string;
  kycStatus: string;
  kycTier: string;
  crmTenantId: string | null;
  crmCompanyId: string | null;
  crmDealId: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

interface WalletDto {
  id: string;
  fintechAccountId: string;
  currency: string;
  minorUnitExponent: number;
  status: string;
  availableMinor?: string;
  availableBalanceMinor?: string;
  heldMinor?: string;
  heldBalanceMinor?: string;
  createdAtMs: number;
}

const INPUT_CLASS =
  "block h-10 w-full rounded-lg border border-border-subtle bg-canvas px-3 text-xs text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:h-9";

export default function AccountsPage() {
  const { tenantId, role, crmAppUrl, refreshKey, bumpRefresh } = useWorkspace();
  const { toast } = useToast();
  const canMutate = role !== "VIEWER";

  const [accounts, setAccounts] = useState<AccountDto[]>([]);
  const [wallets, setWallets] = useState<WalletDto[]>([]);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [pageIdx, setPageIdx] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<AccountDto | null>(null);
  const [drawerTab, setDrawerTab] = useState<
    "overview" | "wallets" | "transactions" | "holds" | "crm" | "audit"
  >("overview");
  const [acctTransfers, setAcctTransfers] = useState<
    Array<{
      id: string;
      status: string;
      kind: string;
      amountMinor: string;
      currency: string;
      minorUnitExponent: number;
      memo: string | null;
      updatedAtMs: number;
    }>
  >([]);
  const [acctAudit, setAcctAudit] = useState<
    Array<{ id: string; action: string; actorRole: string | null; createdAtMs: number }>
  >([]);

  // Create Account Modal
  const [accountOpen, setAccountOpen] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [accountIdemKey, setAccountIdemKey] = useState(() =>
    typeof crypto !== "undefined" ? crypto.randomUUID() : "acct-init-key",
  );
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [accountErr, setAccountErr] = useState<string | null>(null);

  // Create Wallet Modal
  const [walletOpen, setWalletOpen] = useState(false);
  const [walletAccountId, setWalletAccountId] = useState("");
  const [walletCurrency, setWalletCurrency] = useState<"USD" | "EUR" | "GBP">("USD");
  const [walletIdemKey, setWalletIdemKey] = useState(() =>
    typeof crypto !== "undefined" ? crypto.randomUUID() : "wall-init-key",
  );
  const [creatingWallet, setCreatingWallet] = useState(false);
  const [walletErr, setWalletErr] = useState<string | null>(null);

  const currentCursor = cursorStack[pageIdx] ?? null;

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = currentCursor
        ? `?limit=25&cursor=${encodeURIComponent(currentCursor)}`
        : "?limit=25";
      const [acctRes, wallRes] = await Promise.all([
        fetchJson<{ data: { items: AccountDto[]; nextCursor: string | null } }>(
          `/api/workspaces/${tenantId}/accounts${qs}`,
        ),
        fetchJson<{ data: { items: WalletDto[] } }>(
          `/api/workspaces/${tenantId}/wallets`,
        ),
      ]);
      setAccounts(acctRes.data.items);
      setNextCursor(acctRes.data.nextCursor);
      setWallets(wallRes.data.items);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load accounts & wallets.",
      );
    } finally {
      setLoading(false);
    }
  }, [currentCursor, tenantId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData, refreshKey]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const openNew = sp.get("new") === "1" && canMutate;
    const highlightId = sp.get("highlight");
    if (!openNew && !highlightId) return;
    const timer = window.setTimeout(() => {
      if (openNew) setAccountOpen(true);
      if (highlightId && accounts.length > 0) {
        const match = accounts.find((a) => a.id === highlightId);
        if (match) setSelected(match);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [accounts, canMutate]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      Promise.allSettled([
        fetchJson<{
          data: {
            items: Array<{
              id: string;
              status: string;
              kind: string;
              amountMinor: string;
              currency: string;
              minorUnitExponent: number;
              memo: string | null;
              updatedAtMs: number;
            }>;
          };
        }>(
          `/api/workspaces/${tenantId}/transfers?accountId=${encodeURIComponent(selected.id)}&limit=15`,
          { signal: controller.signal },
        ),
        fetchJson<{
          data: {
            items: Array<{
              id: string;
              action: string;
              actorRole?: string | null;
              createdAtMs?: number;
              created_at?: number;
            }>;
          };
        }>(
          `/api/workspaces/${tenantId}/audit?entityId=${encodeURIComponent(selected.id)}&limit=10`,
          { signal: controller.signal },
        ),
      ]).then(([trRes, auRes]) => {
        if (cancelled) return;
        if (trRes.status === "fulfilled") {
          setAcctTransfers(trRes.value.data.items ?? []);
        }
        if (auRes.status === "fulfilled") {
          setAcctAudit(
            (auRes.value.data.items ?? []).map((a) => ({
              id: a.id,
              action: a.action,
              actorRole: a.actorRole ?? null,
              createdAtMs: a.createdAtMs ?? a.created_at ?? Date.now(),
            })),
          );
        }
      });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [selected, tenantId]);

  const handleCreateAccount = async (e: FormEvent) => {
    e.preventDefault();
    setAccountErr(null);
    setCreatingAccount(true);
    try {
      await fetchJson(`/api/workspaces/${tenantId}/accounts`, {
        method: "POST",
        headers: { "Idempotency-Key": accountIdemKey },
        body: JSON.stringify({ displayName: displayName.trim() }),
      });
      toast({
        title: "Business account created",
        description: displayName.trim(),
        variant: "success",
      });
      setDisplayName("");
      setAccountIdemKey(crypto.randomUUID());
      setAccountOpen(false);
      bumpRefresh();
    } catch (err) {
      setAccountErr(
        err instanceof Error ? err.message : "Account creation failed.",
      );
    } finally {
      setCreatingAccount(false);
    }
  };

  const handleCreateWallet = async (e: FormEvent) => {
    e.preventDefault();
    setWalletErr(null);
    setCreatingWallet(true);
    try {
      await fetchJson(`/api/workspaces/${tenantId}/wallets`, {
        method: "POST",
        headers: { "Idempotency-Key": walletIdemKey },
        body: JSON.stringify({
          fintechAccountId: walletAccountId,
          currency: walletCurrency,
        }),
      });
      toast({
        title: `${walletCurrency} wallet provisioned`,
        description: "Paired :available and :held ledger accounts created.",
        variant: "success",
      });
      setWalletIdemKey(crypto.randomUUID());
      setWalletOpen(false);
      bumpRefresh();
    } catch (err) {
      setWalletErr(
        err instanceof Error ? err.message : "Wallet creation failed.",
      );
    } finally {
      setCreatingWallet(false);
    }
  };

  const selectedWallets = selected
    ? wallets.filter((w) => w.fintechAccountId === selected.id)
    : [];

  return (
    <div className="max-w-[1600px] space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-text-primary">
            Accounts & Wallets
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Multi-currency treasury entities paired with{" "}
            <span className="font-mono">:available</span> and{" "}
            <span className="font-mono">:held</span> ledger liability accounts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canMutate ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={accounts.length === 0}
                onClick={() => {
                  setWalletErr(null);
                  setWalletAccountId(selected?.id ?? accounts[0]?.id ?? "");
                  setWalletIdemKey(crypto.randomUUID());
                  setWalletOpen(true);
                }}
              >
                <Wallet className="h-3.5 w-3.5" />
                New Wallet
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setAccountErr(null);
                  setAccountIdemKey(crypto.randomUUID());
                  setAccountOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                New Account
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-danger-text/20 bg-danger-bg px-4 py-3 text-xs text-danger-text">
          {error}
        </div>
      ) : null}

      {/* Live Multi-Currency Wallet Cards */}
      {wallets.length > 0 ? (
        <section
          aria-label="Active wallets"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {wallets.slice(0, 8).map((w) => {
            const parent = accounts.find((a) => a.id === w.fintechAccountId);
            return (
              <div
                key={w.id}
                className="aa-card-interactive rounded-xl border border-border-subtle bg-surface p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-text-secondary">
                    {parent?.displayName ?? "Wallet"}
                  </span>
                  <Badge variant="neutral" className="font-mono text-[10px]">
                    {w.currency}
                  </Badge>
                </div>
                <p className="mt-2 text-lg font-semibold tracking-tight text-text-primary tabular-nums">
                  {formatMinorUnits(
                    w.availableBalanceMinor ?? w.availableMinor ?? "0",
                    w.currency,
                    w.minorUnitExponent,
                  )}
                </p>
                <p className="mt-1 text-[11px] text-text-muted tabular-nums">
                  Held:{" "}
                  {formatMinorUnits(
                    w.heldBalanceMinor ?? w.heldMinor ?? "0",
                    w.currency,
                    w.minorUnitExponent,
                  )}
                </p>
              </div>
            );
          })}
        </section>
      ) : null}

      {/* Paginated Business Accounts Table */}
      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                <th className="px-4 py-2.5">Account</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">KYB</th>
                <th className="px-4 py-2.5">Wallets</th>
                <th className="px-4 py-2.5">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading && accounts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-text-muted">
                    Loading accounts…
                  </td>
                </tr>
              ) : accounts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center">
                    <p className="text-xs font-medium text-text-primary">
                      No business accounts yet
                    </p>
                    <p className="mt-1 text-[11px] text-text-muted">
                      Create an account or trigger a CRM Closed-Won simulation.
                    </p>
                  </td>
                </tr>
              ) : (
                accounts.map((acct) => {
                  const acctWallets = wallets.filter(
                    (w) => w.fintechAccountId === acct.id,
                  );
                  return (
                    <tr
                      key={acct.id}
                      onClick={() => {
                        setSelected(acct);
                        setDrawerTab("overview");
                      }}
                      className="cursor-pointer transition-colors hover:bg-surface-hover"
                    >
                      <td className="px-4 py-3">
                        <p className="font-medium text-text-primary">
                          {acct.displayName}
                        </p>
                        <p className="font-mono text-[10px] text-text-muted">
                          {acct.id}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={badgeVariantForStatus(acct.status)}>
                          {acct.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={badgeVariantForStatus(acct.kycStatus)}>
                          {acct.kycStatus.replace(/_/g, " ")}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {acctWallets.length > 0 ? (
                            acctWallets.map((w) => (
                              <Badge
                                key={w.id}
                                variant="neutral"
                                className="font-mono text-[10px]"
                              >
                                {w.currency}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-text-muted">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-text-muted tabular-nums">
                        {formatTimestampShort(acct.updatedAtMs)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          itemCount={accounts.length}
          pageIndex={pageIdx}
          hasNext={Boolean(nextCursor)}
          loading={loading}
          label="accounts"
          onFirst={() => setPageIdx(0)}
          onPrev={() => setPageIdx((i) => Math.max(0, i - 1))}
          onNext={() => {
            if (!nextCursor) return;
            setCursorStack((prev) => [...prev.slice(0, pageIdx + 1), nextCursor]);
            setPageIdx((i) => i + 1);
          }}
        />
      </section>

      {/* Create Account Modal */}
      <Dialog open={accountOpen} onOpenChange={setAccountOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogTitle>New Business Account</DialogTitle>
          <DialogDescription className="mt-1">
            Non-optimistic creation bound to{" "}
            <span className="font-mono">{accountIdemKey.slice(0, 10)}…</span>
          </DialogDescription>
          <form onSubmit={handleCreateAccount} className="mt-4 space-y-3">
            <div className="space-y-1">
              <label
                htmlFor="acct-name"
                className="block text-xs font-medium text-text-secondary"
              >
                Display name
              </label>
              <input
                id="acct-name"
                required
                minLength={2}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Northwind Operating Ltd"
                className={INPUT_CLASS}
              />
            </div>
            {accountErr ? (
              <p role="alert" className="text-xs text-danger-text">
                {accountErr}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setAccountOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={creatingAccount}
              >
                {creatingAccount ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                Create account
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Wallet Modal (compressed 2-col) */}
      <Dialog open={walletOpen} onOpenChange={setWalletOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogTitle>Provision Currency Wallet</DialogTitle>
          <DialogDescription className="mt-1">
            Creates paired <span className="font-mono">:available</span> and{" "}
            <span className="font-mono">:held</span> ledger accounts atomically.
          </DialogDescription>
          <form onSubmit={handleCreateWallet} className="mt-4 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label
                  htmlFor="wallet-acct"
                  className="block text-xs font-medium text-text-secondary"
                >
                  Account
                </label>
                <select
                  id="wallet-acct"
                  value={walletAccountId}
                  onChange={(e) => setWalletAccountId(e.target.value)}
                  className={INPUT_CLASS}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.displayName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="wallet-ccy"
                  className="block text-xs font-medium text-text-secondary"
                >
                  Currency
                </label>
                <select
                  id="wallet-ccy"
                  value={walletCurrency}
                  onChange={(e) =>
                    setWalletCurrency(e.target.value as "USD" | "EUR" | "GBP")
                  }
                  className={cn(INPUT_CLASS, "font-mono")}
                >
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                </select>
              </div>
            </div>
            {walletErr ? (
              <p role="alert" className="text-xs text-danger-text">
                {walletErr}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setWalletOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={creatingWallet}
              >
                {creatingWallet ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                Create wallet
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* 480px Tabbed Account DetailDrawer */}
      <DetailDrawer
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={selected?.displayName ?? "Account"}
        description={selected?.id}
        headerBadge={
          selected ? (
            <Badge variant={badgeVariantForStatus(selected.status)}>
              {selected.status}
            </Badge>
          ) : undefined
        }
      >
        {selected ? (
          <div className="space-y-4">
            <div
              role="tablist"
              className="flex flex-wrap gap-1 border-b border-border-subtle pb-px"
            >
              {(
                [
                  { key: "overview", label: "Overview" },
                  { key: "wallets", label: `Wallets (${selectedWallets.length})` },
                  { key: "transactions", label: "Transactions" },
                  { key: "holds", label: "Holds" },
                  { key: "crm", label: "CRM Link" },
                  { key: "audit", label: "Audit" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === tab.key}
                  onClick={() => setDrawerTab(tab.key)}
                  className={cn(
                    "aa-tab cursor-pointer border-b-2 px-2 py-2 text-[11px] font-medium",
                    drawerTab === tab.key
                      ? "border-accent-primary text-text-primary"
                      : "border-transparent text-text-secondary hover:text-text-primary",
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {drawerTab === "overview" ? (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <span className="text-text-secondary">KYB Status</span>
                  <Badge variant={badgeVariantForStatus(selected.kycStatus)}>
                    {selected.kycStatus.replace(/_/g, " ")}
                  </Badge>
                </div>
                <div className="flex justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <span className="text-text-secondary">KYB Tier</span>
                  <span className="font-medium text-text-primary">
                    {selected.kycTier}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <span className="text-text-secondary">Account ID</span>
                  <CopyId value={selected.id} label="account ID" />
                </div>
                <div className="flex justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <span className="text-text-secondary">Created</span>
                  <span className="text-text-primary tabular-nums">
                    {formatTimestampShort(selected.createdAtMs)}
                  </span>
                </div>
                <div className="pt-2">
                  <Link
                    href={`/onboarding?account=${selected.id}`}
                    className="text-xs font-medium text-accent-text hover:underline"
                  >
                    Open KYB applications →
                  </Link>
                </div>
              </div>
            ) : null}

            {drawerTab === "wallets" ? (
              <div className="space-y-2">
                {selectedWallets.length === 0 ? (
                  <p className="text-xs text-text-muted">
                    No wallets provisioned for this account yet.
                  </p>
                ) : (
                  selectedWallets.map((w) => (
                    <div
                      key={w.id}
                      className="rounded-lg border border-border-subtle bg-canvas p-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-text-primary">
                          {w.currency}
                        </span>
                        <Badge variant={badgeVariantForStatus(w.status)}>
                          {w.status}
                        </Badge>
                      </div>
                      <div className="mt-2 flex justify-between tabular-nums">
                        <span className="text-text-secondary">Available</span>
                        <strong className="text-text-primary">
                          {formatMinorUnits(
                            w.availableBalanceMinor ?? w.availableMinor ?? "0",
                            w.currency,
                            w.minorUnitExponent,
                          )}
                        </strong>
                      </div>
                      <div className="mt-1 flex justify-between tabular-nums">
                        <span className="text-text-secondary">Held</span>
                        <span className="text-text-secondary">
                          {formatMinorUnits(
                            w.heldBalanceMinor ?? w.heldMinor ?? "0",
                            w.currency,
                            w.minorUnitExponent,
                          )}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : null}

            {drawerTab === "transactions" ? (
              <div className="space-y-2 text-xs">
                {acctTransfers.length === 0 ? (
                  <p className="text-text-muted">No recent transfers found in workspace.</p>
                ) : (
                  acctTransfers.slice(0, 6).map((tr) => (
                    <Link
                      key={tr.id}
                      href={`/transfers?highlight=${tr.id}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2 hover:bg-surface-hover"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-text-primary">
                          {tr.memo || tr.kind.replace(/_/g, " ")}
                        </p>
                        <p className="text-[10px] text-text-muted tabular-nums">
                          {formatTimestampShort(tr.updatedAtMs)}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-semibold text-text-primary tabular-nums">
                          {formatMinorUnits(tr.amountMinor, tr.currency, tr.minorUnitExponent)}
                        </p>
                        <Badge variant={badgeVariantForStatus(tr.status)} className="text-[10px]">
                          {tr.status.replace(/_/g, " ")}
                        </Badge>
                      </div>
                    </Link>
                  ))
                )}
              </div>
            ) : null}

            {drawerTab === "holds" ? (
              <div className="space-y-2 text-xs">
                {selectedWallets.filter((w) => BigInt(w.heldBalanceMinor ?? w.heldMinor ?? "0") > 0n).length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border-subtle px-3 py-5 text-center text-text-muted">
                    Zero active balance holds on this account&apos;s wallets.
                  </p>
                ) : (
                  selectedWallets
                    .filter((w) => BigInt(w.heldBalanceMinor ?? w.heldMinor ?? "0") > 0n)
                    .map((w) => (
                      <div
                        key={w.id}
                        className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2.5"
                      >
                        <div>
                          <p className="font-medium text-text-primary">{w.currency} Wallet Hold</p>
                          <CopyId value={w.id} label="wallet ID" className="-ml-1.5 text-[10px]" />
                        </div>
                        <span className="font-semibold text-warning-text tabular-nums">
                          {formatMinorUnits(w.heldBalanceMinor ?? w.heldMinor ?? "0", w.currency, w.minorUnitExponent)}
                        </span>
                      </div>
                    ))
                )}
              </div>
            ) : null}

            {drawerTab === "audit" ? (
              <div className="space-y-2 text-xs">
                {acctAudit.length === 0 ? (
                  <p className="text-text-muted">No recent audit events loaded.</p>
                ) : (
                  acctAudit.slice(0, 6).map((a) => (
                    <div
                      key={a.id}
                      className="rounded-lg border border-border-subtle bg-canvas px-3 py-2"
                    >
                      <p className="font-medium text-text-primary">{a.action}</p>
                      <p className="mt-0.5 text-[10px] text-text-muted tabular-nums">
                        {a.actorRole ?? "system"} · {formatTimestampShort(a.createdAtMs)}
                      </p>
                    </div>
                  ))
                )}
              </div>
            ) : null}

            {drawerTab === "crm" ? (
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <span className="text-text-secondary">CRM Company ID</span>
                  {selected.crmCompanyId ? (
                    <CopyId value={selected.crmCompanyId} label="CRM company ID" />
                  ) : (
                    <span className="text-text-muted">—</span>
                  )}
                </div>
                <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <span className="text-text-secondary">CRM Deal ID</span>
                  {selected.crmDealId ? (
                    <CopyId value={selected.crmDealId} label="CRM deal ID" />
                  ) : (
                    <span className="text-text-muted">—</span>
                  )}
                </div>
                {selected.crmCompanyId ? (
                  <a
                    href={`${crmAppUrl}/companies/${selected.crmCompanyId}?tab=financial`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="aa-press inline-flex items-center gap-1 font-medium text-accent-text hover:underline"
                  >
                    Open in CRM Financial Sync
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                ) : (
                  <p className="text-[11px] text-text-muted">
                    Not linked to a CRM company record yet.
                  </p>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
