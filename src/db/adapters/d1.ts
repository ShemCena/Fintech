import {
  assertD1SafeParams,
  type BatchableStatement,
  type BatchResultItem,
  type DbBatchPort,
  type DbParam,
} from "@/db/batch";

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface D1ResultLike {
  meta?: {
    changes?: number;
    last_row_id?: number | null;
  };
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<D1ResultLike[]>;
}

/**
 * Production Cloudflare D1 adapter implementing `DbBatchPort`.
 * Uses `env.DB.batch([...])` exclusively — zero manual SQL transaction statements.
 */
export function createD1Adapter(d1: D1DatabaseLike): DbBatchPort {
  return {
    driver: "d1",
    async executeBatch(
      statements: readonly BatchableStatement[],
    ): Promise<readonly BatchResultItem[]> {
      if (statements.length === 0) {
        return [];
      }
      const bound = statements.map((statement) => {
        const safe = assertD1SafeParams(statement.params);
        return d1.prepare(statement.sql).bind(...safe);
      });
      const results = await d1.batch(bound);
      return results.map((res) => ({
        changes: Number(res.meta?.changes ?? 0),
        lastInsertRowid:
          res.meta?.last_row_id !== undefined && res.meta?.last_row_id !== null
            ? Number(res.meta.last_row_id)
            : null,
      }));
    },
    async queryAll<T>(
      sqlText: string,
      params?: readonly DbParam[],
    ): Promise<T[]> {
      const safe = assertD1SafeParams(params);
      const res = await d1.prepare(sqlText).bind(...safe).all<T>();
      return res.results ?? [];
    },
    async queryFirst<T>(
      sqlText: string,
      params?: readonly DbParam[],
    ): Promise<T | null> {
      const safe = assertD1SafeParams(params);
      return d1.prepare(sqlText).bind(...safe).first<T>();
    },
  };
}
