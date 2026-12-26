"use client";

import {
  ArrowLeftRight,
  BookOpen,
  Building2,
  LayoutDashboard,
  Loader2,
  Scale,
  Search,
  Settings,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cn,
  fetchJson,
  formatMinorUnits,
  useWorkspace,
} from "@/lib/fintech-api";

interface SearchResultPayload {
  accounts: Array<{
    id: string;
    displayName: string;
    status: string;
    href: string;
  }>;
  wallets: Array<{
    id: string;
    currency: string;
    status: string;
    href: string;
  }>;
  transfers: Array<{
    id: string;
    kind: string;
    status: string;
    amountMinor: string;
    currency: string;
    memo: string | null;
    href: string;
  }>;
  journals: Array<{
    id: string;
    journalType: string;
    currency: string;
    description: string;
    href: string;
  }>;
  kyb: Array<{
    id: string;
    legalName: string;
    status: string;
    href: string;
  }>;
}

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  href: string;
  icon: typeof LayoutDashboard;
}

const STATIC_PAGES: readonly PaletteAction[] = [
  { id: "nav-ov", group: "Navigate", label: "Treasury Overview", href: "/", icon: LayoutDashboard },
  { id: "nav-tr", group: "Navigate", label: "Transfers & Payouts", href: "/transfers", icon: ArrowLeftRight },
  { id: "nav-ap", group: "Navigate", label: "Maker-Checker Approvals", href: "/approvals", icon: UserCheck },
  { id: "nav-ac", group: "Navigate", label: "Accounts & Wallets", href: "/accounts", icon: Building2 },
  { id: "nav-lg", group: "Navigate", label: "Double-Entry Ledger", href: "/ledger", icon: BookOpen },
  { id: "nav-kb", group: "Navigate", label: "KYB Onboarding", href: "/onboarding", icon: ShieldCheck },
  { id: "nav-rc", group: "Navigate", label: "Reconciliation", href: "/reconciliation", icon: Scale },
  { id: "nav-st", group: "Navigate", label: "Settings & Limits", href: "/settings", icon: Settings },
];

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { tenantId } = useWorkspace();
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchResultPayload | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetchJson<{ data: SearchResultPayload }>(
          `/api/workspaces/${tenantId}/search?q=${encodeURIComponent(trimmed)}`,
        );
        if (!cancelled) {
          setResults(res.data);
        }
      } catch {
        if (!cancelled) setResults(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, tenantId]);

  const items = useMemo<PaletteAction[]>(() => {
    const out: PaletteAction[] = [];
    const needle = query.trim().toLowerCase();

    if (results) {
      for (const a of results.accounts) {
        out.push({
          id: `acc-${a.id}`,
          group: "Accounts",
          label: a.displayName,
          subtitle: a.status,
          href: a.href,
          icon: Building2,
        });
      }
      for (const w of results.wallets) {
        out.push({
          id: `wal-${w.id}`,
          group: "Wallets",
          label: `${w.currency} Wallet`,
          subtitle: `${w.id.slice(0, 8)} · ${w.status}`,
          href: w.href,
          icon: Building2,
        });
      }
      for (const t of results.transfers) {
        out.push({
          id: `tr-${t.id}`,
          group: "Transfers",
          label: t.memo || `${t.kind} transfer`,
          subtitle: `${formatMinorUnits(t.amountMinor, t.currency)} · ${t.status}`,
          href: t.href,
          icon: ArrowLeftRight,
        });
      }
      for (const j of results.journals) {
        out.push({
          id: `jrn-${j.id}`,
          group: "Journals",
          label: j.description,
          subtitle: j.journalType,
          href: j.href,
          icon: BookOpen,
        });
      }
      for (const k of results.kyb) {
        out.push({
          id: `kyb-${k.id}`,
          group: "KYB Cases",
          label: k.legalName,
          subtitle: k.status,
          href: k.href,
          icon: ShieldCheck,
        });
      }
    }

    for (const page of STATIC_PAGES) {
      if (!needle || page.label.toLowerCase().includes(needle)) {
        out.push(page);
      }
    }
    return out;
  }, [query, results]);

  const clampedIdx = items.length > 0 ? Math.min(activeIdx, items.length - 1) : 0;

  const selectItem = (item: PaletteAction) => {
    setQuery("");
    setResults(null);
    onOpenChange(false);
    router.push(item.href);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setQuery("");
          setResults(null);
          setActiveIdx(0);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent hideClose className="max-w-lg overflow-hidden p-0" testId="command-palette">
        <DialogTitle className="sr-only">Command search</DialogTitle>
        <DialogDescription className="sr-only">
          Search accounts, transfers, journals, KYB applications, or navigate pages.
        </DialogDescription>

        <div className="flex items-center gap-2 border-b border-border-subtle px-3.5">
          {loading ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-text-muted" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-text-muted" />
          )}
          <input
            type="text"
            value={query}
            onChange={(e) => {
              const nextVal = e.target.value;
              setQuery(nextVal);
              setActiveIdx(0);
              if (nextVal.trim().length < 2) {
                setResults(null);
                setLoading(false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) =>
                  items.length ? (i - 1 + items.length) % items.length : 0,
                );
              } else if (e.key === "Enter" && items[clampedIdx]) {
                e.preventDefault();
                selectItem(items[clampedIdx]!);
              }
            }}
            placeholder="Search accounts, transfers, journals, or jump…"
            className="h-11 w-full bg-transparent text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
          />
          <kbd className="rounded border border-border-subtle bg-muted px-1.5 py-0.5 font-sans text-[10px] font-medium text-text-muted tabular-nums">
            Esc
          </kbd>
        </div>

        <div className="max-h-96 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <p className="py-8 text-center text-xs text-text-muted">
              No matching records or pages.
            </p>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const prevGroup = items[idx - 1]?.group;
              return (
                <div key={item.id}>
                  {item.group !== prevGroup ? (
                    <p className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-text-muted">
                      {item.group}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => selectItem(item)}
                    className={cn(
                      "aa-press flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors md:min-h-0",
                      idx === clampedIdx
                        ? "bg-muted text-text-primary"
                        : "text-text-secondary hover:bg-muted",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-accent-text" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.subtitle ? (
                      <span className="shrink-0 text-[10px] text-text-muted tabular-nums">
                        {item.subtitle}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
