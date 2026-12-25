/**
 * Two database drivers behind one tiny interface.
 *
 * SQLite ships inside Node, so local use needs no setup. Postgres (Supabase,
 * Neon or any other) is used when DATABASE_URL is set.
 */

import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Pool } from "pg";
import { ensureDataDir, isServerless } from "@/lib/config/runtime";

export type Param = string | number | null;
export type Row = Record<string, unknown>;

export interface Db {
  kind: "sqlite" | "postgres";
  /** SQL uses ? placeholders in both drivers. */
  query<T = Row>(sql: string, params?: Param[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export function openSqlite(file?: string): Db {
  // Loaded through process so bundlers leave the built-in module alone.
  const sqlite = process.getBuiltinModule?.("node:sqlite") as
    | typeof import("node:sqlite")
    | undefined;
  if (!sqlite) {
    throw new Error("ModelRoute needs Node.js 22.13 or newer for local storage.");
  }
  const target = file ?? path.join(/* turbopackIgnore: true */ ensureDataDir(), "modelroute.db");
  const db: DatabaseSync = new sqlite.DatabaseSync(target);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  return {
    kind: "sqlite",
    async query<T>(sql: string, params: Param[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
    async exec(sql) {
      db.exec(sql);
    },
    async close() {
      db.close();
    },
  };
}

export const toNumberedParams = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};

export async function openPostgres(connectionString: string): Promise<Db> {
  const { default: pg } = await import("pg");
  const url = new URL(connectionString);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const wantsVerified = ["verify-full", "verify-ca"].includes(
    url.searchParams.get("sslmode") ?? "",
  );
  const disabled = url.searchParams.get("sslmode") === "disable";
  // pg lets sslmode in the URL override the ssl option, so take it out.
  url.searchParams.delete("sslmode");
  // Connecting to a distant database takes over a second, so a server that
  // stays up keeps its connections, and has one for each query on a page.
  // Serverless copies are many and short-lived, so each takes only a few.
  const lasting = !isServerless();
  const max = lasting ? 8 : 3;
  const pool: Pool = new pg.Pool({
    connectionString: url.toString(),
    max,
    idleTimeoutMillis: lasting ? 30 * 60_000 : 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 60_000,
    // A connection lost while the computer slept would otherwise hang the page.
    query_timeout: 15_000,
    connectionTimeoutMillis: 8_000,
    // Hosted poolers commonly use a private certificate authority. Use
    // sslmode=verify-full to check the certificate.
    ssl: local || disabled ? undefined : { rejectUnauthorized: wantsVerified },
  });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", () => undefined);
  if (lasting) {
    // Open them all now. A real query reports it if the database is down.
    void Promise.allSettled(Array.from({ length: max }, () => pool.query("SELECT 1")));
  }
  return {
    kind: "postgres",
    async query<T>(sql: string, params: Param[] = []) {
      const result = await pool.query(toNumberedParams(sql), params);
      return result.rows as T[];
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async close() {
      await pool.end();
    },
  };
}
