// Postgres access. One interface, two engines:
//   - PGlite (Postgres compiled to WASM) for tests and the single-node Sprite deployment,
//     which needs no separate server and persists to a directory on the Sprite disk.
//   - DATABASE_URL (a real Postgres server, e.g. Neon) when one is configured.
// Everything above this file writes ordinary Postgres SQL, so the swap is a connection
// string, not a rewrite.
import { PGlite } from "@electric-sql/pglite";
import { createRequire } from "node:module";
import { SCHEMA_SQL } from "./schema.ts";

export type Row = Record<string, any>;

export interface DB {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T | null>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: DB) => Promise<T>): Promise<T>;
  engine(): string;
  close(): Promise<void>;
  /** Wake listeners when work arrives. Optional: an embedded engine cannot LISTEN. */
  notify?(channel: string, payload: string): Promise<void>;
  listen?(channel: string, onNotify: (payload: string) => void): Promise<() => Promise<void>>;
}

function wrap(runner: {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
  exec?: (sql: string) => Promise<unknown>;
}): DB {
  const db: DB = {
    async query(sql, params = []) {
      const r = await runner.query(sql, params as any[]);
      return r.rows as any[];
    },
    async one(sql, params = []) {
      const rows = await db.query(sql, params);
      return (rows[0] as any) ?? null;
    },
    async exec(sql) {
      if (runner.exec) await runner.exec(sql);
      else await runner.query(sql, []);
    },
    async tx(fn) {
      // PGlite serialises statements; a transaction wrapper keeps multi-statement writes atomic.
      await db.exec("begin");
      try {
        const out = await fn(db);
        await db.exec("commit");
        return out;
      } catch (err) {
        await db.exec("rollback");
        throw err;
      }
    },
    engine: () => "pglite",
    async notify(channel, payload) {
      await db.query("select pg_notify($1,$2)", [channel, payload]);
    },
    // No LISTEN in an embedded engine: callers fall back to polling.
    async close() {},
  };
  return db;
}

export async function openDb(opts: { dir?: string; url?: string } = {}): Promise<DB> {
  if (opts.url) {
    // A server-backed Postgres. Kept behind the same interface; the driver is optional so the
    // default deployment carries no extra dependency.
    const require = createRequire(import.meta.url);
    const pg = (() => {
      try {
        return require("pg");
      } catch {
        return null;
      }
    })();
    if (!pg) throw new Error("DATABASE_URL is set but the 'pg' package is not installed");
    // The worker runs several lanes at once and each lane opens a transaction while it runs
    // other queries; a small pool deadlocks under that pattern (a lane holds a client while
    // waiting for another). One client is also held by the LISTEN connection.
    const pool = new pg.Pool({ connectionString: opts.url, max: 12 });
    const db: DB = {
      async query(sql, params = []) {
        const r = await pool.query(sql, params as any[]);
        return r.rows;
      },
      async one(sql, params = []) {
        const r = await pool.query(sql, params as any[]);
        return r.rows[0] ?? null;
      },
      async exec(sql) {
        await pool.query(sql);
      },
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query("begin");
          const scoped: DB = {
            query: async (s, p = []) => (await client.query(s, p as any[])).rows,
            one: async (s, p = []) => (await client.query(s, p as any[])).rows[0] ?? null,
            exec: async (s) => void (await client.query(s)),
            tx: async (f) => f(scoped),
            engine: () => "postgres",
            close: async () => {},
          };
          const out = await fn(scoped);
          await client.query("commit");
          return out;
        } catch (err) {
          await client.query("rollback");
          throw err;
        } finally {
          client.release();
        }
      },
      engine: () => "postgres",
      async notify(channel, payload) {
        await pool.query("select pg_notify($1,$2)", [channel, payload]);
      },
      async listen(channel, onNotify) {
        const client = await pool.connect();
        client.on("notification", (msg: { channel?: string; payload?: string }) => {
          if (msg.channel === channel) onNotify(msg.payload ?? "");
        });
        await client.query(`listen ${channel}`);
        return async () => {
          try {
            await client.query(`unlisten ${channel}`);
          } finally {
            client.release();
          }
        };
      },
      close: async () => void (await pool.end()),
    };
    await migrate(db);
    return db;
  }

  const pglite = opts.dir ? await PGlite.create({ dataDir: opts.dir }) : await PGlite.create();
  const db = wrap(pglite as any);
  (db as any).close = async () => void (await pglite.close());
  await migrate(db);
  return db;
}

export async function migrate(db: DB) {
  await db.exec("begin");
  try {
    await db.exec(SCHEMA_SQL);
    await db.exec("commit");
  } catch (err) {
    await db.exec("rollback");
    throw err;
  }
}
