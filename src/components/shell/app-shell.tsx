"use client";

import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { CommandPalette } from "@/components/shell/command-palette";
import { SidebarRail } from "@/components/shell/sidebar-rail";
import { TopBar } from "@/components/shell/top-bar";
import { ToastProvider } from "@/components/ui/toast";
import {
  cn,
  WorkspaceProvider,
  type LiveBadgeCounts,
  type ShellUser,
  type ShellWorkspace,
} from "@/lib/fintech-api";

const RAIL_STORAGE_KEY = "fintech-rail-collapsed";
const RAIL_EVENT = "fintech-rail-change";

function readRailCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(RAIL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribeRailCollapsed(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(RAIL_EVENT, callback);
  return () => window.removeEventListener(RAIL_EVENT, callback);
}

export function AppShell({
  user,
  workspaces,
  activeWorkspace,
  initialCounts,
  crmAppUrl,
  children,
}: {
  user: ShellUser;
  workspaces: ShellWorkspace[];
  activeWorkspace: ShellWorkspace;
  initialCounts: LiveBadgeCounts;
  crmAppUrl: string;
  children: ReactNode;
}) {
  const collapsed = useSyncExternalStore(
    subscribeRailCollapsed,
    readRailCollapsed,
    () => false,
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  const handleToggleCollapse = useCallback(() => {
    const next = !readRailCollapsed();
    try {
      window.localStorage.setItem(RAIL_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage quota errors.
    }
    window.dispatchEvent(new Event(RAIL_EVENT));
  }, []);

  return (
    <WorkspaceProvider
      initialUser={user}
      initialWorkspaces={workspaces}
      initialActiveWorkspace={activeWorkspace}
      initialCounts={initialCounts}
      crmAppUrl={crmAppUrl}
    >
      <ToastProvider>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:rounded-lg focus:bg-accent-primary focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-accent-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-focus-ring"
        >
          Skip to content
        </a>
        <div className="flex min-h-screen w-full overflow-x-clip bg-canvas text-text-primary">
          <SidebarRail
            collapsed={collapsed}
            mobileOpen={mobileOpen}
            onMobileOpenChange={setMobileOpen}
          />

          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col",
              collapsed ? "md:pl-16" : "md:pl-[240px]",
            )}
          >
            <TopBar
              collapsed={collapsed}
              onToggleCollapse={handleToggleCollapse}
              onOpenMobileMenu={() => setMobileOpen(true)}
              onOpenCommandPalette={() => setCommandOpen(true)}
            />
            <main
              id="main-content"
              tabIndex={-1}
              className="min-w-0 flex-1 bg-canvas p-4 focus:outline-none md:p-6"
            >
              {children}
            </main>
          </div>
        </div>

        <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
      </ToastProvider>
    </WorkspaceProvider>
  );
}
