"use client";

import { ArrowUpRight, Info } from "lucide-react";
import Link from "next/link";
import { useState, type CSSProperties } from "react";
import {
  SparklineSvg,
  type SparklineTone,
} from "@/components/dashboard/sparkline-svg";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { cn } from "@/lib/fintech-api";

export interface KpiCardItem {
  id: string;
  label: string;
  value: string;
  sublabel: string;
  formula: string;
  pillText: string;
  pillVariant: BadgeVariant;
  sparkline?: ReadonlyArray<number | null>;
  sparklineTone?: SparklineTone;
  href?: string;
}

function KpiInfoButton({ label, formula }: { label: string; formula: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={`How ${label} is calculated`}
        aria-expanded={open}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-text-muted hover:bg-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {open ? (
        <div
          role="tooltip"
          className="absolute top-full right-0 z-20 mt-1.5 w-56 rounded-lg border border-border-subtle bg-elevated p-2.5 text-left text-[11px] leading-4 text-text-secondary"
        >
          <p className="font-semibold text-text-primary">{label}</p>
          <p className="mt-1">{formula}</p>
        </div>
      ) : null}
    </div>
  );
}

export function KpiStrip({ items }: { items: readonly KpiCardItem[] }) {
  return (
    <section
      aria-label="Key metrics"
      className={cn(
        "grid grid-cols-1 gap-3 sm:grid-cols-2",
        items.length >= 4 ? "xl:grid-cols-4" : "xl:grid-cols-3",
      )}
    >
      {items.map((item, idx) => {
        const inner = (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-text-secondary">
                {item.label}
              </span>
              <KpiInfoButton label={item.label} formula={item.formula} />
            </div>

            <div className="mt-2.5 flex items-end justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="whitespace-nowrap text-xl font-semibold tracking-tight text-text-primary tabular-nums">
                  {item.value}
                </p>
                <div className="mt-1.5 flex flex-nowrap items-center gap-1.5 overflow-hidden">
                  <Badge variant={item.pillVariant} className="shrink-0">
                    {item.pillText}
                  </Badge>
                  <span className="truncate text-[11px] text-text-muted">
                    {item.sublabel}
                  </span>
                </div>
              </div>
              {item.sparkline ? (
                <SparklineSvg
                  data={item.sparkline}
                  tone={item.sparklineTone ?? "accent"}
                  className="hidden h-8 w-16 shrink-0 2xl:block"
                />
              ) : null}
            </div>

            {item.href ? (
              <ArrowUpRight
                className="absolute right-3 bottom-3 h-3.5 w-3.5 text-text-muted opacity-0 transition-opacity group-hover:opacity-100"
                aria-hidden="true"
              />
            ) : null}
          </>
        );

        const cardClass =
          "aa-kpi-stagger aa-card-interactive group relative block rounded-xl border border-border-subtle bg-surface p-5";

        return item.href ? (
          <Link
            key={item.id}
            href={item.href}
            style={{ "--aa-stagger-idx": idx } as CSSProperties}
            className={cardClass}
          >
            {inner}
          </Link>
        ) : (
          <div
            key={item.id}
            style={{ "--aa-stagger-idx": idx } as CSSProperties}
            className={cardClass}
          >
            {inner}
          </div>
        );
      })}
    </section>
  );
}
