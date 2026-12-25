import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { ToastProvider } from "@/components/toast-region";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <AppShell
        workspaceName="Acme Treasury"
        userLabel="owner@acme.test"
        userRole="OWNER"
        pendingApprovalsCount={1}
      >
        {children}
      </AppShell>
    </ToastProvider>
  );
}
