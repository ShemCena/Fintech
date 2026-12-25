"use client";

import {
  ArrowLeftRight,
  BookOpen,
  Building2,
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  Scale,
  Settings,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  badge?: number;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/accounts", label: "Accounts", icon: Building2 },
  { href: "/ledger", label: "Ledger", icon: BookOpen },
  { href: "/transfers", label: "Transfers", icon: ArrowLeftRight },
  { href: "/approvals", label: "Approvals", icon: UserCheck },
  { href: "/onboarding", label: "KYB", icon: ShieldCheck },
  { href: "/reconciliation", label: "Reconciliation", icon: Scale },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar({
  collapsed,
  onToggleCollapse,
  pendingApprovalsCount = 0,
  onNavigate,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  pendingApprovalsCount?: number;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();

  // Strictly NO sign-out button inside the sidebar (FD-006 / D-008).
  return (
    <aside
      aria-label="Primary navigation"
      className={`flex h-full shrink-0 flex-col border-r border-border-subtle bg-surface transition-transform ${
        collapsed ? "w-16" : "w-60"
      }`}
    >
      <div className="flex h-14 items-center justify-between border-b border-border-subtle px-3.5">
        <Link
          href="/"
          onClick={onNavigate}
          className="flex min-w-0 items-center gap-2.5"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-primary text-xs font-bold text-accent-foreground">
            FT
          </span>
          {!collapsed ? (
            <span className="truncate text-sm font-semibold tracking-tight text-text-primary">
              AutoApply Fintech
            </span>
          ) : null}
        </Link>
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="ft-press hidden h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary lg:inline-flex"
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);
          const showBadge =
            item.href === "/approvals" && pendingApprovalsCount > 0;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              title={collapsed ? item.label : undefined}
              className={`ft-press flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 text-xs font-medium lg:min-h-9 ${
                active
                  ? "bg-accent-subtle text-accent-text"
                  : "text-text-secondary hover:bg-surface-hover hover:text-text-primary"
              } ${collapsed ? "justify-center" : ""}`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {!collapsed ? (
                <>
                  <span className="truncate">{item.label}</span>
                  {showBadge ? (
                    <span className="ml-auto rounded-full bg-warning-bg px-1.5 py-0.5 text-[10px] font-semibold text-warning-text tabular-nums">
                      {pendingApprovalsCount}
                    </span>
                  ) : null}
                </>
              ) : null}
            </Link>
          );
        })}
      </nav>

      {!collapsed ? (
        <div className="border-t border-border-subtle px-3.5 py-2.5 text-[11px] text-text-muted">
          <span className="font-mono">SANDBOX · F0–F3</span>
        </div>
      ) : null}
    </aside>
  );
}
