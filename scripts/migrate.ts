// Applies the SQL migrations to the configured database (Supabase if DATABASE_URL is set, else the local one).
import { openDb } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";

let d;
try { d = await openDb(); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
try {
  const applied = await migrate(d);
  console.log(`Database (${d.mode}): ${applied.length ? "applied " + applied.join(", ") : "already up to date"}`);
} finally { await d.close(); }
