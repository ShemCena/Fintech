# SPEC-F1 — Multi-Currency `Money` VO & D1 Safe-Integer Codecs

> **Status:** Phase 1 Technical Spec (Ready for F0/F1 Build)
> **Owner:** `@fintech-ledger-qa`
> **Decisions:** `FD-002`, `FD-004`, `FD-006` (`docs/wiki/decisions.md`)
> **Modules:** `src/modules/core-runtime/money.ts`, `src/modules/core-runtime/money-codecs.ts`
> **API Contracts:** `contracts/v1/money.schema.json`

---

## 1. Currency Registry (Authoritative Static Table)

Never rely on `Intl.NumberFormat(...).resolvedOptions().maximumFractionDigits` for **validation or storage math** (ICU tables can drift between Node builds and Cloudflare Workers `workerd`). Use a static, exhaustive ISO 4217 table for validation and reserve `Intl.NumberFormat` strictly for display formatting.

| Code | Exponent (`minorUnitExponent`) | Enabled Day 1 (F0–F3) | Minor Unit Name | Example `$100.00` equiv |
|---|---|---|---|---|
| `USD` | `2` | **Yes** | cent | `"10000"` (`"100.00"`) |
| `EUR` | `2` | **Yes** | cent | `"10000"` (`"100.00"`) |
| `GBP` | `2` | **Yes** | penny | `"10000"` (`"100.00"`) |
| `JPY` | `0` | Schema/Unit-test ready (feature-flagged off for live transfers) | yen | `"100"` (`"100"`) |
| `KWD` | `3` | Schema/Unit-test ready (feature-flagged off for live transfers) | fils | `"100000"` (`"100.000"`) |

```ts
export const CURRENCY_METADATA = {
  USD: { code: "USD", minorUnitExponent: 2, enabledDay1: true,  symbol: "$"  },
  EUR: { code: "EUR", minorUnitExponent: 2, enabledDay1: true,  symbol: "€"  },
  GBP: { code: "GBP", minorUnitExponent: 2, enabledDay1: true,  symbol: "£"  },
  JPY: { code: "JPY", minorUnitExponent: 0, enabledDay1: false, symbol: "¥"  },
  KWD: { code: "KWD", minorUnitExponent: 3, enabledDay1: false, symbol: "KD" },
} as const;

export type CurrencyCode = keyof typeof CURRENCY_METADATA;
export type MinorUnitExponent = 0 | 2 | 3;
export const ENABLED_CURRENCIES = ["USD", "EUR", "GBP"] as const;
```

> **Feature Gate:** `assertCurrencyEnabled(code)` allows `USD|EUR|GBP` in transfer/funding APIs during F0–F3 (`400 CURRENCY_NOT_ENABLED` for `JPY`/`KWD`), while unit tests exercise **all 5 currencies** so enabling `JPY`/`KWD` requires zero schema migration.

---

## 2. Domain Value Object (`Money`)

Pure `bigint` inside domain logic — zero IEEE-754 floating-point math anywhere.

```ts
export interface Money {
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
  readonly minorUnitExponent: MinorUnitExponent;
}

export const MAX_SAFE_DB_INT = 9007199254740991n; // 2^53 - 1
export const MIN_SAFE_DB_INT = -9007199254740991n;
```

### Mandatory Pure Operations

