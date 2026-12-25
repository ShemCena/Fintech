import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { getBatchPort } from "@/db";
import type { ShellWorkspace } from "@/lib/fintech-api";
import { requireSession } from "@/modules/auth-rbac";
import { getEnv } from "@/modules/core-runtime";

const ACTIVE_TENANT_COOKIE = "ft_active_tenant";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const reqHeaders = await headers();
  let session;
  try {
    session = await requireSession({ headers: reqHeaders });
  } catch {
    redirect("/login");
  }

  const batch = getBatchPort();
  const rows = await batch.queryAll<{
    tenant_id: string;
    slug: string;
    name: string;
    role: string;
    default_currency: string;
    crm_tenant_id: string | null;
  }>(
    `SELECT t."id" AS "tenant_id", t."slug", t."name", m."role",
            t."default_currency", t."crm_tenant_id"
     FROM "memberships" m
     INNER JOIN "tenants" t ON t."id" = m."tenant_id"
     WHERE m."user_id" = ? AND m."status" = 'active' AND t."status" = 'active'
     ORDER BY t."name" ASC`,
    [session.userId],
  );

  if (rows.length === 0) {
    redirect("/login");
  }

  const workspaces: ShellWorkspace[] = rows.map((r) => ({
    tenantId: r.tenant_id,
    slug: r.slug,
    name: r.name,
    role: r.role,
    defaultCurrency: r.default_currency,
    crmTenantId: r.crm_tenant_id,
  }));

  const cookieStore = await cookies();
  const cookieTenant = cookieStore.get(ACTIVE_TENANT_COOKIE)?.value?.trim();
  const activeWorkspace =
    workspaces.find((w) => w.tenantId === cookieTenant) ?? workspaces[0]!;

  const [approvalsCountRow, exceptionsCountRow] = await Promise.all([
    batch.queryFirst<{ cnt: number }>(
      `SELECT COUNT(*) AS "cnt"
       FROM "approval_requests"
       WHERE "tenant_id" = ? AND "status" = 'pending'`,
      [activeWorkspace.tenantId],
    ),
    batch.queryFirst<{ cnt: number }>(
      `SELECT COUNT(*) AS "cnt"
       FROM "reconciliation_exceptions"
       WHERE "tenant_id" = ? AND "status" IN ('open','investigating')`,
      [activeWorkspace.tenantId],
    ),
  ]);

  const crmAppUrl = getEnv().CRM_APP_URL;

  return (
    <AppShell
      user={{
        id: session.userId,
        name: session.name,
        twoFactorEnabled: session.twoFactorEnabled,
      }}
      workspaces={workspaces}
      activeWorkspace={activeWorkspace}
      initialCounts={{
        pendingApprovalsCount: approvalsCountRow?.cnt ?? 0,
        openExceptionsCount: exceptionsCountRow?.cnt ?? 0,
      }}
      crmAppUrl={crmAppUrl}
    >
      {children}
    </AppShell>
  );
}
