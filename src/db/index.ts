import { drizzle as drizzleD1, type AnyD1Database } from "drizzle-orm/d1";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { drizzle as drizzleProxy } from "drizzle-orm/sqlite-proxy";
import type { SQLInputValue } from "node:sqlite";
import { createD1Adapter, type D1DatabaseLike } from "@/db/adapters/d1";
import { createNodeSqliteAdapter } from "@/db/adapters/node-sqlite";
import { assertD1SafeParams, type DbBatchPort } from "@/db/batch";
import * as schema from "@/db/schema";
import { getEnv } from "@/lib/env";

export type {
  BatchableStatement,
  BatchResultItem,
  DbBatchPort,
  DbParam,
} from "@/db/batch";
export { assertD1SafeParams } from "@/db/batch";

export type Database = BaseSQLiteDatabase<"async", unknown, typeof schema>;

export interface FintechDbHandle {
  db: Database;
  batch: DbBatchPort;
  close: () => void;
}

const globalForDb = globalThis as unknown as {
  __fintechLocalHandle?: FintechDbHandle;
};

/**
 * Binds Drizzle + `DbBatchPort` to a Cloudflare D1 binding (`env.DB`) in prod.
 */
export function createD1Db(d1: AnyD1Database & D1DatabaseLike): FintechDbHandle {
  return {
    db: drizzleD1(d1, { schema }) as unknown as Database,
    batch: createD1Adapter(d1),
    close: () => {
      // D1 Worker bindings are managed by the runtime.
    },
  };
}

/**
 * Opens a local Node 24 `node:sqlite` DB backed by a single `DbBatchPort` +
 * Drizzle `sqlite-proxy`. Rejects raw JS `bigint` bindings identically to D1 (`FD-002`).
 */
export function createLocalDb(databaseUrl: string): FintechDbHandle {
  const adapter = createNodeSqliteAdapter(databaseUrl);

  const db = drizzleProxy(
    async (sqlText, params, method) => {
      const safe = assertD1SafeParams(params) as SQLInputValue[];
      const stmt = adapter.client.prepare(sqlText);
      if (method === "run") {
        const info = stmt.run(...safe);
        return {
          rows: [],
          changes: Number(info.changes),
          lastInsertRowid: Number(info.lastInsertRowid),
        };
      }
      stmt.setReturnArrays(true);
      if (method === "get") {
        return { rows: stmt.get(...safe) as unknown as unknown[] };
      }
      return { rows: stmt.all(...safe) as unknown as unknown[][] };
    },
    async (queries) => {
      const results = await adapter.port.executeBatch(
        queries.map((q) => ({ sql: q.sql, params: assertD1SafeParams(q.params) })),
      );
      return results.map((r) => ({
        rows: [],
        changes: r.changes,
        lastInsertRowid: r.lastInsertRowid ?? undefined,
      }));
    },
    { schema },
  ) as unknown as Database;

  return {
    db,
    batch: adapter.port,
    close: () => adapter.close(),
  };
}

function getLocalHandle(): FintechDbHandle {
  if (!globalForDb.__fintechLocalHandle) {
    globalForDb.__fintechLocalHandle = createLocalDb(getEnv().DATABASE_URL);
  }
  return globalForDb.__fintechLocalHandle;
}

export function getDb(): Database {
  return getLocalHandle().db;
}

export function getBatchPort(): DbBatchPort {
  return getLocalHandle().batch;
}

export function closeLocalDb(): void {
  if (globalForDb.__fintechLocalHandle) {
    globalForDb.__fintechLocalHandle.close();
    globalForDb.__fintechLocalHandle = undefined;
  }
}
