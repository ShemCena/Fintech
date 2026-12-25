import { z } from "zod";

export const uuidSchema = z.string().uuid();
export const isoDateTimeSchema = z.string().datetime({ offset: true });
export const eventIdSchema = z.string().regex(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/);

export const eventSourceSchema = z.enum(["fintech", "crm"]);
export type EventSource = z.infer<typeof eventSourceSchema>;

export const aggregateTypeSchema = z.enum([
  "fintech_account",
  "kyc_application",
  "account_volume",
  "account_milestone",
  "crm_deal",
  "crm_company",
]);
export type AggregateType = z.infer<typeof aggregateTypeSchema>;

export const webhookHeadersSchema = z.strictObject({
  "x-webhook-id": eventIdSchema,
  "x-signature-timestamp": z.string().regex(/^[0-9]{10,13}$/),
  "x-signature-256": z.string().regex(/^sha256=[0-9a-f]{64}$/),
  "idempotency-key": eventIdSchema,
  "x-correlation-id": uuidSchema,
});
export type WebhookHeaders = z.infer<typeof webhookHeadersSchema>;

export function createIntegrationEventSchema<
  TEventType extends string,
  TData extends z.ZodTypeAny,
>(eventType: TEventType, dataSchema: TData) {
  return z.strictObject({
    event_id: eventIdSchema,
    event_type: z.literal(eventType),
    schema_version: z.literal("1"),
    occurred_at: isoDateTimeSchema,
    source: eventSourceSchema,
    tenant_id: uuidSchema,
    crm_tenant_id: uuidSchema,
    aggregate_type: aggregateTypeSchema,
    aggregate_id: z.string().min(1).max(128),
    aggregate_version: z.number().int().positive(),
    correlation_id: uuidSchema,
    data: dataSchema,
  });
}

export interface IntegrationEvent<TData = unknown> {
  event_id: string;
  event_type: string;
  schema_version: "1";
  occurred_at: string;
  source: EventSource;
  tenant_id: string;
  crm_tenant_id: string;
  aggregate_type: AggregateType;
  aggregate_id: string;
  aggregate_version: number;
  correlation_id: string;
  data: TData;
}
