"use client";

import { ArrowRight, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import {
  cn,
  formatMinorUnits,
  formatRelativeTime,
  type OverviewData,
} from "@/lib/fintech-api";

type TriageTab = "all" | "approval" | "exception" | "kyb";

interface TriageEntry {
  id: string;
  kind: Exclude<TriageTab, "all">;
  title: string;
  subtitle: string;
  priority: "high" | "medium" | "low";
  badgeLabel: string;
  badgeVariant: BadgeVariant;
  href: string;
  updatedAtMs: number;
}

export function TriagePanel({
  approvals,
  exceptions,
  kybItems,
}: {
  approvals: OverviewData["pendingApprovals"];
  exceptions: OverviewData["reconciliation"]["openExceptions"];
  kybItems: OverviewData["kybReview"]["items"];
}) {
  const [filter, setFilter] = useState<TriageTab>("all");

  const entries = useMemo<TriageEntry[]>(() => {
    const out: TriageEntry[] = [];
    for (const a of approvals) {
      out.push({
        id: `apr-${a.id}`,
        kind: "approval",
        title: `${formatMinorUnits(a.amountMinor, a.currency, a.minorUnitExponent)} ${a.subjectType.replace(/_/g, " ")}`,
        subtitle: a.reason ?? "Dual-control checker review required",
        priority: "medium",
        badgeLabel: "Approval",
        badgeVariant: "warning",
        href: `/approvals?highlight=${a.id}`,
        updatedAtMs: a.createdAtMs,
      });
    }
    for (const e of exceptions) {
      out.push({
        id: `exc-${e.id}`,
        kind: "exception",
        title: `${e.level} · ${e.code}`,
        subtitle: `${e.entityType} ${e.entityId.slice(0, 8)}…`,
        priority: e.severity === "critical" || e.severity === "high" ? "high" : "medium",
        badgeLabel: e.severity,
        badgeVariant: "danger",
        href: `/reconciliation?exception=${e.id}`,
        updatedAtMs: e.lastDetectedAtMs,
      });
    }
    for (const k of kybItems) {
      if (k.status === "approved" || k.status === "rejected") continue;
      out.push({
        id: `kyb-${k.id}`,
        kind: "kyb",
        title: k.legalName,
        subtitle: `${k.countryCode} · ${k.tier}`,
        priority: k.status === "action_required" ? "high" : "low",
        badgeLabel: k.status.replace(/_/g, " "),
        badgeVariant: k.status === "action_required" ? "warning" : "accent",
        href: `/onboarding?application=${k.id}`,
        updatedAtMs: k.updatedAtMs,
      });
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [approvals, exceptions, kybItems]);

  const counts = useMemo(() => {
    let approval = 0;
    let exception = 0;
    let kyb = 0;
    for (const entry of entries) {
      if (entry.kind === "approval") approval += 1;
      else if (entry.kind === "exception") exception += 1;
      else kyb += 1;
    }
    return { all: entries.length, approval, exception, kyb };
  }, [entries]);

  const visible =
    filter === "all" ? entries : entries.filter((e) => e.kind === filter);

  return (
    <section
      data-testid="treasury-triage-panel"
      className="flex h-full min-h-0 flex-col rounded-xl border border-border-subtle bg-surface"
    >
      <div className="shrink-0 space-y-2.5 border-b border-border-subtle px-4 py-3.5 md:px-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-tight text-text-primary">
            Needs attention
          </h2>
          <Badge variant={counts.all > 0 ? "warning" : "success"}>
            {counts.all}
          </Badge>
        </div>

        <div className="flex flex-wrap gap-1">
          {(
            [
              { key: "all", label: "All", count: counts.all },
              { key: "approval", label: "Approvals", count: counts.approval },
              { key: "exception", label: "Exceptions", count: counts.exception },
              { key: "kyb", label: "KYB", count: counts.kyb },
            ] as const
          ).map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(tab.key)}
                className={cn(
                  "aa-chip min-h-8 cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium md:min-h-0",
                  active
                    ? "border-accent-primary/30 bg-accent-subtle text-accent-text"
                    : "border-transparent bg-muted text-text-secondary hover:text-text-primary",
                )}
              >
                {tab.label}
                {tab.count > 0 ? (
                  <span className="ml-1 opacity-75 tabular-nums">
                    {tab.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {visible.length === 0 ? (
          <div className="flex min-h-40 flex-col items-center justify-center px-4 py-8 text-center">
            <CheckCircle2 className="h-6 w-6 text-success-text" aria-hidden="true" />
            <p className="mt-2 text-xs font-medium text-text-primary">
              Queue is clear
            </p>
            <p className="mt-1 text-[11px] text-text-muted">
              Pending approvals, recon drift, and KYB reviews appear here live.
            </p>
          </div>
        ) : (
          <ul className="space-y-1">
            {visible.map((entry) => (
              <li key={entry.id}>
                <Link
                  href={entry.href}
                  className="flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-surface-hover"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-text-primary">
                        {entry.title}
                      </span>
                      <Badge variant={entry.badgeVariant} className="text-[10px]">
                        {entry.badgeLabel}
                      </Badge>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-text-muted">
                      {entry.subtitle} · {formatRelativeTime(entry.updatedAtMs)}
                    </p>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
