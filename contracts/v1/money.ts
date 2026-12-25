import { z } from "zod";

export const currencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);

export const minorUnitExponentSchema = z.union([
  z.literal(0),
  z.literal(2),
  z.literal(3),
]);

// Non-negative safe integer minor-unit decimal string (<= 9007199254740991)
export const minorUnitsStringSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,15})$/)
  .refine((value) => {
    try {
      return BigInt(value) <= BigInt("9007199254740991");
    } catch {
      return false;
    }
  }, "amount minor units must fit within safe integer range (<= 9007199254740991)");

export const signedMinorUnitsStringSchema = z
  .string()
  .regex(/^-?(0|[1-9][0-9]{0,15})$/)
  .refine((value) => {
    try {
      const n = BigInt(value);
      const max = BigInt("9007199254740991");
      return n >= -max && n <= max;
    } catch {
      return false;
    }
  }, "signed amount minor units must fit within safe integer range");

export const SUPPORTED_CURRENCY_EXPONENTS = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
  KWD: 3,
} as const;

export type SupportedCurrency = keyof typeof SUPPORTED_CURRENCY_EXPONENTS;

export const apiMoneySchema = z
  .strictObject({
    amount_minor: minorUnitsStringSchema,
    currency: currencyCodeSchema,
    minor_unit_exponent: minorUnitExponentSchema,
  })
  .superRefine((val, ctx) => {
    if (val.currency in SUPPORTED_CURRENCY_EXPONENTS) {
      const expected =
        SUPPORTED_CURRENCY_EXPONENTS[val.currency as SupportedCurrency];
      if (val.minor_unit_exponent !== expected) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["minor_unit_exponent"],
          message: `Currency ${val.currency} requires minor_unit_exponent=${expected}`,
        });
      }
    }
  });

export type ApiMoney = z.infer<typeof apiMoneySchema>;
