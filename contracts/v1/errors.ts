import { z } from "zod";

export const integrationErrorCodeValues = [
  "VALIDATION_ERROR",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "STALE_VERSION",
  "LIMIT_EXCEEDED",
  "APPROVAL_REQUIRED",
  "INVALID_TRANSITION",
  "SIGNATURE_INVALID",
  "TIMESTAMP_EXPIRED",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
] as const;

export type IntegrationErrorCode = (typeof integrationErrorCodeValues)[number];

export const integrationErrorCodeSchema = z.enum(integrationErrorCodeValues);

export const errorEnvelopeSchema = z.strictObject({
  error: z.strictObject({
    code: integrationErrorCodeSchema,
    message: z.string().min(1).max(500),
    details: z
      .array(
        z.strictObject({
          path: z.string(),
          message: z.string(),
        }),
      )
      .optional(),
  }),
  correlationId: z.string().uuid(),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;
