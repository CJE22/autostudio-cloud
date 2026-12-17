// Separate background worker process (use with JOB_RUNNER=external, e.g. with Supabase or in the cloud).
import { db } from "@/lib/db";
import { startRunner } from "@/lib/jobs/runner";

const d = await db();
if (d.mode === "embedded") {
  console.error("The local database can only be opened by one process. With the local database the web server runs jobs itself; use `npm run worker` with Supabase (DATABASE_URL).");
  process.exit(1);
}
const r = startRunner(d);
console.log("Worker running. Ctrl+C to stop.");
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, async () => { await r.stop(); await d.close(); process.exit(0); });
