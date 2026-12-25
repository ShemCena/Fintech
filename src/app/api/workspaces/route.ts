import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { requireSession } from "@/modules/auth-rbac";
import {
  getCorrelationId,
  handleRouteError,
  jsonOk,
} from "@/modules/core-runtime";

export const ACTIVE_TENANT_COOKIE = "ft_active_tenant";

export interface WorkspaceMembershipSummary {
  tenantId: string;
  slug: string;
  name: string;
  role: string;
  defaultCurrency: string;
  crmTenantId: string | null;
}

export async function GET(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const session = await requireSession(req);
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

    const workspaces: WorkspaceMembershipSummary[] = rows.map((r) => ({
      tenantId: r.tenant_id,
      slug: r.slug,
      name: r.name,
      role: r.role,
      defaultCurrency: r.default_currency,
      crmTenantId: r.crm_tenant_id,
    }));

    const cookieTenant = req.cookies.get(ACTIVE_TENANT_COOKIE)?.value?.trim();
    const activeWorkspace =
      workspaces.find((w) => w.tenantId === cookieTenant) ?? workspaces[0] ?? null;

    return jsonOk(
      {
        user: {
          id: session.userId,
          name: session.name,
          twoFactorEnabled: session.twoFactorEnabled,
        },
        activeTenantId: activeWorkspace?.tenantId ?? null,
        activeWorkspace,
        workspaces,
      },
      correlationId,
    );
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
