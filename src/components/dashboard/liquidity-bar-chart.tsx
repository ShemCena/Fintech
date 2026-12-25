"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import {
  cn,
  formatMinorUnits,
  type OverviewData,
} from "@/lib/fintech-api";

type ChartMode = "available" | "held" | "total";

const MODE_OPTIONS: ReadonlyArray<{ value: ChartMode; label: string }> = [
  { value: "available", label: "Available" },
  { value: "held", label: "Held" },
  { value: "total", label: "Total" },
];

const BAR_COLORS = [
  "var(--chart-primary)",
  "var(--chart-stage-1)",
  "var(--chart-stage-2)",
  "var(--chart-stage-3)",
] as const;

function getWalletMetric(
  wallet: OverviewData["wallets"][number],
  mode: ChartMode,
): bigint {
  const avail = BigInt(wallet.availableMinor);
  const held = BigInt(wallet.heldMinor);
  if (mode === "held") return held;
  if (mode === "total") return avail + held;
  return avail;
}

export function LiquidityBarChart({
  wallets,
  currencyTotals,
}: {
  wallets: OverviewData["wallets"];
  currencyTotals: OverviewData["kpis"]["liquidityByCurrency"];
}) {
  const [mode, setMode] = useState<ChartMode>("available");

  const { maxVal, rows } = useMemo(() => {
    const computed = wallets.map((wallet) => ({
      wallet,
      value: getWalletMetric(wallet, mode),
    }));
    let max = 0n;
    for (const r of computed) {
      if (r.value > max) max = r.value;
    }
    return { maxVal: max, rows: computed };
  }, [mode, wallets]);

  const heading =
    mode === "available"
      ? "Available liquidity by wallet"
      : mode === "held"
        ? "Active holds by wallet"
        : "Total balance by wallet";

  return (
    <section
      data-testid="liquidity-bar-chart"
      className="flex h-full min-h-0 flex-col rounded-xl border border-border-subtle bg-surface"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-3.5 md:px-5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-text-primary">
            {heading}
          </h2>
          <p className="mt-0.5 text-[11px] text-text-muted tabular-nums">
            Live paired <span className="font-mono">:available</span> /{" "}
            <span className="font-mono">:held</span> ledger projections
          </p>
        </div>

        <div
          role="group"
          aria-label="Liquidity metric"
          className="inline-flex shrink-0 rounded-lg border border-border-subtle bg-muted p-0.5"
        >
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(opt.value)}
                className={cn(
                  "aa-chip min-h-8 cursor-pointer rounded-md px-2.5 text-xs font-medium md:min-h-0 md:py-1",
                  active
                    ? "bg-surface text-text-primary"
                    : "text-text-secondary hover:text-text-primary",
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 md:px-5">
        {rows.length === 0 ? (
          <div className="flex min-h-40 flex-col items-center justify-center rounded-lg border border-dashed border-border-subtle px-4 py-8 text-center">
            <p className="text-xs font-medium text-text-primary">
              No wallets provisioned yet
            </p>
            <p className="mt-1 text-[11px] text-text-muted">
              Create a business account or simulate a CRM Closed-Won deal.
            </p>
            <Link
              href="/accounts"
              className="mt-3 text-xs font-medium text-accent-text hover:underline"
            >
              Go to Accounts
            </Link>
          </div>
        ) : (
          rows.map(({ wallet, value }, idx) => {
            const scale =
              maxVal > 0n ? Number((value * 1000n) / maxVal) / 1000 : 0;
            const color = BAR_COLORS[idx % BAR_COLORS.length]!;
            return (
              <Link
                key={wallet.id}
                href={`/accounts?highlight=${wallet.fintechAccountId}`}
                className="block rounded-lg px-2 py-1.5 transition-colors hover:bg-surface-hover"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-text-primary">
                      {wallet.accountName}
                    </span>
                    <Badge variant="neutral" className="font-mono text-[10px]">
                      {wallet.currency}
                    </Badge>
                  </div>
                  <span className="shrink-0 font-semibold text-text-primary tabular-nums">
                    {formatMinorUnits(
                      value,
                      wallet.currency,
                      wallet.minorUnitExponent,
                    )}
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--chart-track)]">
                  <div
                    className="aa-bar-fill h-full rounded-full"
                    style={{
                      backgroundColor: color,
                      transform: `scaleX(${Math.max(scale, value > 0n ? 0.02 : 0)})`,
                    }}
                  />
                </div>
              </Link>
            );
          })
        )}
      </div>

      {currencyTotals.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border-subtle bg-muted px-4 py-2.5 text-[11px] text-text-secondary md:px-5">
          <span className="font-semibold uppercase tracking-[0.06em] text-text-muted">
            Totals
          </span>
          {currencyTotals.map((t) => (
            <span key={t.currency} className="tabular-nums">
              <span className="font-mono text-text-muted">{t.currency}:</span>{" "}
              <strong className="text-text-primary">
                {formatMinorUnits(
                  mode === "held"
                    ? t.heldMinor
                    : mode === "total"
                      ? t.totalMinor
                      : t.availableMinor,
                  t.currency,
                  t.minorUnitExponent,
                )}
              </strong>
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}
