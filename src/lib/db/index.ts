// One database interface for two backends:
//  - "postgres": Supabase (or any Postgres) through DATABASE_URL, server-side only.
//  - "embedded": PGlite, a Postgres-compatible database stored in data/pglite, so the app works before any account
//    is configured. The SQL migrations are identical for both.
import fs from "node:fs";
import path from "node:path";
import { dataDir, dbMode, secret } from "@/lib/env";

export type Row = Record<string, unknown>;
export interface Db {
  mode: "postgres" | "embedded";
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
  /** Run fn inside one transaction; fn receives a Db bound to that transaction. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** Embedded database only: a complete, consistent copy of the database as a compressed archive. */
  dump?(): Promise<Blob>;
}

/** The local database may be opened by only one process at a time; a second one gets a clear message instead of
 *  risking damage. A lock left behind by a process that no longer exists is taken over. */
function lockDir(dir: string): () => void {
  const lock = path.join(dir, "..", path.basename(dir) + ".lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      const release = () => { try { if (fs.readFileSync(lock, "utf8") === String(process.pid)) fs.unlinkSync(lock); } catch { /* gone */ } };
      process.once("exit", release);
      return release;
    } catch {
      const pid = Number(fs.readFileSync(lock, "utf8"));
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
      if (alive) throw new Error(`The local database is already open in another AutoStudio Cloud process (pid ${pid}). Stop it first, or use Supabase for several processes.`);
      fs.unlinkSync(lock);
    }
  }
  throw new Error("Could not lock the local database.");
}

/** Optional diagnostics: AUTOSTUDIO_SLOW_QUERY_MS=50 logs every query that takes at least that long. Off by default. */
const SLOW_MS = Number(process.env.AUTOSTUDIO_SLOW_QUERY_MS) || 0;

async function embedded(dir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const where = dir === ":memory:" ? undefined : dir ?? path.join(dataDir(), "pglite");
  let release = () => {};
  if (where) { fs.mkdirSync(where, { recursive: true }); release = lockDir(where); }
  const pg = where ? new PGlite(where) : new PGlite();
  await pg.waitReady;
  const make = (q: { query: typeof pg.query }): Db => ({
    mode: "embedded",
    async query<T>(text: string, params: unknown[] = []) {
      const t0 = SLOW_MS ? performance.now() : 0;
      const r = await q.query<T>(text, params as never[]);
      if (SLOW_MS) { const ms = performance.now() - t0; if (ms >= SLOW_MS) console.log(`[slow-query] ${ms.toFixed(1)} ms rows=${r.rows.length} ${text.replace(/\s+/g, " ").slice(0, process.env.AUTOSTUDIO_SLOW_QUERY_FULL ? 100000 : 240)}${process.env.AUTOSTUDIO_SLOW_QUERY_FULL ? " PARAMS=" + JSON.stringify(params) : ""}`); }
      return r.rows;
    },
    async tx<T>(fn: (db: Db) => Promise<T>) {
      return pg.transaction(async (t) => fn(make(t as unknown as { query: typeof pg.query })));
    },
    async close() { await pg.close(); release(); },
  });
  const d = make(pg);
  d.dump = async () => (await pg.dumpDataDir("gzip")) as Blob;
  return d;
}

async function postgresDb(url: string): Promise<Db> {
  const { default: postgres } = await import("postgres");
  const sql = postgres(url, { max: 5, idle_timeout: 30, prepare: false, onnotice: () => {} });
  type Q = { unsafe: (t: string, p?: never[]) => Promise<unknown> };
  const make = (q: Q): Db => ({
    mode: "postgres",
    async query<T>(text: string, params: unknown[] = []) {
      return (await q.unsafe(text, params as never[])) as T[];
    },
    async tx<T>(fn: (db: Db) => Promise<T>) {
      return (await sql.begin((t) => fn(make(t as unknown as Q)))) as T;
    },
    async close() { await sql.end({ timeout: 5 }); },
  });
  return make(sql as unknown as Q);
}

export async function openDb(opts: { embeddedDir?: string } = {}): Promise<Db> {
  const url = secret("DATABASE_URL");
  return dbMode() === "postgres" && url && !opts.embeddedDir ? postgresDb(url) : embedded(opts.embeddedDir);
}

// One shared instance per server process (kept on globalThis so dev-mode reloads don't open a second PGlite).
const g = globalThis as unknown as { __asDb?: Promise<Db> };
export function db(): Promise<Db> {
  if (!g.__asDb) {
    g.__asDb = (async () => {
      const d = await openDb();
      const { migrate } = await import("@/lib/db/migrate");
      // if setup fails, close (and unlock) the database so the next attempt can open it instead of reporting a lock
      try { await migrate(d); } catch (e) { await d.close().catch(() => {}); throw e; }
      return d;
    })();
    g.__asDb.catch(() => { g.__asDb = undefined; });
  }
  return g.__asDb;
}
