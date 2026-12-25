export const CURRENCY_METADATA = {
  USD: { code: "USD", minorUnitExponent: 2, enabledDay1: true, symbol: "$" },
  EUR: { code: "EUR", minorUnitExponent: 2, enabledDay1: true, symbol: "€" },
  GBP: { code: "GBP", minorUnitExponent: 2, enabledDay1: true, symbol: "£" },
  JPY: { code: "JPY", minorUnitExponent: 0, enabledDay1: false, symbol: "¥" },
  KWD: { code: "KWD", minorUnitExponent: 3, enabledDay1: false, symbol: "KD" },
} as const;

export type CurrencyCode = keyof typeof CURRENCY_METADATA;
export type MinorUnitExponent = 0 | 2 | 3;

export const SUPPORTED_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "KWD",
] as const satisfies readonly CurrencyCode[];

export const ENABLED_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
] as const satisfies readonly CurrencyCode[];

export const MAX_SAFE_DB_INT = 9007199254740991n;
export const MIN_SAFE_DB_INT = -9007199254740991n;

export type MoneyErrorCode =
  | "INVALID_CURRENCY"
  | "CURRENCY_NOT_ENABLED"
  | "MIXED_CURRENCY_NOT_SUPPORTED"
  | "DECIMAL_PRECISION_EXCEEDED"
  | "MONEY_OVERFLOW"
  | "MONEY_NEGATIVE_NOT_ALLOWED"
  | "MONEY_TYPE_ERROR"
  | "MONEY_CORRUPT_DB_VALUE";

export class MoneyError extends Error {
  readonly code: MoneyErrorCode;
  readonly status: number;

  constructor(code: MoneyErrorCode, message: string, status = 400) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
    this.status = status;
  }
}

export interface Money {
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
  readonly minorUnitExponent: MinorUnitExponent;
}

export interface MoneyDto {
  readonly amountMinor: string;
  readonly amountDecimal: string;
  readonly currency: CurrencyCode;
  readonly minorUnitExponent: MinorUnitExponent;
}

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.prototype.hasOwnProperty.call(CURRENCY_METADATA, value);
}

export function getCurrencyMeta(currency: string): (typeof CURRENCY_METADATA)[CurrencyCode] {
  if (typeof currency !== "string" || currency !== currency.toUpperCase() || !isCurrencyCode(currency)) {
    throw new MoneyError("INVALID_CURRENCY", `Invalid ISO 4217 currency code: ${String(currency)}`);
  }
  return CURRENCY_METADATA[currency];
}

export function assertCurrencyEnabled(currency: string): CurrencyCode {
  const meta = getCurrencyMeta(currency);
  if (!meta.enabledDay1) {
    throw new MoneyError(
      "CURRENCY_NOT_ENABLED",
      `Currency ${meta.code} is not enabled for live sandbox transfers yet`,
    );
  }
  return meta.code;
}

export function assertSafeBigInt(amountMinor: bigint, field = "amountMinor"): bigint {
  if (typeof amountMinor !== "bigint") {
    throw new MoneyError("MONEY_TYPE_ERROR", `${field} must be a bigint`);
  }
  if (amountMinor > MAX_SAFE_DB_INT || amountMinor < MIN_SAFE_DB_INT) {
    throw new MoneyError(
      "MONEY_OVERFLOW",
      `${field} exceeds D1 safe integer bound (±${MAX_SAFE_DB_INT.toString()})`,
    );
  }
  return amountMinor;
}

export function createMoney(amountMinor: bigint, currency: CurrencyCode): Money {
  const meta = getCurrencyMeta(currency);
  assertSafeBigInt(amountMinor, "amountMinor");
  return Object.freeze({
    amountMinor,
    currency: meta.code,
    minorUnitExponent: meta.minorUnitExponent,
  });
}