| Function | Signature | Behavior / Error |
|---|---|---|
| `createMoney` | `(amountMinor: bigint, currency: CurrencyCode) => Money` | Validates `currency` in registry, checks `abs(amountMinor) <= MAX_SAFE_DB_INT` (`MONEY_OVERFLOW`), freezes object |
| `parseDecimalToMoney` | `(input: string, currency: CurrencyCode, opts?: { allowNegative?: boolean }) => Money` | Exact string split (no `parseFloat`/`Number`!), rejects excess decimal places (`DECIMAL_PRECISION_EXCEEDED`), rejects scientific notation (`1e5`), rejects commas unless explicitly stripped at UI edge |
| `formatMoneyDecimal` | `(m: Money) => string` | Exact string formatting without float division (`"125050"` USD → `"1250.50"`, `"100"` JPY → `"100"`, `"100050"` KWD → `"100.050"`) |
| `assertSameCurrency` | `(a: Money, b: Money) => void` | Throws `MIXED_CURRENCY_NOT_SUPPORTED` (`400`) if `a.currency !== b.currency` |
| `addMoney` / `subMoney` | `(a: Money, b: Money) => Money` | Calls `assertSameCurrency`, checks result within `±MAX_SAFE_DB_INT` (`MONEY_OVERFLOW`) |
| `cmpMoney` | `(a: Money, b: Money) => -1 \| 0 \| 1` | Calls `assertSameCurrency`, exact `bigint` comparison |
| `isPositive` / `isZero` / `isNegative` | `(m: Money) => boolean` | Pure `bigint` check |

---

## 3. D1 / `node:sqlite` Safe-Integer Codecs (Eliminates `BigInt` Crash)

**Verified empirical risk (`FD-002`, Node `v24.13.0` + Cloudflare D1):**
- Cloudflare D1 binding API rejects native JS `BigInt` bind parameters.
- Node `v24.13.0` `node:sqlite` throws `RangeError [ERR_OUT_OF_RANGE]` when reading `INTEGER > 2^53 - 1` unless `stmt.setReadBigInts(true)` is set.

**Solution:** Store SQLite `INTEGER` strictly bounded to `±9_007_199_254_740_991` (`±$90.07T` in USD/EUR/GBP cents, `±9.00T` KWD fils, `±¥9.00Q` JPY) via DB `CHECK` constraints AND convert exclusively at the repository boundary:

```ts
export function toSafeDbInt(value: bigint, field = "amount_minor"): number {
  if (typeof value !== "bigint") {
    throw new MoneyError("MONEY_TYPE_ERROR", `${field} must be a bigint`);
  }
  if (value > MAX_SAFE_DB_INT || value < MIN_SAFE_DB_INT) {
    throw new MoneyError(
      "MONEY_OVERFLOW",
      `${field} exceeds D1 safe integer bound (±${MAX_SAFE_DB_INT.toString()})`,
    );
  }
  return Number(value);
}

export function fromDbInt(value: unknown, field = "amount_minor"): bigint {
  if (typeof value === "bigint") {
    if (value > MAX_SAFE_DB_INT || value < MIN_SAFE_DB_INT) {
      throw new MoneyError("MONEY_OVERFLOW", `${field} exceeds safe integer bound`);
    }
    return value;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new MoneyError("MONEY_CORRUPT_DB_VALUE", `${field} is not a safe integer`);
  }
  return BigInt(value);
}
```

### Safe-Sum Overflow Guard
In `ledger_account_balances` updates inside `db.batch()`, SQLite's `CHECK (abs(balance_minor) <= 9007199254740991)` and `CHECK (debit_total_minor <= 9007199254740991)` abort the batch before silent float promotion. In TypeScript pre-flight checks, always sum with `bigint` and pass through `toSafeDbInt()` before building batch statements.

---

## 4. API & Event JSON Serialization Contract

**Rule:** `amountMinor` is **NEVER** serialized as a JSON `number` in external APIs, webhooks, or `IntegrationEvent<T>` payloads (prevents silent client precision loss and `JSON.stringify(bigint)` `TypeError`).

```ts
import { z } from "zod";

export const currencyCodeSchema = z.enum(["USD", "EUR", "GBP", "JPY", "KWD"]);
export const minorUnitExponentSchema = z.union([z.literal(0), z.literal(2), z.literal(3)]);

export const moneyDtoSchema = z
  .object({
    amountMinor: z.string().regex(/^(?:0|[1-9]\d{0,15}|-[1-9]\d{0,15})$/),
    amountDecimal: z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d{1,3})?$/).optional(),
    currency: currencyCodeSchema,
    minorUnitExponent: minorUnitExponentSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    const expected = CURRENCY_METADATA[val.currency].minorUnitExponent;
    if (val.minorUnitExponent !== expected) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["minorUnitExponent"],
        message: `${val.currency} requires minorUnitExponent=${expected}`,
      });
    }
    const big = BigInt(val.amountMinor);
    if (big > MAX_SAFE_DB_INT || big < MIN_SAFE_DB_INT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["amountMinor"],
        message: "amountMinor exceeds safe integer bound",
      });
    }
  });

export type MoneyDto = z.infer<typeof moneyDtoSchema>;
```

