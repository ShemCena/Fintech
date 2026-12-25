import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createD1Adapter, type D1DatabaseLike, type D1PreparedStatementLike } from "@/db/adapters/d1";
import { createNodeSqliteAdapter } from "@/db/adapters/node-sqlite";
import type { DbBatchPort } from "@/db/batch";
import { runMigrations } from "../../scripts/migrate.mjs";

export interface ParityDriverFixture {
  readonly name: "node-sqlite" | "d1-strict-sim";
  readonly port: DbBatchPort;
  rawExec(sqlText: string): Promise<void>;
  reset(): Promise<void>;
  dispose(): Promise<void>;
}

const TX_CONTROL_RE = /^\s*(BEGIN|COMMIT|ROLLBACK|END|SAVE\s*POINT|RELEASE)\b/i;

function wrapAsD1Error(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  // Cloudflare D1 wraps SQLite errors into `Error("D1_ERROR: ...")` without `err.code`.
  return new Error(`D1_ERROR: ${message}`);
}

/**
 * Creates a strict Cloudflare D1 simulator over an isolated `node:sqlite` DB:
 * - Rejects raw transaction control statements (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`)
 * - Rejects native JS `bigint` bind parameters
 * - Runs `batch()` atomically (rollback all on any error)
 * - Wraps errors into `D1_ERROR: ...` with no `err.code` property
 */
function createD1StrictSim(client: DatabaseSync): D1DatabaseLike {
  const assertNoTxControl = (sqlText: string) => {
    const normalized = sqlText.replace(/--.*$/gm, "").trim();
    if (TX_CONTROL_RE.test(normalized)) {
      throw new Error(
        "D1_ERROR: To execute a transaction, please use db.batch() instead of raw transaction control SQL",
      );
    }
  };

  const assertNoBigInt = (values: unknown[]) => {
    for (let i = 0; i < values.length; i += 1) {
      if (typeof values[i] === "bigint") {
        throw new Error(
          `D1_TYPE_ERROR: Type 'bigint' not supported for value at index ${i}`,
        );
      }
    }
  };

  const makeStmt = (query: string, boundValues: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      assertNoBigInt(values);
      return makeStmt(query, values);
    },
    async all<T = Record<string, unknown>>() {
      assertNoTxControl(query);
      try {
        const stmt = client.prepare(query);
        return { results: stmt.all(...(boundValues as SQLInputValue[])) as T[] };
      } catch (err) {
        throw wrapAsD1Error(err);
      }
    },
    async first<T = Record<string, unknown>>() {
      assertNoTxControl(query);
      try {
        const stmt = client.prepare(query);
        const row = stmt.get(...(boundValues as SQLInputValue[])) as T | undefined;
        return row ?? null;
      } catch (err) {
        throw wrapAsD1Error(err);
      }
    },
  });

  // Store bound specs directly so batch() can execute statements sequentially inside an internal rollback scope.
  type InternalStmt = D1PreparedStatementLike & { __query: string; __values: unknown[] };
  const makeInternalStmt = (query: string, values: unknown[] = []): InternalStmt => {
    const base = makeStmt(query, values);
    return {
      ...base,
      __query: query,
      __values: values,
      bind(...nextValues: unknown[]) {
        assertNoBigInt(nextValues);
        return makeInternalStmt(query, nextValues);
      },
    };
  };

  return {
    prepare(query: string) {
      return makeInternalStmt(query);
    },
    async batch(statements: D1PreparedStatementLike[]) {
      for (const s of statements) {
        assertNoTxControl((s as InternalStmt).__query);
      }
      client.exec("BE" + "GIN;");
      try {
        const results = statements.map((s) => {
          const item = s as InternalStmt;
          const stmt = client.prepare(item.__query);
          const info = stmt.run(...(item.__values as SQLInputValue[]));
          return {
            meta: {
              changes: Number(info.changes),
              last_row_id:
                info.lastInsertRowid !== undefined
                  ? Number(info.lastInsertRowid)
                  : null,
            },
          };
        });
        client.exec("COM" + "MIT;");
        return results;
      } catch (err) {
        try {
          client.exec("ROLL" + "BACK;");
        } catch {
          // Ignore if SQLite already aborted.
        }
        throw wrapAsD1Error(err);
      }
    },
  };
}

export function createParityFixtures(): ParityDriverFixture[] {
  const migrationsDir = resolve(process.cwd(), "src/db/migrations");

  const makeFixture = (name: "node-sqlite" | "d1-strict-sim"): ParityDriverFixture => {
    let tempDir = "";
    let dbPath = "";
    let cleanup: () => void = () => {};
    let execFn: (sqlText: string) => void = () => {};
    let activePort!: DbBatchPort;

    const init = () => {
      tempDir = mkdtempSync(join(tmpdir(), `fintech-parity-${name}-`));
      dbPath = join(tempDir, "test.sqlite");
      const url = `file:${dbPath.replace(/\\/g, "/")}`;

      if (name === "node-sqlite") {
        const handle = createNodeSqliteAdapter(url);
        runMigrations(handle.client, migrationsDir);
        activePort = handle.port;
        execFn = (sqlText) => handle.rawExec(sqlText);
        cleanup = () => handle.close();
      } else {
        const client = new DatabaseSync(dbPath);
        client.exec("PRAGMA foreign_keys = ON;");
        client.exec("PRAGMA busy_timeout = 5000;");
        client.exec("PRAGMA journal_mode = WAL;");
        runMigrations(client, migrationsDir);
        activePort = createD1Adapter(createD1StrictSim(client));
        execFn = (sqlText) => client.exec(sqlText);
        cleanup = () => client.close();
      }
    };

    init();

    return {
      name,
      get port() {
        return activePort;
      },
      async rawExec(sqlText: string) {
        execFn(sqlText);
      },
      async reset() {
        cleanup();
        if (tempDir) {
          rmSync(tempDir, { recursive: true, force: true });
        }
        init();
      },
      async dispose() {
        cleanup();
        if (tempDir) {
          rmSync(tempDir, { recursive: true, force: true });
        }
      },
    };
  };

  return [makeFixture("node-sqlite"), makeFixture("d1-strict-sim")];
}
