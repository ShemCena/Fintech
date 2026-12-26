import { NextRequest } from "next/server";
import { z } from "zod";
import { getBatchPort } from "@/db";
import { assertAllowedOutboundUrl } from "@/lib/egress";
import {
  createStaticKeyProvider,
  generateWebhookSigningSecret,
  sealSecret,
} from "@/lib/secret-box";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  assertValidMutationRequest,
  getCorrelationId,
  getEnv,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";
import {
  buildInsertWebhookEndpointStatement,
  listWebhookEndpointsSafe,
} from "@/modules/webhooks-events";

const createEndpointSchema = z.strictObject({
  name: z.string().trim().min(2).max(120),
  url: z.string().url().max(500),
  events: z.array(z.string().min(3).max(80)).min(1).max(20),
});

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "integration:read");

    const items = await listWebhookEndpointsSafe(batch, tenantId);
    return jsonOk({ items }, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req);
    const { tenantId } = await ctx.params;
    const batch = getBatchPort();
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "integration:manage");

    const input = createEndpointSchema.parse(await readJsonBody(req));
    const crmOrigin = new URL(getEnv().CRM_APP_URL).origin;
    const allowHttpLocal = getEnv().SANDBOX_MODE && crmOrigin.startsWith("http://localhost");
    assertAllowedOutboundUrl(input.url, {
      allowedOrigins: [crmOrigin],
      allowLocalHttpInDev: allowHttpLocal,
    });

    const endpointId = crypto.randomUUID();
    const keyVersion = 1;
    const { plaintext, prefix } = generateWebhookSigningSecret();
    const keyProvider = createStaticKeyProvider({
      [keyVersion]: getEnv().WEBHOOK_SIGNING_KEK,
    });
    const ciphertext = await sealSecret(
      plaintext,
      { tenantId, endpointId, keyVersion },
      keyProvider,
    );
    const nowMs = Date.now();

    const auditStmt = await buildAuditInsertStatement({
      tenantId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: "webhook.endpoint_created",
      entityType: "webhook_endpoint",
      entityId: endpointId,
      diffSummary: { name: input.name, events: input.events, secretPrefix: prefix },
      correlationId,
      createdAtMs: nowMs,
    });

    await batch.executeBatch([
      buildInsertWebhookEndpointStatement({
        id: endpointId,
        tenantId,
        name: input.name,
        url: input.url,
        events: input.events,
        ciphertext,
        keyVersion,
        secretPrefix: prefix,
        createdByUserId: actor.userId,
        nowMs,
      }),
      auditStmt,
    ]);

    return jsonOk(
      {
        id: endpointId,
        name: input.name,
        url: input.url,
        events: input.events,
        secretPrefix: prefix,
        // Shown ONCE on creation; never returned by GET.
        signingSecret: plaintext,
      },
      correlationId,
      { status: 201 },
    );
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
