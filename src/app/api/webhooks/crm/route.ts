import { NextRequest } from "next/server";
import { getBatchPort } from "@/db";
import { createStaticKeyProvider, openSecret } from "@/lib/secret-box";
import {
  AppError,
  getCorrelationId,
  getEnv,
  handleRouteError,
  jsonOk,
  readBoundedText,
} from "@/modules/core-runtime";
import { handleCrmIntegrationEvent } from "@/modules/crm-sync-bridge";
import {
  findWebhookEndpointById,
  verifyAndParseInboundCrmEvent,
} from "@/modules/webhooks-events";

export async function POST(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const rawBody = await readBoundedText(req, 262_144);
    const endpointId = req.headers.get("x-endpoint-id")?.trim() ?? "";
    if (!endpointId) {
      throw new AppError("SIGNATURE_INVALID", "Missing X-Endpoint-Id header.");
    }

    const batch = getBatchPort();
    const endpoint = await findWebhookEndpointById(batch, endpointId);
    if (!endpoint || endpoint.is_active !== 1) {
      throw new AppError("NOT_FOUND", "Webhook endpoint not found or inactive.");
    }

    const kek = getEnv().WEBHOOK_SIGNING_KEK;
    const keyMap: Record<number, string> = {
      [endpoint.signing_secret_key_version]: kek,
    };
    if (endpoint.previous_secret_key_version !== null) {
      keyMap[endpoint.previous_secret_key_version] = kek;
    }
    const keyProvider = createStaticKeyProvider(keyMap);
    const currentSecret = await openSecret(
      endpoint.signing_secret_ciphertext,
      {
        tenantId: endpoint.tenant_id,
        endpointId: endpoint.id,
        keyVersion: endpoint.signing_secret_key_version,
      },
      keyProvider,
    );
    const isPrevWindowActive =
      endpoint.previous_secret_ciphertext &&
      endpoint.previous_secret_key_version !== null &&
      (endpoint.previous_secret_expires_at === null ||
        endpoint.previous_secret_expires_at > Date.now());
    const previousSecret =
      isPrevWindowActive &&
      endpoint.previous_secret_ciphertext &&
      endpoint.previous_secret_key_version !== null
        ? await openSecret(
            endpoint.previous_secret_ciphertext,
            {
              tenantId: endpoint.tenant_id,
              endpointId: endpoint.id,
              keyVersion: endpoint.previous_secret_key_version,
            },
            keyProvider,
          )
        : null;

    const { event, payloadHash } = await verifyAndParseInboundCrmEvent({
      rawBody,
      webhookIdHeader: req.headers.get("x-webhook-id"),
      timestampHeader: req.headers.get("x-signature-timestamp"),
      signatureHeader: req.headers.get("x-signature-256"),
      secret: currentSecret,
      previousSecret,
      previousSecretExpiresAt: endpoint.previous_secret_expires_at,
    });

    const outcome = await handleCrmIntegrationEvent({
      batch,
      fintechTenantId: endpoint.tenant_id,
      event,
      payloadHash,
    });

    return jsonOk(outcome, correlationId, { status: 200 });
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
