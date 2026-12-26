"use client";

import {
  ArrowRight,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  KpiStrip,
  type KpiCardItem,
} from "@/components/dashboard/kpi-strip";
import { LiquidityBarChart } from "@/components/dashboard/liquidity-bar-chart";
import { TriagePanel } from "@/components/dashboard/triage-panel";
import { Badge, badgeVariantForStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyId } from "@/components/ui/copy-id";
import {
  ChartSkeleton,
  KpiStripSkeleton,
  TableRowsSkeleton,
} from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import {
  fetchJson,
  formatMinorUnits,
  formatRelativeTime,
  useWorkspace,
  type OverviewData,
} from "@/lib/fintech-api";

export default function TreasuryOverviewPage() {
  const {
    tenantId,
    role,
    activeWorkspace,
    refreshCounts,
    refreshKey,
    bumpRefresh,
  } = useWorkspace();
  const { toast } = useToast();
  const canMutate = role !== "VIEWER";

  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastVerifiedMs, setLastVerifiedMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [simulating, setSimulating] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading((prev) => (data === null ? true : prev));
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetchJson<{ data: OverviewData }>(
        `/api/workspaces/${tenantId}/overview`,
      );
      setData(res.data);
      setLastVerifiedMs(Date.now());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load treasury overview.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadOverview();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadOverview, refreshKey]);

  const handleSimulateCrmWon = async () => {
    setSimulating(true);
    try {
      const dealId = crypto.randomUUID();
      const companyId = crypto.randomUUID();
      await fetchJson(`/api/workspaces/${tenantId}/webhooks/demo-crm-won`, {
        method: "POST",
        body: JSON.stringify({
          crmCompanyId: companyId,
          crmDealId: dealId,
          companyName: `Demo Enterprise ${dealId.slice(0, 4).toUpperCase()}`,
          companyDomain: `demo-${dealId.slice(0, 4)}.example`,
          contractValueMinor: "5000000",
          currency: activeWorkspace.defaultCurrency === "EUR" || activeWorkspace.defaultCurrency === "GBP"
            ? activeWorkspace.defaultCurrency
            : "USD",
        }),
      });
      toast({
        title: "CRM Closed-Won event processed",
        description:
          "Created draft business account, wallet, pending KYB case, and outbox event.",
        variant: "success",
      });
      bumpRefresh();
      await refreshCounts();
    } catch (err) {
      toast({
        title: "Simulation failed",
        description:
          err instanceof Error ? err.message : "Unable to trigger demo webhook.",
        variant: "error",
      });
    } finally {
      setSimulating(false);
    }
  };

  const primaryCcy =
    data?.kpis.liquidityByCurrency.find(
      (c) => c.currency === activeWorkspace.defaultCurrency,
    ) ?? data?.kpis.liquidityByCurrency[0];

  const kpiItems: KpiCardItem[] = data
    ? [
        {
          id: "liquidity",
          label: `Available Liquidity (${primaryCcy?.currency ?? activeWorkspace.defaultCurrency})`,
          value: primaryCcy
            ? formatMinorUnits(
                primaryCcy.availableMinor,
                primaryCcy.currency,
                primaryCcy.minorUnitExponent,
              )
            : formatMinorUnits("0", activeWorkspace.defaultCurrency),
          sublabel:
            data.kpis.liquidityByCurrency.length > 1
              ? `+${data.kpis.liquidityByCurrency.length - 1} more currencies`
              : `${data.wallets.length} active wallets`,
          formula:
            "Sum of posted wallet :available ledger account balances minus active holds.",
          pillText: primaryCcy ? "Live" : "Empty",
          pillVariant: primaryCcy ? "success" : "neutral",
          sparklineTone: "success",
          href: "/accounts",
        },
        {
          id: "in-flight",
          label: "Active Holds / In-Flight",
          value: String(data.kpis.inFlightCount),
          sublabel:
            data.kpis.inFlightByCurrency[0]
              ? formatMinorUnits(
                  data.kpis.inFlightByCurrency[0].totalMinor,
                  data.kpis.inFlightByCurrency[0].currency,
                  data.kpis.inFlightByCurrency[0].minorUnitExponent,
                )
              : "No active reservations",
          formula:
            "Transfers currently in authorized, processing, or cancellation_pending state.",
          pillText: data.kpis.inFlightCount > 0 ? "In flight" : "Clear",
          pillVariant: data.kpis.inFlightCount > 0 ? "accent" : "neutral",
          sparklineTone: "accent",
          href: "/transfers",
        },
        {
          id: "approvals",
          label: "Pending Approvals",
          value: String(data.kpis.pendingApprovalsCount),
          sublabel: data.kpis.pendingApprovalsByCurrency[0]
            ? `${formatMinorUnits(
                data.kpis.pendingApprovalsByCurrency[0].totalMinor,
                data.kpis.pendingApprovalsByCurrency[0].currency,
              )} queued`
            : "Dual-control queue clear",
          formula:
            "Approval requests in pending status requiring checker_user_id ≠ maker_user_id.",
          pillText:
            data.kpis.pendingApprovalsCount > 0 ? "SoD Required" : "Clear",
          pillVariant:
            data.kpis.pendingApprovalsCount > 0 ? "warning" : "success",
          sparklineTone:
            data.kpis.pendingApprovalsCount > 0 ? "warning" : "success",
          href: "/approvals",
        },
        {
          id: "integrity",
          label: "Ledger Verification",
          value: (() => {
            const passed =
              (data.kpis.unsealedJournalsCount === 0 ? 1 : 0) +
              (data.kpis.openExceptionsCount === 0 ? 1 : 0);
            return `${passed}/2 checks`;
          })(),
          sublabel:
            data.kpis.unsealedJournalsCount === 0 &&
            data.kpis.openExceptionsCount === 0
              ? "Zero unsealed · 0 open exceptions"
              : `${data.kpis.unsealedJournalsCount} unsealed · ${data.kpis.openExceptionsCount} open`,
          formula:
            "2 reproducible sandbox checks: (1) all posted journals have zero-sum seals, (2) zero open L1/L2/L3 reconciliation exceptions. Balanced entries alone do not constitute external audit attestation.",
          pillText:
            data.kpis.ledgerSealHealthy && data.kpis.openExceptionsCount === 0
              ? "Passed"
              : "Review",
          pillVariant:
            data.kpis.ledgerSealHealthy && data.kpis.openExceptionsCount === 0
              ? "success"
              : "warning",
          href: "/reconciliation",
        },
      ]
    : [];

  return (
    <div className="aa-panel-enter max-w-[1600px] space-y-5">
      {/* Header — actions locked cleanly to the right side on desktop */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-text-primary">
            Treasury Overview
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Live double-entry liquidity, maker-checker queue, ledger
            verification, and CRM sync health for{" "}
            <strong className="font-medium text-text-primary">
              {activeWorkspace.name}
            </strong>
            .
          </p>
          <p className="mt-1 flex items-center gap-2 text-[11px] text-text-muted tabular-nums">
            <span
              className={`h-1.5 w-1.5 rounded-full ${refreshing ? "bg-accent-primary animate-pulse" : "bg-success-text"}`}
              aria-hidden="true"
            />
            {lastVerifiedMs
              ? `Last verified ${formatRelativeTime(lastVerifiedMs)} · ${new Date(lastVerifiedMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
              : "Verifying live positions…"}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-nowrap">
          <Button
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={() => void loadOverview()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </Button>
          {canMutate ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={simulating}
                onClick={() => void handleSimulateCrmWon()}
              >
                {simulating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-accent-text" aria-hidden="true" />
                )}
                Simulate CRM Deal Won
                <Badge variant="warning" className="ml-0.5 px-1.5 py-0 text-[9px] uppercase">
                  Simulated
                </Badge>
              </Button>
              <Link
                href="/transfers?new=1"
                className="aa-press inline-flex h-10 items-center gap-1.5 rounded-lg bg-accent-primary px-3 text-xs font-medium text-accent-foreground hover:bg-accent-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:h-8"
              >
                New Transfer
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </>
          ) : null}
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="aa-banner-enter rounded-lg border border-danger-text/20 bg-danger-bg px-4 py-3 text-xs text-danger-text"
        >
          {error}
        </div>
      ) : null}

      {/* KPI Strip */}
      {loading && !data ? (
        <KpiStripSkeleton count={4} />
      ) : data ? (
        <KpiStrip items={kpiItems} />
      ) : null}

      {/* Locked-height main row: Liquidity Chart (7) + Needs Attention Triage (5) */}
      {loading && !data ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:grid-rows-[420px]">
          <div className="min-h-0 overflow-hidden lg:col-span-7">
            <ChartSkeleton heightClass="h-[420px]" />
          </div>
          <div className="min-h-0 overflow-hidden lg:col-span-5">
            <div className="h-full overflow-hidden rounded-xl border border-border-subtle bg-surface">
              <table className="w-full text-left text-xs">
                <tbody className="divide-y divide-border-subtle">
                  <TableRowsSkeleton rows={6} columns={2} label="Loading triage queue" />
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : data ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:grid-rows-[420px]">
          <div className="h-full min-h-0 overflow-hidden lg:col-span-7">
            <LiquidityBarChart
              wallets={data.wallets}
              currencyTotals={data.kpis.liquidityByCurrency}
            />
          </div>
          <div className="h-full min-h-0 overflow-hidden lg:col-span-5">
            <TriagePanel
              approvals={data.pendingApprovals}
              exceptions={data.reconciliation.openExceptions}
              kybItems={data.kybReview.items}
            />
          </div>
        </div>
      ) : null}

      {/* Locked-height bottom row: Recent Transfers & Ledger + CRM Sync Health (zero sibling resize) */}
      {data ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3 xl:grid-rows-[360px]">
          <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface xl:col-span-2">
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-4 py-3">
              <h2 className="text-xs font-semibold text-text-primary">
                Recent Transfers & Sealed Journals
              </h2>
              <div className="flex items-center gap-3 text-xs">
                <Link
                  href="/transfers"
                  className="font-medium text-accent-text hover:underline"
                >
                  Transfers
                </Link>
                <Link
                  href="/ledger"
                  className="font-medium text-accent-text hover:underline"
                >
                  Ledger
                </Link>
              </div>
            </div>

            {data.recentTransfers.length === 0 &&
            data.recentJournals.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-text-muted">
                No transfer or journal activity yet.
              </p>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                      <th className="px-4 py-2">Record</th>
                      <th className="px-4 py-2">Status / Type</th>
                      <th className="px-4 py-2">Time</th>
                      <th className="px-4 py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {data.recentTransfers.slice(0, 4).map((tr) => (
                      <tr key={tr.id} className="hover:bg-surface-hover">
                        <td className="px-4 py-2.5">
                          <Link
                            href={`/transfers?highlight=${tr.id}`}
                            className="font-medium text-text-primary hover:text-accent-text"
                          >
                            {tr.memo || `${tr.kind.replace(/_/g, " ")} transfer`}
                          </Link>
                          <CopyId value={tr.id} label="transfer ID" className="mt-0.5 -ml-1.5 text-[10px] text-text-muted" />
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge variant={badgeVariantForStatus(tr.status)}>
                            {tr.status.replace(/_/g, " ")}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-text-muted tabular-nums">
                          {formatRelativeTime(tr.updatedAtMs)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-semibold text-text-primary tabular-nums">
                          {formatMinorUnits(
                            tr.amountMinor,
                            tr.currency,
                            tr.minorUnitExponent,
                          )}
                        </td>
                      </tr>
                    ))}
                    {data.recentJournals.slice(0, 3).map((j) => (
                      <tr key={j.id} className="hover:bg-surface-hover">
                        <td className="px-4 py-2.5">
                          <Link
                            href={`/ledger?journal=${j.id}`}
                            className="font-medium text-text-primary hover:text-accent-text"
                          >
                            {j.description}
                          </Link>
                          <CopyId value={j.id} label="journal ID" className="mt-0.5 -ml-1.5 text-[10px] text-text-muted" />
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge variant="neutral">
                            {j.journalType}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-text-muted tabular-nums">
                          {formatRelativeTime(j.postedAtMs)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-text-primary tabular-nums">
                          {j.totalDebitMinor
                            ? formatMinorUnits(
                                j.totalDebitMinor,
                                j.currency,
                                j.minorUnitExponent,
                              )
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-text-primary">
                CRM Sync Health
              </h2>
              <Badge
                variant={badgeVariantForStatus(
                  data.crmSync.health.syncState ??
                    data.crmSync.health.state ??
                    "disconnected",
                )}
              >
                {data.crmSync.health.syncState ??
                  data.crmSync.health.state ??
                  "disconnected"}
              </Badge>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-border-subtle bg-canvas p-2.5">
                <span className="block text-[10px] uppercase tracking-[0.06em] text-text-muted">
                  Pending Outbox
                </span>
                <span className="mt-1 block text-base font-semibold text-text-primary tabular-nums">
                  {data.crmSync.health.pendingCount}
                </span>
              </div>
              <div className="rounded-lg border border-border-subtle bg-canvas p-2.5">
                <span className="block text-[10px] uppercase tracking-[0.06em] text-text-muted">
                  DLQ Failed
                </span>
                <span className="mt-1 block text-base font-semibold text-text-primary tabular-nums">
                  {data.crmSync.health.dlqCount}
                </span>
              </div>
            </div>

            <div className="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto">
              <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-text-muted">
                CRM-Linked Accounts ({data.crmSync.linkedAccounts.length})
              </p>
              {data.crmSync.linkedAccounts.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border-subtle px-3 py-4 text-center text-[11px] text-text-muted">
                  No CRM-linked accounts yet. Click{" "}
                  <strong>Simulate CRM Deal Won</strong> above to demo live sync.
                </p>
              ) : (
                data.crmSync.linkedAccounts.slice(0, 4).map((acct) => (
                  <Link
                    key={acct.id}
                    href={`/accounts?highlight=${acct.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-2.5 py-2 text-xs hover:bg-surface-hover"
                  >
                    <span className="min-w-0 truncate font-medium text-text-primary">
                      {acct.displayName}
                    </span>
                    <Badge variant={badgeVariantForStatus(acct.kycStatus)}>
                      {acct.kycStatus.replace(/_/g, " ")}
                    </Badge>
                  </Link>
                ))
              )}
            </div>

            <div className="mt-3 flex shrink-0 items-center justify-between border-t border-border-subtle pt-3 text-xs">
              <Link
                href="/settings"
                className="font-medium text-accent-text hover:underline"
              >
                Manage Outbox & DLQ →
              </Link>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
