import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { crmToFintechEventSchema } from "@contracts/v1";
import { getBatchPort } from "@/db";
import type { DbBatchPort } from "@/db/batch";
import { sha256Hex } from "@/lib/crypto";
import { getCurrencyMeta } from "@/lib/money";
import { requirePermission, requireTenantActor } from "@/modules/auth-rbac";
import {
  AppError,
  assertValidMutationRequest,
  getCorrelationId,
  getEnv,
  handleRouteError,
  jsonOk,
} from "@/modules/core-runtime";
import { handleCrmIntegrationEvent } from "@/modules/crm-sync-bridge";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function makeEventId(): string {
  const bytes = randomBytes(26);
  let out = "evt_";
  for (let i = 0; i < 26; i++) {
    out += CROCKFORD[(bytes[i] ?? 0) & 31];
  }
  return out;
}

const demoDealSchema = z.strictObject({
  crmTenantId: z.string().uuid().default("11111111-1111-4111-8111-111111111111"),
  crmCompanyId: z.string().uuid().default("66666666-6666-4666-8666-666666666666"),
  crmDealId: z.string().uuid().default("77777777-7777-4777-8777-777777777777"),
  companyName: z.string().trim().min(2).max(160).default("Northwind Logistics Ltd"),
  companyDomain: z.string().max(253).nullable().default("northwind.example"),
  contractValueMinor: z.string().regex(/^[1-9][0-9]{0,15}$/).default("5000000"),
  currency: z.enum(["USD", "EUR", "GBP"]).default("USD"),
  eventId: z.string().regex(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/).optional(),
});

export async function runSandboxDemoCrmWon(params: {
  batch: DbBatchPort;
  fintechTenantId: string;
  correlationId: string;
  rawInput: unknown;
}) {
  const input = demoDealSchema.parse(params.rawInput ?? {});
  const meta = getCurrencyMeta(input.currency);
  const eventId = input.eventId ?? makeEventId();
  const iso = new Date().toISOString();

  const rawEvent = {
    event_id: eventId,
    event_type: "crm.deal.closed_won" as const,
    schema_version: "1" as const,
    occurred_at: iso,
    source: "crm" as const,
    tenant_id: input.crmTenantId,
    crm_tenant_id: input.crmTenantId,
    aggregate_type: "crm_deal" as const,
    aggregate_id: input.crmDealId,
    aggregate_version: 1,
    correlation_id: params.correlationId,
    data: {
      crm_deal_id: input.crmDealId,
      crm_company_id: input.crmCompanyId,
      company_name: input.companyName,
      company_domain: input.companyDomain,
      primary_contact_id: null,
      contract_value_minor: input.contractValueMinor,
      currency: meta.code,
      minor_unit_exponent: meta.minorUnitExponent,
      crm_owner_user_id: null,
      closed_at: iso,
    },
  };

  const validated = crmToFintechEventSchema.parse(rawEvent);
  const rawBody = JSON.stringify(validated);
  const payloadHash = await sha256Hex(rawBody);

  const outcome = await handleCrmIntegrationEvent({
    batch: params.batch,
    fintechTenantId: params.fintechTenantId,
    event: validated,
    payloadHash,
  });

  const account = await params.batch.queryFirst<{
    id: string;
    display_name: string;
    status: string;
    kyc_status: string;
  }>(
    `SELECT "id", "display_name", "status", "kyc_status"
     FROM "fintech_accounts"
     WHERE "tenant_id" = ? AND "crm_tenant_id" = ? AND "crm_deal_id" = ?
     LIMIT 1`,
    [params.fintechTenantId, input.crmTenantId, input.crmDealId],
  );

  return { outcome, eventId, accountId: account?.id ?? null, account };
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenantId: string }> },
) {
  const correlationId = getCorrelationId(req);
  try {
    assertValidMutationRequest(req, { requireJsonContentType: false });
    const env = getEnv();
    // Fail-closed outside sandbox mode (never exposed in live production).
    if (!env.SANDBOX_MODE || env.NODE_ENV === "production") {
      throw new AppError("NOT_FOUND", "Endpoint unavailable.", { status: 404 });
    }

    const { tenantId } = await ctx.params;
    const actor = await requireTenantActor(req, tenantId);
    requirePermission(actor, "integration:manage");

    let body: unknown = {};
    const text = await req.text();
    if (text.trim().length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new AppError("VALIDATION_ERROR", "Invalid JSON body.");
      }
    }

    const batch = getBatchPort();
    const result = await runSandboxDemoCrmWon({
      batch,
      fintechTenantId: tenantId,
      correlationId,
      rawInput: body,
    });

    return jsonOk(result, correlationId, { status: 201 });
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