export function parseDecimalToMoney(
  input: string,
  currency: CurrencyCode,
  opts: { allowNegative?: boolean } = {},
): Money {
  if (typeof input !== "string") {
    throw new MoneyError("MONEY_TYPE_ERROR", "Decimal amount input must be a string");
  }
  const meta = getCurrencyMeta(currency);
  const trimmed = input.trim();
  if (!trimmed) {
    throw new MoneyError("MONEY_TYPE_ERROR", "Amount is required");
  }
  if (/[eE]/.test(trimmed)) {
    throw new MoneyError("MONEY_TYPE_ERROR", "Scientific notation is not allowed");
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new MoneyError("MONEY_TYPE_ERROR", `Invalid monetary decimal: ${input}`);
  }

  const isNeg = trimmed.startsWith("-");
  if (isNeg && !opts.allowNegative) {
    throw new MoneyError("MONEY_NEGATIVE_NOT_ALLOWED", "Amount must be non-negative");
  }

  const unsigned = isNeg ? trimmed.slice(1) : trimmed;
  const [wholePart = "0", fracPart = ""] = unsigned.split(".");
  if (fracPart.length > meta.minorUnitExponent) {
    throw new MoneyError(
      "DECIMAL_PRECISION_EXCEEDED",
      `${meta.code} supports at most ${meta.minorUnitExponent} decimal places`,
    );
  }

  const paddedFrac = fracPart.padEnd(meta.minorUnitExponent, "0");
  const scale = 10n ** BigInt(meta.minorUnitExponent);
  const magnitude = BigInt(wholePart) * scale + BigInt(paddedFrac || "0");
  const signed = isNeg && magnitude !== 0n ? -magnitude : magnitude;

  return createMoney(signed, meta.code);
}

export function formatMoneyDecimal(money: Money): string {
  const meta = getCurrencyMeta(money.currency);
  assertSafeBigInt(money.amountMinor, "amountMinor");
  const isNeg = money.amountMinor < 0n;
  const abs = isNeg ? -money.amountMinor : money.amountMinor;
  if (meta.minorUnitExponent === 0) {
    return `${isNeg ? "-" : ""}${abs.toString()}`;
  }
  const digits = abs.toString().padStart(meta.minorUnitExponent + 1, "0");
  const splitIdx = digits.length - meta.minorUnitExponent;
  return `${isNeg ? "-" : ""}${digits.slice(0, splitIdx)}.${digits.slice(splitIdx)}`;
}

export function toMoneyDto(money: Money): MoneyDto {
  const canonicalMinor = money.amountMinor === 0n ? "0" : money.amountMinor.toString();
  return {
    amountMinor: canonicalMinor,
    amountDecimal: formatMoneyDecimal(money),
    currency: money.currency,
    minorUnitExponent: money.minorUnitExponent,
  };
}

export function parseMoneyDto(raw: unknown): Money {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new MoneyError("MONEY_TYPE_ERROR", "Money DTO must be an object");
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.amountMinor !== "string") {
    throw new MoneyError("MONEY_TYPE_ERROR", "amountMinor must be a string");
  }
  if (!/^(?:0|[1-9]\d{0,15}|-[1-9]\d{0,15})$/.test(rec.amountMinor)) {
    throw new MoneyError("MONEY_TYPE_ERROR", "amountMinor must be a canonical integer string");
  }
  if (typeof rec.currency !== "string") {
    throw new MoneyError("INVALID_CURRENCY", "currency must be a string");
  }
  const meta = getCurrencyMeta(rec.currency);
  if (rec.minorUnitExponent !== meta.minorUnitExponent) {
    throw new MoneyError(
      "MONEY_TYPE_ERROR",
      `${meta.code} requires minorUnitExponent=${meta.minorUnitExponent}`,
    );
  }
  return createMoney(BigInt(rec.amountMinor), meta.code);
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency || a.minorUnitExponent !== b.minorUnitExponent) {
    throw new MoneyError(
      "MIXED_CURRENCY_NOT_SUPPORTED",
      `Cross-currency operation (${a.currency} vs ${b.currency}) is not supported in F0–F3`,
    );
  }
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return createMoney(a.amountMinor + b.amountMinor, a.currency);
}

export function subMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return createMoney(a.amountMinor - b.amountMinor, a.currency);
}

export function cmpMoney(a: Money, b: Money): -1 | 0 | 1 {
  assertSameCurrency(a, b);
  if (a.amountMinor < b.amountMinor) return -1;
  if (a.amountMinor > b.amountMinor) return 1;
  return 0;
}

export function isPositive(money: Money): boolean {
  return money.amountMinor > 0n;
}

export function isZero(money: Money): boolean {
  return money.amountMinor === 0n;
}

export function isNegative(money: Money): boolean {
  return money.amountMinor < 0n;
}
