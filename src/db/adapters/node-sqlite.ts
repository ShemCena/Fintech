import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  assertD1SafeParams,
  type BatchableStatement,
  type BatchResultItem,
  type DbBatchPort,
  type DbParam,
} from "@/db/batch";

export interface NodeSqliteAdapterHandle {
  port: DbBatchPort;
  client: DatabaseSync;
  rawExec: (sqlText: string) => void;
  close: () => void;
}

function resolveLocalSqlitePath(databaseUrl: string): string {
  const trimmed = databaseUrl.trim();
  if (trimmed === ":memory:") {
    return ":memory:";
  }
  if (!trimmed.startsWith("file:")) {
    throw new Error(
      "DATABASE_URL must be ':memory:' or start with 'file:' (e.g. file:./.data/fintech.sqlite)",
    );
  }
  const withoutScheme = trimmed.slice("file:".length);
  const pathPart = withoutScheme.split("?")[0] ?? "";
  if (!pathPart) {
    throw new Error("DATABASE_URL file: path must not be empty");
  }
  if (pathPart === ":memory:") {
    return ":memory:";
  }
  if (withoutScheme.startsWith("//")) {
    return fileURLToPath(trimmed);
  }
  return isAbsolute(pathPart)
    ? pathPart
    : resolve(/*turbopackIgnore: true*/ process.cwd(), pathPart);
}

/**
 * Local Node 24 `node:sqlite` implementation of `DbBatchPort`.
 * Wraps `executeBatch()` in `BEGIN IMMEDIATE ... COMMIT / ROLLBACK` to mirror
 * D1's single-round-trip atomic batch semantics, while rejecting raw JS `bigint`
 * params identically to production D1 (`FD-002`).
 */
export function createNodeSqliteAdapter(databaseUrl: string): NodeSqliteAdapterHandle {
  const targetPath = resolveLocalSqlitePath(databaseUrl);
  if (targetPath !== ":memory:") {
    mkdirSync(dirname(targetPath), { recursive: true });
  }
  const client = new DatabaseSync(targetPath);
  client.exec("PRAGMA foreign_keys = ON;");
  client.exec("PRAGMA busy_timeout = 5000;");
  if (targetPath !== ":memory:") {
    client.exec("PRAGMA journal_mode = WAL;");
  }

  const port: DbBatchPort = {
    driver: "node-sqlite",
    async executeBatch(
      statements: readonly BatchableStatement[],
    ): Promise<readonly BatchResultItem[]> {
      if (statements.length === 0) {
        return [];
      }
      // Pre-validate every param before opening the write lock so D1 parity fails early.
      const prepared = statements.map((statement) => ({
        sql: statement.sql,
        params: assertD1SafeParams(statement.params) as SQLInputValue[],
      }));

      client.exec("BEGIN IMMEDIATE;");
      try {
        const results: BatchResultItem[] = [];
        for (const item of prepared) {
          const stmt = client.prepare(item.sql);
          const info = stmt.run(...item.params);
          results.push({
            changes: Number(info.changes),
            lastInsertRowid:
              info.lastInsertRowid !== undefined
                ? Number(info.lastInsertRowid)
                : null,
          });
        }
        client.exec("COMMIT;");
        return results;
      } catch (err) {
        try {
          client.exec("ROLLBACK;");
        } catch {
          // Ignore rollback errors if SQLite already aborted the transaction.
        }
        throw err;
      }
    },
    async queryAll<T>(
      sqlText: string,
      params?: readonly DbParam[],
    ): Promise<T[]> {
      const safe = assertD1SafeParams(params) as SQLInputValue[];
      const stmt = client.prepare(sqlText);
      return stmt.all(...safe) as T[];
    },
    async queryFirst<T>(
      sqlText: string,
      params?: readonly DbParam[],
    ): Promise<T | null> {
      const safe = assertD1SafeParams(params) as SQLInputValue[];
      const stmt = client.prepare(sqlText);
      const row = stmt.get(...safe) as T | undefined;
      return row ?? null;
    },
  };

  return {
    port,
    client,
    rawExec: (sqlText: string) => {
      client.exec(sqlText);
    },
    close: () => {
      client.close();
    },
  };
}
