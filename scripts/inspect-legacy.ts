// READ-ONLY inspection of the original AutoStudio (it must be running). Only GET requests are made; nothing in the
// original app is changed or copied. Writes counts and field lists (no customer records) to data/migration/.
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/env";

const BASE = (process.env.LEGACY_AUTOSTUDIO_URL ?? "http://127.0.0.1:8765").replace(/\/$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) { console.error("Only a local AutoStudio address is allowed."); process.exit(1); }

async function get(p: string): Promise<any> {
  const r = await fetch(BASE + p, { method: "GET", signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
  return r.json();
}
const count = (x: any) => Array.isArray(x) ? x.length : Array.isArray(x?.items) ? x.items.length : null;
const fields = (x: any) => { const a = Array.isArray(x) ? x : x?.items; return a?.length ? Object.keys(a[0]).sort() : []; };

const sys = await get("/api/system");
const clients = await get("/api/clients/list?group=all&q=&lite=true");
const favorites = await get("/api/favorites?q=&sort=priority");
const backgrounds = await get("/api/backgrounds");
const experiments = await get("/api/quality/experiments");
const projects = await get("/api/projects");

const stageCounts: Record<string, number> = {};
for (const c of clients.items ?? []) stageCounts[c.stage] = (stageCounts[c.stage] ?? 0) + 1;

const report = {
  inspected_at: new Date().toISOString(),
  source: BASE,
  legacy_version: sys.app_version,
  summary: {
    dealerships_by_status: sys.lead_counts,
    engaged_dealerships_by_stage: stageCounts,
    favorites: count(favorites),
    photos_by_status: sys.photo_counts,
    projects: count(projects),
    backgrounds: count(backgrounds),
    autolearn_experiments: count(experiments),
    permission_scopes: Object.keys(sys.permission_scopes ?? {}),
    authorization_bases: Object.keys(sys.auth_basis ?? {}),
  },
  fields: { dealership: fields(clients), favorite: fields(favorites), background: fields(backgrounds) },
  recommendation: {
    migrate: ["dealerships (deduplicated by domain)", "saved/liked/rejected decisions", "contact log and follow-ups",
      "recorded permissions with their evidence", "revenue records", "background assets you own",
      "AutoLearn experiment outcomes (as read-only history)", "photography reference notes"],
    do_not_migrate: ["experimental models (RF-DETR, SAM, BiRefNet, OpenVINO lab)", "lab/benchmark tables",
      "AutoTest runs", "generated thumbnails and caches"],
    needs_your_approval: "The actual import is a separate step and runs only when you approve it.",
  },
};
const out = path.join(dataDir(), "migration");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "legacy-inventory.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.summary, null, 2));
console.log(`\nSaved to ${path.join(out, "legacy-inventory.json")} (read-only inspection; the original AutoStudio was not changed).`);
