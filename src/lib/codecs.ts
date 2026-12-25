import { MAX_SAFE_DB_INT, MIN_SAFE_DB_INT, MoneyError } from "@/lib/money";

/**
 * Converts a domain `bigint` minor-unit integer into a safe JS `number`
 * strictly within ±(2^53 - 1) for Cloudflare D1 bindings (which reject BigInt)
 * and Node 24 `node:sqlite` safe interop.
 */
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

/**
 * Converts a D1 / SQLite INTEGER read result back into a domain `bigint`
 * while rejecting floats, unsafe integers, or corrupted values.
 */
export function fromDbInt(value: unknown, field = "amount_minor"): bigint {
  if (typeof value === "bigint") {
    if (value > MAX_SAFE_DB_INT || value < MIN_SAFE_DB_INT) {
      throw new MoneyError(
        "MONEY_OVERFLOW",
        `${field} exceeds safe integer bound (±${MAX_SAFE_DB_INT.toString()})`,
      );
    }
    return value;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new MoneyError(
      "MONEY_CORRUPT_DB_VALUE",
      `${field} is not a safe integer (received ${typeof value}: ${String(value)})`,
    );
  }
  return BigInt(value);
}

/**
 * Converts a positive minor-unit `bigint` (> 0) for strict debit/credit legs.
 */
export function toPositiveSafeDbInt(value: bigint, field = "amount_minor"): number {
  if (typeof value !== "bigint") {
    throw new MoneyError("MONEY_TYPE_ERROR", `${field} must be a bigint`);
  }
  if (value <= 0n) {
    throw new MoneyError("MONEY_NEGATIVE_NOT_ALLOWED", `${field} must be strictly positive`);
  }
  return toSafeDbInt(value, field);
}
