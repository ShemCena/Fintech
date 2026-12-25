"use client";

import {
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  Building2,
  Check,
  ChevronDown,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Scale,
  Search,
  ShieldCheck,
  Sun,
  UserCheck,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/lib/fintech-api";

function getBreadcrumbs(pathname: string): Array<{ label: string; href?: string }> {
  if (pathname === "/") return [{ label: "Overview" }];
  if (pathname.startsWith("/transfers")) return [{ label: "Transfers" }];
  if (pathname.startsWith("/approvals")) return [{ label: "Approvals" }];
  if (pathname.startsWith("/accounts")) return [{ label: "Accounts" }];
  if (pathname.startsWith("/ledger")) return [{ label: "Ledger" }];
  if (pathname.startsWith("/onboarding")) return [{ label: "KYB Onboarding" }];
  if (pathname.startsWith("/reconciliation")) return [{ label: "Reconciliation" }];
  if (pathname.startsWith("/settings")) {
    return [{ label: "Settings", href: "/settings" }, { label: "Governance" }];
  }
  return [{ label: pathname.replace("/", "") || "Overview" }];
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase() || "FT";
}

export function TopBar({
  collapsed,
  onToggleCollapse,
  onOpenMobileMenu,
  onOpenCommandPalette,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  onOpenMobileMenu: () => void;
  onOpenCommandPalette: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const {
    user,
    workspaces,
    activeWorkspace,
    counts,
    crmAppUrl,
    switchWorkspace,
    switchingTenantId,
  } = useWorkspace();
  const [signingOut, setSigningOut] = useState(false);

  const breadcrumbs = getBreadcrumbs(pathname);
  const attentionCount =
    counts.pendingApprovalsCount + counts.openExceptionsCount;

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await fetch("/api/auth/sign-out", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
    }
  };

  return (
    <header
      data-testid="top-bar"
      className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface/95 px-3 backdrop-blur-[4px] md:px-5"
    >
      {/* Left: Mobile Trigger + Collapse Toggle + Breadcrumbs */}
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="md:hidden"
        >
          <Menu className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="hidden md:inline-flex"
        >
          {collapsed ? (
            <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
          ) : (
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          )}
        </Button>

        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 items-center gap-1.5 text-xs"
        >
          {breadcrumbs.map((crumb, idx) => (
            <span key={crumb.label} className="flex min-w-0 items-center gap-1.5">
              {idx > 0 ? (
                <span className="text-text-muted" aria-hidden="true">
                  /
                </span>
              ) : null}
              {crumb.href ? (
                <Link
                  href={crumb.href}
                  className="truncate text-text-secondary hover:text-text-primary"
                >
                  {crumb.label}
                </Link>
              ) : (
                <span className="truncate font-semibold text-text-primary">
                  {crumb.label}
                </span>
              )}
            </span>
          ))}
        </nav>
      </div>

      {/* Right: ⌘K Search, + New, Workspace/Role Pill, Attention Bell, Open CRM, Theme, User Menu */}
      <div className="flex shrink-0 items-center gap-1.5 md:gap-2">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label="Open command search"
          className="aa-press inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-2.5 text-xs text-text-muted hover:border-border-strong hover:text-text-primary md:h-8"
        >
          <Search className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden lg:inline">Search…</span>
          <kbd className="hidden rounded border border-border-subtle bg-muted px-1 py-0.5 font-mono text-[10px] md:inline">
            ⌘K
          </kbd>
        </button>

        {/* + New Quick Menu */}
        <DropdownMenu className="hidden sm:inline-block">
          <DropdownMenuTrigger
            ariaLabel="Create new record"
            className="aa-press inline-flex h-8 items-center gap-1 rounded-lg bg-accent-primary px-2.5 text-xs font-medium text-accent-foreground hover:bg-accent-primary-hover"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden lg:inline">New</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel>Quick create</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => router.push("/transfers?new=1")}>
              <ArrowLeftRight className="h-3.5 w-3.5 text-accent-text" />
              New Transfer
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => router.push("/accounts?new=1")}>
              <Building2 className="h-3.5 w-3.5 text-text-secondary" />
              New Account
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => router.push("/onboarding?new=1")}>
              <ShieldCheck className="h-3.5 w-3.5 text-text-secondary" />
              New KYB Case
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Workspace / Role Pill */}
        <DropdownMenu className="hidden xl:inline-block">
          <DropdownMenuTrigger
            ariaLabel="Active workspace"
            className="aa-press inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-subtle bg-canvas px-2.5 text-xs hover:border-border-strong"
          >
            <span className="max-w-[130px] truncate font-medium text-text-primary">
              {activeWorkspace.name}
            </span>
            <Badge variant="accent" className="font-mono text-[10px]">
              {activeWorkspace.role}
            </Badge>
            <ChevronDown className="h-3 w-3 text-text-muted" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {workspaces.map((ws) => (
              <DropdownMenuItem
                key={ws.tenantId}
                disabled={Boolean(switchingTenantId)}
                onSelect={() => {
                  void switchWorkspace(ws.tenantId);
                }}
              >
                <span className="min-w-0 flex-1 truncate">{ws.name}</span>
                {ws.tenantId === activeWorkspace.tenantId ? (
                  <Check className="h-3.5 w-3.5 text-accent-text" />
                ) : (
                  <span className="font-mono text-[10px] text-text-muted">
                    {ws.role}
                  </span>
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Attention Bell Popover */}
        <DropdownMenu>
          <DropdownMenuTrigger
            ariaLabel={`Attention items (${attentionCount})`}
            className="aa-press relative inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border-subtle bg-canvas text-text-secondary hover:border-border-strong hover:text-text-primary md:h-8 md:w-8"
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            {attentionCount > 0 ? (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger-solid px-1 text-[10px] font-semibold text-danger-foreground tabular-nums">
                {attentionCount > 9 ? "9+" : attentionCount}
              </span>
            ) : null}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>
              Needs attention ({attentionCount})
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => router.push("/approvals")}>
              <UserCheck className="h-4 w-4 text-warning-text" />
              <span className="flex-1">Pending approvals</span>
              <Badge variant={counts.pendingApprovalsCount > 0 ? "warning" : "neutral"}>
                {counts.pendingApprovalsCount}
              </Badge>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => router.push("/reconciliation")}>
              <Scale className="h-4 w-4 text-danger-text" />
              <span className="flex-1">Open recon exceptions</span>
              <Badge variant={counts.openExceptionsCount > 0 ? "danger" : "neutral"}>
                {counts.openExceptionsCount}
              </Badge>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Open CRM cross-app link */}
        <a
          href={crmAppUrl}
          target="_blank"
          rel="noopener noreferrer"
          title="Open AutoApply CRM"
          className="aa-press hidden h-8 items-center gap-1 rounded-lg border border-border-subtle bg-canvas px-2 text-[11px] font-medium text-text-secondary hover:border-border-strong hover:text-text-primary lg:inline-flex"
        >
          <span>CRM</span>
          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
        </a>

        {/* Theme Toggle */}
        <Button
          variant="secondary"
          size="icon"
          onClick={() =>
            setTheme(resolvedTheme === "dark" ? "light" : "dark")
          }
          aria-label={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} mode`}
        >
          {resolvedTheme === "dark" ? (
            <Sun className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4" aria-hidden="true" />
          )}
        </Button>

        {/* User Account / Sign-Out Menu (Strictly top-right) */}
        <DropdownMenu>
          <DropdownMenuTrigger
            ariaLabel="Account menu"
            className="aa-press inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-subtle bg-muted text-xs font-semibold text-text-primary hover:border-border-strong md:h-8 md:w-8"
          >
            {getInitials(user.name)}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>
              <p className="truncate font-semibold text-text-primary">
                {user.name}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-text-muted">
                {activeWorkspace.role} · MFA{" "}
                {user.twoFactorEnabled ? "enabled" : "optional"}
              </p>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => router.push("/settings")}>
              Governance & Settings
            </DropdownMenuItem>
            <DropdownMenuItem
              destructive
              disabled={signingOut}
              onSelect={() => {
                void handleSignOut();
              }}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              {signingOut ? "Signing out…" : "Sign out"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
