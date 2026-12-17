// Shows which settings are present WITHOUT printing any secret value.
import { PROVIDERS } from "@/lib/providers";
import { dbMode, SECRET_NAMES, isSet } from "@/lib/env";

console.log(`Database: ${dbMode() === "postgres" ? "Supabase/Postgres (DATABASE_URL)" : "local embedded database"}`);
for (const n of SECRET_NAMES) console.log(`  ${isSet(n) ? "set    " : "missing"}  ${n}`);
console.log("");
for (const p of PROVIDERS) { const r = p.readiness(); console.log(`${p.name.padEnd(32)} ${r.state.padEnd(20)} ${r.note}`); }
