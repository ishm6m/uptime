import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** Minimal query surface shared by node-postgres and PGlite. */
export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** Multi-statement SQL without parameters (migrations). */
  exec(text: string): Promise<void>;
}
export interface Db extends Sql {
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  kind: "pg" | "pglite";
}

type Rows = { rows: unknown[] };

async function createPg(url: string): Promise<Db> {
  const { Pool, types } = await import("pg");
  types.setTypeParser(20, (v: string) => Number(v)); // int8 → number (counts)
  types.setTypeParser(1700, (v: string) => Number(v)); // numeric → number (costs)
  const pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_SIZE ?? 10) });
  // An idle client dropped by the server (restart, failover) must not crash the process; the pool reconnects.
  pool.on("error", (e) => console.error("[db] idle client error:", e.message));
  const run = async <T>(c: { query: (t: string, p?: unknown[]) => Promise<Rows> }, t: string, p?: unknown[]) =>
    (await c.query(t, p)).rows as T[];
  return {
    kind: "pg",
    query: (t, p) => run(pool, t, p),
    exec: async (t) => void (await pool.query(t)),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: (t, p) => run(client, t, p), exec: async (t) => void (await client.query(t)) });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createPglite(dataDir?: string): Promise<Db> {
  const { PGlite, types } = await import("@electric-sql/pglite");
  const pg = new PGlite(dataDir, {
    parsers: { [types.INT8]: (v: string) => Number(v), [types.NUMERIC]: (v: string) => Number(v) },
  });
  await pg.waitReady;
  // PGlite is one connection: serialize transactions so queries never interleave with an open one.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  return {
    kind: "pglite",
    query: (t, p) => serial(async () => (await pg.query(t, p)).rows as never),
    exec: (t) => serial(async () => void (await pg.exec(t))),
    transaction: (fn) =>
      serial(() =>
        pg.transaction((tx) =>
          fn({ query: async (t, p) => (await tx.query(t, p)).rows as never, exec: async (t) => void (await tx.exec(t)) }),
        ),
      ),
    close: () => pg.close(),
  };
}

const g = globalThis as unknown as { __uptimeDb?: Promise<Db> };

/** Process-wide database. Postgres when DATABASE_URL is set, otherwise PGlite on disk. */
export function db(): Promise<Db> {
  if (!g.__uptimeDb) {
    const url = process.env.DATABASE_URL;
    g.__uptimeDb = (async () => {
      const d = url ? await createPg(url) : await createPglite(process.env.PGLITE_DIR ?? path.join(/* turbopackIgnore: true */ process.cwd(), ".data/pglite"));
      await migrate(d);
      return d;
    })();
    g.__uptimeDb.catch(() => (g.__uptimeDb = undefined));
  }
  return g.__uptimeDb;
}

/** Fresh database for tests: in-memory PGlite, or a wiped real Postgres when TEST_DATABASE_URL is set. */
export async function createTestDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  const d = url ? await createPg(url) : await createPglite();
  if (url) await d.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await migrate(d);
  return d;
}

/** Swap the process-wide db (tests). */
export function setDb(d: Db) {
  g.__uptimeDb = Promise.resolve(d);
}

export async function migrate(d: Db) {
  await d.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const dir = path.join(process.cwd(), "migrations");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const done = new Set((await d.query<{ name: string }>(`SELECT name FROM schema_migrations`)).map((r) => r.name));
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = await readFile(path.join(dir, f), "utf8");
    await d.transaction(async (tx) => {
      // web, worker and migrate may start together: serialize, then re-check inside the lock
      if (d.kind === "pg") await tx.query(`SELECT pg_advisory_xact_lock(727274)`);
      if ((await tx.query(`SELECT 1 FROM schema_migrations WHERE name=$1`, [f])).length) return;
      await tx.exec(sql);
      await tx.query(`INSERT INTO schema_migrations(name) VALUES ($1)`, [f]);
    });
  }
}

/**
 * Run fn as the tenant role with RLS bound to one workspace.
 * Every user-facing and MCP read/write goes through here.
 */
export async function withWorkspace<T>(workspaceId: string, fn: (tx: Sql) => Promise<T>): Promise<T> {
  const d = await db();
  return d.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE uptime_app`);
    await tx.query(`SELECT set_config('app.workspace_id', $1, true)`, [workspaceId]);
    return fn(tx);
  });
}

/** Owner role, bypasses RLS: auth lookups, webhook routing, job claiming. Keep usage small. */
export async function asSystem<T>(fn: (sql: Db) => Promise<T>): Promise<T> {
  return fn(await db());
}
