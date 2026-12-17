// Applies supabase/migrations/*.sql in name order, once each, recording them in schema_migrations.
// The same files can be applied to a Supabase project (npm run db:migrate with DATABASE_URL set).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Db } from "@/lib/db";

export function migrationsDir(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "supabase", "migrations");
}

export async function migrate(db: Db, dir = migrationsDir()): Promise<string[]> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Map((await db.query<{ name: string; sha256: string }>("SELECT name, sha256 FROM schema_migrations"))
    .map((r) => [r.name, r.sha256]));
  const applied: string[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const sha = crypto.createHash("sha256").update(text).digest("hex");
    if (done.has(f)) {
      if (done.get(f) !== sha) throw new Error(`Migration ${f} was changed after it was applied. Add a new migration instead.`);
      continue;
    }
    await db.tx(async (t) => {
      for (const stmt of splitSql(text)) await t.query(stmt);
      await t.query("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [f, sha]);
    });
    applied.push(f);
  }
  return applied;
}

/** Split on semicolons outside quotes, comments and $$ blocks. */
export function splitSql(text: string): string[] {
  const out: string[] = [];
  let cur = "", i = 0, inS = false, inDollar = false;
  while (i < text.length) {
    const c = text[i], two = text.slice(i, i + 2);
    if (!inS && !inDollar && two === "--") { const j = text.indexOf("\n", i); i = j < 0 ? text.length : j; continue; }
    if (!inS && two === "$$") { inDollar = !inDollar; cur += two; i += 2; continue; }
    if (!inDollar && c === "'") inS = !inS;
    if (!inS && !inDollar && c === ";") { if (cur.trim()) out.push(cur.trim()); cur = ""; i++; continue; }
    cur += c; i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
