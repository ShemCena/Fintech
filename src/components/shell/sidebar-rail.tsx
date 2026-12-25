"use client";

import {
  ArrowLeftRight,
  ArrowUpRight,
  BookOpen,
  Building2,
  Check,
  ChevronsUpDown,
  LayoutDashboard,
  Scale,
  Settings,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn, useWorkspace } from "@/lib/fintech-api";

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  exact?: boolean;
  badgeKey?: "pendingApprovalsCount" | "openExceptionsCount";
}

interface NavSection {
  id: string;
  label: string;
  items: readonly NavItem[];
}

// 3 groups locked per Wave B brief (#46); strictly ZERO sign-out button inside rail.
const NAV_SECTIONS: readonly NavSection[] = [
  {
    id: "treasury",
    label: "TREASURY",
    items: [
      { href: "/", label: "Overview", icon: LayoutDashboard, exact: true },
      { href: "/transfers", label: "Transfers", icon: ArrowLeftRight },
      {
        href: "/approvals",
        label: "Approvals",
        icon: UserCheck,
        badgeKey: "pendingApprovalsCount",
      },
    ],
  },
  {
    id: "accounts",
    label: "ACCOUNTS",
    items: [
      { href: "/accounts", label: "Accounts", icon: Building2 },
      { href: "/ledger", label: "Ledger", icon: BookOpen },
      { href: "/onboarding", label: "KYB", icon: ShieldCheck },
    ],
  },
  {
    id: "governance",
    label: "GOVERNANCE",
    items: [
      {
        href: "/reconciliation",
        label: "Reconciliation",
        icon: Scale,
        badgeKey: "openExceptionsCount",
      },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

function isNavActive(pathname: string, item: NavItem): boolean {
  if (item.exact) {
    return pathname === item.href;
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

function RailBody({
  collapsed,
  onNavigate,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const {
    workspaces,
    activeWorkspace,
    counts,
    crmAppUrl,
    switchingTenantId,
    switchWorkspace,
  } = useWorkspace();

  return (
    <div className="flex h-full flex-col bg-surface">
      {/* Brand Header */}
      <div className="flex h-14 shrink-0 items-center border-b border-border-subtle px-3.5">
        <Link
          href="/"
          onClick={onNavigate}
          className={cn(
            "flex min-w-0 items-center gap-2.5",
            collapsed && "w-full justify-center",
          )}
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-primary text-[11px] font-bold tracking-tight text-accent-foreground">
            FT
          </span>
          {!collapsed ? (
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold leading-tight tracking-tight text-text-primary">
                AutoApply
              </p>
              <p className="truncate text-[10px] font-medium uppercase tracking-[0.06em] text-text-muted">
                Fintech Treasury
              </p>
            </div>
          ) : null}
        </Link>
      </div>

      {/* Grouped Navigation */}
      <nav
        aria-label="Primary navigation"
        className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4"
      >
        {NAV_SECTIONS.map((section) => (
          <div key={section.id} className="space-y-1">
            {!collapsed ? (
              <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-text-muted">
                {section.label}
              </p>
            ) : null}
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = isNavActive(pathname, item);
              const badgeCount = item.badgeKey ? counts[item.badgeKey] : 0;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  title={collapsed ? item.label : undefined}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "aa-press flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 text-xs font-medium md:min-h-8",
                    active
                      ? "bg-accent-subtle text-accent-text"
                      : "text-text-secondary hover:bg-surface-hover hover:text-text-primary",
                    collapsed && "justify-center px-0",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {!collapsed ? (
                    <>
                      <span className="truncate">{item.label}</span>
                      {badgeCount > 0 ? (
                        <span
                          className={cn(
                            "ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums",
                            item.badgeKey === "openExceptionsCount"
                              ? "bg-danger-bg text-danger-text"
                              : "bg-warning-bg text-warning-text",
                          )}
                        >
                          {badgeCount}
                        </span>
                      ) : null}
                    </>
                  ) : null}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Footer: Workspace Switcher + Cross-App Link (ZERO Sign-Out inside rail) */}
      <div className="shrink-0 space-y-2 border-t border-border-subtle p-2.5">
        {!collapsed ? (
          <a
            href={crmAppUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="aa-press flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 text-[11px] font-medium text-text-secondary hover:border-border-strong hover:text-text-primary"
          >
            <span>Open CRM</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        ) : null}

        <DropdownMenu className="w-full">
          <DropdownMenuTrigger
            title={activeWorkspace.name}
            ariaLabel="Switch workspace"
            className={cn(
              "aa-press flex w-full items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-2 py-1.5 text-left hover:border-border-strong",
              collapsed && "justify-center px-0",
            )}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-muted font-mono text-[10px] font-semibold text-text-primary">
              {activeWorkspace.name.slice(0, 2).toUpperCase()}
            </span>
            {!collapsed ? (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11px] font-semibold text-text-primary">
                    {activeWorkspace.name}
                  </span>
                  <span className="block font-mono text-[10px] text-text-muted">
                    {activeWorkspace.role}
                  </span>
                </span>
                <ChevronsUpDown
                  className="h-3.5 w-3.5 shrink-0 text-text-muted"
                  aria-hidden="true"
                />
              </>
            ) : null}
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuLabel>Switch treasury workspace</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {workspaces.map((ws) => {
              const isCurrent = ws.tenantId === activeWorkspace.tenantId;
              return (
                <DropdownMenuItem
                  key={ws.tenantId}
                  disabled={Boolean(switchingTenantId)}
                  onSelect={() => {
                    void switchWorkspace(ws.tenantId);
                    onNavigate?.();
                  }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{ws.name}</span>
                    <span className="block font-mono text-[10px] text-text-muted">
                      {ws.role} · {ws.defaultCurrency}
                    </span>
                  </span>
                  {isCurrent ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-accent-text" />
                  ) : null}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function SidebarRail({
  collapsed,
  mobileOpen,
  onMobileOpenChange,
}: {
  collapsed: boolean;
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <aside
        data-testid="sidebar-rail"
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden border-r border-border-subtle bg-surface md:block",
          collapsed ? "w-16" : "w-[240px]",
        )}
      >
        <RailBody collapsed={collapsed} />
      </aside>

      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent side="left" hideClose className="p-0">
          <SheetTitle className="sr-only">Navigation menu</SheetTitle>
          <SheetDescription className="sr-only">
            Switch between treasury sections and workspaces.
          </SheetDescription>
          <RailBody
            collapsed={false}
            onNavigate={() => onMobileOpenChange(false)}
          />
        </SheetContent>
      </Sheet>
    </>
  );
}
