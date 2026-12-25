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

export const crmDealClosedWonDataSchema = z.strictObject({
  crm_deal_id: uuidSchema,
  crm_company_id: uuidSchema,
  company_name: z.string().min(1).max(200),
  company_domain: z.string().max(253).nullable(),
  primary_contact_id: uuidSchema.nullable(),
  contract_value_minor: minorUnitsStringSchema,
  currency: currencyCodeSchema,
  minor_unit_exponent: minorUnitExponentSchema,
  crm_owner_user_id: uuidSchema.nullable(),
  closed_at: isoDateTimeSchema,
});

export const crmCompanyUpdatedDataSchema = z.strictObject({
  crm_company_id: uuidSchema,
  name: z.string().min(1).max(200),
  domain: z.string().max(253).nullable(),
  website_url: z.string().url().max(500).nullable(),
  industry: z.string().max(120).nullable(),
  updated_at: isoDateTimeSchema,
});

export const crmDealClosedWonEventSchema = createIntegrationEventSchema(
  "crm.deal.closed_won",
  crmDealClosedWonDataSchema,
).refine((e) => e.source === "crm", "source must be 'crm'");

export const crmCompanyUpdatedEventSchema = createIntegrationEventSchema(
  "crm.company.updated",
  crmCompanyUpdatedDataSchema,
).refine((e) => e.source === "crm", "source must be 'crm'");

export const crmToFintechEventSchema = z.union([
  crmDealClosedWonEventSchema,
  crmCompanyUpdatedEventSchema,
]);

export type CrmToFintechEvent = z.infer<typeof crmToFintechEventSchema>;