- **Inbound requests** accept either `{ amountMinor: "125050", currency: "USD", minorUnitExponent: 2 }` (preferred for machine/idempotent APIs) or explicitly converted decimal strings via `parseDecimalToMoney` at UI form handlers. Reject raw JS numbers (`typeof x === "number"` → `400`).
- **Outbound responses** always include all 4 fields: `amountMinor`, `amountDecimal`, `currency`, `minorUnitExponent`.
- **Canonical `payloadHash` rule:** Hash `amountMinor` string (canonicalized without leading zeros, `"-0"` normalized to `"0"`) + `currency` + `minorUnitExponent` — never hash formatted display strings (`"$1,250.50"`).

---

## 5. Error Codes

| Code | HTTP | Trigger |
|---|---|---|
| `INVALID_CURRENCY` | `400` | Unknown or lowercase currency code |
| `CURRENCY_NOT_ENABLED` | `400` | `JPY`/`KWD` used in live sandbox transfer before flag enabled |
| `MIXED_CURRENCY_NOT_SUPPORTED` | `400` | Cross-currency arithmetic or journal in F0–F3 |
| `DECIMAL_PRECISION_EXCEEDED` | `400` | e.g. `"10.123"` for `USD` or `"10.5"` for `JPY` |
| `MONEY_OVERFLOW` | `400` / `422` | Exceeds `±9007199254740991` |
| `MONEY_NEGATIVE_NOT_ALLOWED` | `400` | Negative amount where positive-only required |
| `MONEY_TYPE_ERROR` | `400` | Raw JSON number or float passed instead of string/`bigint` |

---

## 6. F4 Extension Seam (FX Clearing — Deferred)

Do **not** implement in F0–F3. Reserve interface seam only:

```ts
// F4 only — not wired in F0-F3
export interface FxConverterPort {
  quote(params: { from: Money; toCurrency: CurrencyCode; tenantId: string }): Promise<{
    quoteId: string;
    rateNumerator: bigint;
    rateDenominator: bigint;
    roundingMode: "HALF_EVEN";
    converted: Money;
    residualMinor: bigint;
    expiresAt: Date;
  }>;
}
```
F4 will post dual-currency swaps through `fx_clearing:<FROM>` and `fx_clearing:<TO>` with `HALF_EVEN` rounding residuals booked to `fx_rounding_gain_loss:<CCY>`.

---

## 7. Binary Acceptance Criteria

| # | Gate | Pass Criterion |
|---|---|---|
| M1 | Zero Float Drift | `parseDecimalToMoney("19.99", "USD").amountMinor === 1999n` and `parseDecimalToMoney("100.125", "KWD").amountMinor === 100125n` and `parseDecimalToMoney("1000", "JPY").amountMinor === 1000n` |
| M2 | Precision Reject | `"10.5"` JPY, `"10.123"` USD, `"10.1234"` KWD, `"1e4"` USD, and `10.5` (JSON number) all throw/400 |
| M3 | Safe-Int Boundary | `9007199254740991n` round-trips cleanly through `toSafeDbInt`/`fromDbInt` + D1; `9007199254740992n` throws `MONEY_OVERFLOW` |
| M4 | Mixed Currency | `addMoney(usd, eur)` throws `MIXED_CURRENCY_NOT_SUPPORTED` |
| M5 | JSON Safety | `JSON.stringify` on all API DTOs succeeds (`0` raw `BigInt`), `amountMinor` is strictly `string` |
