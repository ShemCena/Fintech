import { ArrowRight, BookOpen, ShieldCheck, UserCheck, Wallet } from "lucide-react";
import Link from "next/link";
import { StatusBadge } from "@/components/status-badge";

const KPI_CARDS = [
  {
    label: "Total Liquidity (USD)",
    value: "$275,000.00",
    sub: "Operating + Vendor Reserve",
    tone: "success" as const,
    delta: "Balanced",
  },
  {
    label: "EUR / GBP Wallets",
    value: "€100,000 · £75,000",
    sub: "2 active multi-currency pools",
    tone: "neutral" as const,
    delta: "ISO 4217",
  },
  {
    label: "Pending Approvals",
    value: "1",
    sub: "$15,000.00 awaiting checker",
    tone: "warning" as const,
    delta: "SoD Enforced",
  },
  {
    label: "Ledger Integrity",
    value: "0 Drift",
    sub: "All seals balanced (DEBIT=CREDIT)",
    tone: "success" as const,
    delta: "L1/L2 Clean",
  },
];

const RECENT_ITEMS = [
  {
    id: "tr_settled_vendor_topup",
    desc: "Vendor float top-up (internal)",
    amount: "$5,000.00",
    currency: "USD",
    status: "settled",
    updated: "Seeded snapshot",
  },
  {
    id: "tr_pending_supplier_q4",
    desc: "Q4 supplier payout (external)",
    amount: "$15,000.00",
    currency: "USD",
    status: "pending_approval",
    updated: "Maker ≠ Checker required",
  },
];

export default function TreasuryOverviewPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            Treasury Overview
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Double-entry ledger positions, approval queue, and CRM sync health.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/approvals"
            className="ft-press inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-3 text-xs font-medium text-text-primary hover:bg-surface-hover sm:min-h-9"
          >
            <UserCheck className="h-3.5 w-3.5 text-warning-text" />
            Review approvals
          </Link>
          <Link
            href="/transfers"
            className="ft-press inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-accent-primary px-3 text-xs font-medium text-accent-foreground hover:bg-accent-primary-hover sm:min-h-9"
          >
            New transfer
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {/* KPI Strip — Midday 4-card pattern, tabular-nums, staggered compositor entrance */}
      <section
        aria-label="Treasury KPIs"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {KPI_CARDS.map((card, idx) => (
          <div
            key={card.label}
            style={{ "--ft-stagger-idx": idx } as React.CSSProperties}
            className="ft-kpi-stagger ft-card-interactive rounded-xl border border-border-subtle bg-surface p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-text-secondary">
                {card.label}
              </span>
              <StatusBadge label={card.delta} tone={card.tone} />
            </div>
            <p className="mt-2 text-xl font-semibold tracking-tight text-text-primary tabular-nums">
              {card.value}
            </p>
            <p className="mt-1 text-[11px] text-text-muted">{card.sub}</p>
          </div>
        ))}
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="rounded-xl border border-border-subtle bg-surface lg:col-span-2">
          <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
            <h2 className="text-xs font-semibold text-text-primary">
              Recent Transfers & Holds
            </h2>
            <Link
              href="/transfers"
              className="text-xs font-medium text-accent-text hover:underline"
            >
              View all
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border-subtle text-[11px] font-medium text-text-secondary">
                  <th className="px-4 py-2.5">Transfer</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {RECENT_ITEMS.map((item) => (
                  <tr
                    key={item.id}
                    className="transition-colors hover:bg-surface-hover"
                  >
                    <td className="px-4 py-3">
                      <p className="font-medium text-text-primary">
                        {item.desc}
                      </p>
                      <p className="mt-0.5 font-mono text-[10px] text-text-muted">
                        {item.id} · {item.updated}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge label={item.status} />
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-text-primary tabular-nums">
                      {item.amount}{" "}
                      <span className="font-mono text-[10px] font-normal text-text-muted">
                        {item.currency}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="space-y-3 rounded-xl border border-border-subtle bg-surface p-4">
          <h2 className="text-xs font-semibold text-text-primary">
            Operations Shortcuts
          </h2>
          {[
            {
              href: "/accounts",
              title: "Accounts & Wallets",
              desc: "Multi-currency :available / :held pairs",
              icon: Wallet,
            },
            {
              href: "/ledger",
              title: "Double-Entry Ledger",
              desc: "Immutable journals & reversals",
              icon: BookOpen,
            },
            {
              href: "/onboarding",
              title: "KYB Onboarding",
              desc: "Mock provider verification queue",
              icon: ShieldCheck,
            },
          ].map((link) => {
            const Icon = link.icon;
            return (
              <Link
                key={link.href}
                href={link.href}
                className="ft-card-interactive flex items-center gap-3 rounded-lg border border-border-subtle bg-canvas p-3"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent-subtle text-accent-text">
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-text-primary">
                    {link.title}
                  </p>
                  <p className="truncate text-[11px] text-text-muted">
                    {link.desc}
                  </p>
                </div>
                <ArrowRight className="h-3.5 w-3.5 text-text-muted" />
              </Link>
            );
          })}
        </section>
      </div>
    </div>
  );
}
