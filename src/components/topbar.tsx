"use client";

import { LogOut, Menu, Moon, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTheme } from "./theme-provider";

export function Topbar({
  workspaceName,
  userLabel,
  userRole,
  onOpenMobileNav,
}: {
  workspaceName: string;
  userLabel: string;
  userRole: string;
  onOpenMobileNav: () => void;
}) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await fetch("/api/auth/sign-out", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
    }
  };

  const toggleTheme = () => {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  };

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface/95 px-4 backdrop-blur-[4px]">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="Open navigation menu"
          className="ft-press inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border-subtle bg-canvas text-text-secondary lg:hidden"
        >
          <Menu className="h-4 w-4" />
        </button>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-text-primary">
            {workspaceName}
          </p>
          <p className="text-[11px] text-text-muted">Treasury Workspace</p>
        </div>
      </div>

      {/* Account, theme toggle, and sign-out strictly top-right (FD-006 / D-008) */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} mode`}
          className="ft-press inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-border-subtle bg-canvas text-text-secondary hover:bg-surface-hover hover:text-text-primary"
        >
          {resolvedTheme === "dark" ? (
            <Sun className="h-4 w-4" />
          ) : (
            <Moon className="h-4 w-4" />
          )}
        </button>

        <div className="hidden items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs sm:flex">
          <span className="max-w-[140px] truncate font-medium text-text-primary">
            {userLabel}
          </span>
          <span className="rounded bg-accent-subtle px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-text">
            {userRole}
          </span>
        </div>

        <button
          type="button"
          disabled={signingOut}
          onClick={handleSignOut}
          className="ft-press inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border-subtle bg-canvas px-2.5 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-60"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Sign out</span>
        </button>
      </div>
    </header>
  );
}
