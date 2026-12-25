import { z } from "zod";
import {
  createIntegrationEventSchema,
  isoDateTimeSchema,
  uuidSchema,
} from "./envelope";
import {
  currencyCodeSchema,
  minorUnitExponentSchema,
  minorUnitsStringSchema,
} from "./money";

export const fintechAccountStatusSchema = z.enum([
  "draft",
  "pending",
  "active",
  "frozen",
  "closed",
]);

export const kycStatusSchema = z.enum([
  "draft",
  "submitted",
  "under_review",
  "approved",
  "action_required",
  "rejected",
]);

export const kycTierSchema = z.enum([
  "unverified",
  "basic",
  "verified",
  "enhanced",
]);

export const fintechAccountCreatedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema.nullable(),
  crm_deal_id: uuidSchema.nullable(),
  external_source: z.literal("fintech"),
  status: fintechAccountStatusSchema,
  primary_currency: currencyCodeSchema,
  minor_unit_exponent: minorUnitExponentSchema,
  masked_payout_hint: z
    .string()
    .regex(/^[A-Z]{2,10} ••[0-9]{4}$/)
    .nullable()
    .optional(),
  opened_at: isoDateTimeSchema.nullable(),
});

export const fintechAccountStatusChangedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  previous_status: fintechAccountStatusSchema,
  status: fintechAccountStatusSchema,
  reason_code: z.enum([
    "kyc_approved",
    "manual_hold",
    "compliance_review",
    "user_requested_close",
    "reinstated",
    "sandbox_simulation",
  ]),
  changed_at: isoDateTimeSchema,
});

export const fintechKycStatusChangedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  application_id: uuidSchema,
  kyc_status: kycStatusSchema,
  kyc_tier: kycTierSchema,
  reason_code: z
    .enum([
      "none",
      "doc_expired",
      "doc_mismatch",
      "ubo_incomplete",
      "sanctions_hit_review",
      "policy_ineligible",
      "sandbox_override",
    ])
    .nullable(),
  updated_at: isoDateTimeSchema,
});

export const fintechVolumeRolledUpDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  period_key: z.string().regex(/^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$/),
  period_start: isoDateTimeSchema,
  period_end: isoDateTimeSchema,
  currency: currencyCodeSchema,
  minor_unit_exponent: minorUnitExponentSchema,
  settled_volume_minor: minorUnitsStringSchema,
  settled_payout_volume_minor: minorUnitsStringSchema,
  tx_count: z.number().int().nonnegative(),
  computed_at: isoDateTimeSchema,
});

export const fintechMilestoneReachedDataSchema = z.strictObject({
  fintech_account_id: uuidSchema,
  crm_company_id: uuidSchema,
  milestone_code: z.enum([
    "first_deposit",
    "first_payout",
    "volume_10k_usd_eq",
    "volume_100k_usd_eq",
    "volume_1m_usd_eq",
  ]),
  currency: currencyCodeSchema,
  minor_unit_exponent: minorUnitExponentSchema,
  amount_minor: minorUnitsStringSchema,
  reached_at: isoDateTimeSchema,
});

export const fintechAccountCreatedEventSchema = createIntegrationEventSchema(
  "fintech.account.created",
  fintechAccountCreatedDataSchema,
).refine((e) => e.source === "fintech", "source must be 'fintech'");

export const fintechAccountStatusChangedEventSchema =
  createIntegrationEventSchema(
    "fintech.account.status_changed",
    fintechAccountStatusChangedDataSchema,
  ).refine((e) => e.source === "fintech", "source must be 'fintech'");

export const fintechKycStatusChangedEventSchema = createIntegrationEventSchema(
  "fintech.kyc.status_changed",
  fintechKycStatusChangedDataSchema,
).refine((e) => e.source === "fintech", "source must be 'fintech'");

export const fintechVolumeRolledUpEventSchema = createIntegrationEventSchema(
  "fintech.volume.rolled_up",
  fintechVolumeRolledUpDataSchema,
).refine((e) => e.source === "fintech", "source must be 'fintech'");

export const fintechMilestoneReachedEventSchema = createIntegrationEventSchema(
  "fintech.milestone.reached",
  fintechMilestoneReachedDataSchema,
).refine((e) => e.source === "fintech", "source must be 'fintech'");

export const fintechToCrmEventSchema = z.union([
  fintechAccountCreatedEventSchema,
  fintechAccountStatusChangedEventSchema,
  fintechKycStatusChangedEventSchema,
  fintechVolumeRolledUpEventSchema,
  fintechMilestoneReachedEventSchema,
]);

export type FintechToCrmEvent = z.infer<typeof fintechToCrmEventSchema>;
