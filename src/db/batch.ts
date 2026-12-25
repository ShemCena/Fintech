export type DbParam = string | number | Uint8Array | null;

export interface BatchableStatement {
  readonly sql: string;
  readonly params?: readonly DbParam[];
}

export interface BatchResultItem {
  readonly changes: number;
  readonly lastInsertRowid: number | null;
}

export interface DbBatchPort {
  readonly driver: "node-sqlite" | "d1";
  executeBatch(
    statements: readonly BatchableStatement[],
  ): Promise<readonly BatchResultItem[]>;
  queryAll<T>(
    sqlText: string,
    params?: readonly DbParam[],
  ): Promise<T[]>;
  queryFirst<T>(
    sqlText: string,
    params?: readonly DbParam[],
  ): Promise<T | null>;
}

/**
 * Shared guard enforced by BOTH `node-sqlite` and `d1` adapters so local tests
 * never pass with raw JS `bigint` bindings that crash Cloudflare D1.
 */
export function assertD1SafeParams(
  params: readonly unknown[] | undefined,
): DbParam[] {
  if (!params || params.length === 0) {
    return [];
  }
  const normalized: DbParam[] = [];
  for (let i = 0; i < params.length; i += 1) {
    const value = params[i];
    if (value === undefined || value === null) {
      normalized.push(null);
      continue;
    }
    if (typeof value === "bigint") {
      throw new TypeError(
        `D1_BIGINT_FORBIDDEN: parameter at index ${i} is a raw bigint. Convert with toSafeDbInt() (FD-002).`,
      );
    }
    if (typeof value === "boolean") {
      normalized.push(value ? 1 : 0);
      continue;
    }
    if (value instanceof Date) {
      normalized.push(value.getTime());
      continue;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new TypeError(
          `D1_INVALID_NUMBER: parameter at index ${i} is not finite`,
        );
      }
      normalized.push(value);
      continue;
    }
    if (typeof value === "string" || value instanceof Uint8Array) {
      normalized.push(value);
      continue;
    }
    throw new TypeError(
      `D1_UNSUPPORTED_PARAM: parameter at index ${i} has unsupported type ${typeof value}`,
    );
  }
  return normalized;
}
