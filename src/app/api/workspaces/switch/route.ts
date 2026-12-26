import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import { requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  getEnv,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";
import { ACTIVE_TENANT_COOKIE } from "../route";

const switchSchema = z.strictObject({
  tenantId: z.string().uuid(),
});

export async function POST(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const input = switchSchema.parse(await readJsonBody(req));
    // Verifies authenticated session + active membership; returns 404 cross-tenant.
    const actor = await requireTenantActor(req, input.tenantId);

    const batch = getBatchPort();
    const tenant = await batch.queryFirst<{
      id: string;
      slug: string;
      name: string;
      default_currency: string;
      crm_tenant_id: string | null;
    }>(
      `SELECT "id", "slug", "name", "default_currency", "crm_tenant_id"
       FROM "tenants"
       WHERE "id" = ? AND "status" = 'active'
       LIMIT 1`,
      [actor.tenantId],
    );

    const env = getEnv();
    const isSecure =
      env.NODE_ENV === "production" && env.BETTER_AUTH_URL.startsWith("https://");

    const res = jsonOk(
      {
        activeTenantId: actor.tenantId,
        role: actor.role,
        workspace: tenant
          ? {
              tenantId: tenant.id,
              slug: tenant.slug,
              name: tenant.name,
              role: actor.role,
              defaultCurrency: tenant.default_currency,
              crmTenantId: tenant.crm_tenant_id,
            }
          : null,
      },
      correlationId,
    );

    res.cookies.set(ACTIVE_TENANT_COOKIE, actor.tenantId, {
      httpOnly: true,
      sameSite: "lax",
      secure: isSecure,
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return res;
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
