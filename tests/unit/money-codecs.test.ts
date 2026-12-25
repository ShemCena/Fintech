import { describe, expect, it } from "vitest";
import {
  fromDbInt,
  toPositiveSafeDbInt,
  toSafeDbInt,
} from "@/lib/codecs";
import {
  addMoney,
  assertCurrencyEnabled,
  cmpMoney,
  createMoney,
  formatMoneyDecimal,
  MAX_SAFE_DB_INT,
  MoneyError,
  parseDecimalToMoney,
  parseMoneyDto,
  subMoney,
  toMoneyDto,
} from "@/lib/money";

function expectMoneyErrorCode(fn: () => unknown, code: string) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(MoneyError);
  expect((caught as MoneyError).code).toBe(code);
}

describe("Money VO & ISO 4217 multi-currency", () => {
  it("M1: parses USD/EUR/GBP/JPY/KWD without floating-point drift", () => {
    expect(parseDecimalToMoney("19.99", "USD")).toEqual({
      amountMinor: 1999n,
      currency: "USD",
      minorUnitExponent: 2,
    });
    expect(parseDecimalToMoney("0.01", "EUR").amountMinor).toBe(1n);
    expect(parseDecimalToMoney("1250.5", "GBP").amountMinor).toBe(125050n);
    expect(parseDecimalToMoney("1000", "JPY")).toEqual({
      amountMinor: 1000n,
      currency: "JPY",
      minorUnitExponent: 0,
    });
    expect(parseDecimalToMoney("100.125", "KWD")).toEqual({
      amountMinor: 100125n,
      currency: "KWD",
      minorUnitExponent: 3,
    });
  });

  it("formats decimals accurately across exponents 0, 2, 3", () => {
    expect(formatMoneyDecimal(createMoney(1999n, "USD"))).toBe("19.99");
    expect(formatMoneyDecimal(createMoney(5n, "USD"))).toBe("0.05");
    expect(formatMoneyDecimal(createMoney(0n, "USD"))).toBe("0.00");
    expect(formatMoneyDecimal(createMoney(1000n, "JPY"))).toBe("1000");
    expect(formatMoneyDecimal(createMoney(50n, "KWD"))).toBe("0.050");
    expect(formatMoneyDecimal(createMoney(-125n, "KWD"))).toBe("-0.125");
  });

  it("M2: rejects excess precision, scientific notation, invalid currency, and raw numbers", () => {
    expect(() => parseDecimalToMoney("10.5", "JPY")).toThrow(MoneyError);
    expect(() => parseDecimalToMoney("10.123", "USD")).toThrow(MoneyError);
    expect(() => parseDecimalToMoney("10.1234", "KWD")).toThrow(MoneyError);
    expect(() => parseDecimalToMoney("1e4", "USD")).toThrow(MoneyError);
    expect(() => parseDecimalToMoney("-1.00", "USD")).toThrow(MoneyError);
    expect(() => parseDecimalToMoney(10.5 as unknown as string, "USD")).toThrow(MoneyError);
    expect(() => parseDecimalToMoney("10.00", "usd" as "USD")).toThrow(MoneyError);
  });

  it("enforces Day 1 currency feature gate (USD/EUR/GBP enabled; JPY/KWD gated)", () => {
    expect(assertCurrencyEnabled("USD")).toBe("USD");
    expect(assertCurrencyEnabled("EUR")).toBe("EUR");
    expect(assertCurrencyEnabled("GBP")).toBe("GBP");
    expectMoneyErrorCode(() => assertCurrencyEnabled("JPY"), "CURRENCY_NOT_ENABLED");
    expectMoneyErrorCode(() => assertCurrencyEnabled("KWD"), "CURRENCY_NOT_ENABLED");
  });

  it("M3: enforces safe-integer codec bounds for D1/node:sqlite parity", () => {
    expect(toSafeDbInt(MAX_SAFE_DB_INT)).toBe(9007199254740991);
    expect(fromDbInt(9007199254740991)).toBe(MAX_SAFE_DB_INT);
    expect(fromDbInt(9007199254740991n)).toBe(MAX_SAFE_DB_INT);
    expectMoneyErrorCode(() => toSafeDbInt(MAX_SAFE_DB_INT + 1n), "MONEY_OVERFLOW");
    expectMoneyErrorCode(() => fromDbInt(9007199254740992), "MONEY_CORRUPT_DB_VALUE");
    expectMoneyErrorCode(() => fromDbInt(9007199254740992n), "MONEY_OVERFLOW");
    expectMoneyErrorCode(() => fromDbInt(12.34), "MONEY_CORRUPT_DB_VALUE");
    expectMoneyErrorCode(() => toPositiveSafeDbInt(0n), "MONEY_NEGATIVE_NOT_ALLOWED");
    expectMoneyErrorCode(() => toPositiveSafeDbInt(-5n), "MONEY_NEGATIVE_NOT_ALLOWED");
  });

  it("M4: rejects mixed-currency arithmetic and compares exact same-currency values", () => {
    const usd = createMoney(1000n, "USD");
    const eur = createMoney(1000n, "EUR");
    expectMoneyErrorCode(() => addMoney(usd, eur), "MIXED_CURRENCY_NOT_SUPPORTED");
    expectMoneyErrorCode(() => subMoney(usd, eur), "MIXED_CURRENCY_NOT_SUPPORTED");
    expectMoneyErrorCode(() => cmpMoney(usd, eur), "MIXED_CURRENCY_NOT_SUPPORTED");
    expect(addMoney(usd, createMoney(250n, "USD")).amountMinor).toBe(1250n);
    expect(subMoney(usd, createMoney(250n, "USD")).amountMinor).toBe(750n);
    expect(cmpMoney(usd, createMoney(1001n, "USD"))).toBe(-1);
  });

  it("M5: serializes JSON-safe string DTOs (never raw bigint or number)", () => {
    const dto = toMoneyDto(createMoney(125050n, "USD"));
    const json = JSON.stringify(dto);
    expect(JSON.parse(json)).toEqual({
      amountMinor: "125050",
      amountDecimal: "1250.50",
      currency: "USD",
      minorUnitExponent: 2,
    });
    expect(parseMoneyDto(JSON.parse(json))).toEqual({
      amountMinor: 125050n,
      currency: "USD",
      minorUnitExponent: 2,
    });
    expect(() =>
      parseMoneyDto({ amountMinor: 100, currency: "USD", minorUnitExponent: 2 }),
    ).toThrow(MoneyError);
    expect(() =>
      parseMoneyDto({ amountMinor: "100", currency: "KWD", minorUnitExponent: 2 }),
    ).toThrow(MoneyError);
  });
});
