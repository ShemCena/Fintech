"use client";

import { useState, type ReactNode } from "react";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

export function AppShell({
  workspaceName,
  userLabel,
  userRole,
  pendingApprovalsCount = 0,
  children,
}: {
  workspaceName: string;
  userLabel: string;
  userRole: string;
  pendingApprovalsCount?: number;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="flex min-h-screen w-full bg-canvas text-text-primary">
      <div className="hidden lg:sticky lg:top-0 lg:block lg:h-screen">
        <Sidebar
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((v) => !v)}
          pendingApprovalsCount={pendingApprovalsCount}
        />
      </div>

      {mobileOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileOpen(false)}
            className="fixed inset-0 bg-overlay-backdrop"
          />
          <div className="ft-sheet relative z-50 h-full" data-state="open">
            <Sidebar
              collapsed={false}
              onToggleCollapse={() => setMobileOpen(false)}
              pendingApprovalsCount={pendingApprovalsCount}
              onNavigate={() => setMobileOpen(false)}
            />
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          workspaceName={workspaceName}
          userLabel={userLabel}
          userRole={userRole}
          onOpenMobileNav={() => setMobileOpen(true)}
        />
        <main className="w-full flex-1 px-4 py-5 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
