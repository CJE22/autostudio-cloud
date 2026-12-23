// Research safeguards. Every website request must pass three gates:
//  1. the setting is on right now (read at run time, never cached),
//  2. the job was queued under the CURRENT authorization (a generation number that changes whenever research is
//     switched on or off, so jobs queued earlier - by any version of the app - can never run after a change),
//  3. only one scheduler (a lease in the database) may queue automatic work.
// Switching research off also cancels every queued research job immediately.
import type { Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { researchSettings, type ResearchSettings } from "./index";

export const REUSE_DAYS = 30;     // information verified this recently is reused, not fetched again
const LEASE_MS = 10 * 60_000;

async function save(db: Db, s: ResearchSettings) {
  await db.query("INSERT INTO app_settings (key, value) VALUES ('research', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()", [JSON.stringify(s)]);
}

/** Changes research settings. Turning website checks or discovery on or off starts a new authorization generation;
 *  turning either off cancels its queued jobs at once. */
export async function setResearch(db: Db, change: Partial<ResearchSettings>): Promise<ResearchSettings> {
  const s = await researchSettings(db);
  const before = { checks: s.website_checks, discovery: s.discovery };
  Object.assign(s, change);
  if (before.checks !== s.website_checks || before.discovery !== s.discovery) s.generation = (s.generation ?? 0) + 1;
  await save(db, s);
  if (before.checks && !s.website_checks)
    await db.query("UPDATE jobs SET status = 'cancelled', finished_at = now(), last_error = 'website checks switched off' WHERE kind = 'research.check_site' AND status = 'queued'");
  if (before.discovery && !s.discovery)
    await db.query("UPDATE jobs SET status = 'cancelled', finished_at = now(), last_error = 'discovery switched off' WHERE kind = 'research.discover' AND status = 'queued'");
  return s;
}

/** Gate checked by the job handler immediately before any website request. */
export async function jobAuthorized(db: Db, kind: "research.check_site" | "research.discover", payload: Record<string, unknown>): Promise<string | null> {
  const s = await researchSettings(db);
  if (kind === "research.check_site" && !s.website_checks) return "website checks are switched off";
  if (kind === "research.discover" && !s.discovery) return "discovery is switched off";
  if (payload.gen === undefined || Number(payload.gen) !== Number(s.generation ?? 0)) return "queued under an earlier authorization (settings changed since)";
  if (kind === "research.check_site") {
    const [d] = await db.query<{ is_test: boolean; access_status: string | null }>("SELECT is_test, access_status FROM dealerships WHERE id = $1", [String(payload.id)]);
    if (!d) return "dealership not found";
    if (d.is_test) return "test record: no website is contacted";
    if (["blocked_terms", "blocked_robots"].includes(d.access_status ?? "") && !payload.recheck) return "website refused automated access earlier";
  }
  return null;
}

/** Queues one website check under the current authorization. Recently verified dealerships are skipped. */
export async function queueCheck(db: Db, id: string, o: { batch?: string; priority?: number; force?: boolean } = {}): Promise<"queued" | "off" | "recent" | "test"> {
  const s = await researchSettings(db);
  if (!s.website_checks) return "off";
  const [d] = await db.query<{ is_test: boolean; recent: boolean }>(
    `SELECT is_test, EXISTS (SELECT 1 FROM research_checks c WHERE c.dealership_id = x.id AND c.error IS NULL AND c.started_at > now() - make_interval(days => $2)) recent
     FROM dealerships x WHERE id = $1`, [id, REUSE_DAYS]);
  if (!d || d.is_test) return "test";
  if (d.recent && !o.force) return "recent";
  await enqueue(db, "research.check_site", { id, batch: o.batch ?? null, gen: s.generation ?? 0 },
    { key: `check:${id}:${o.batch ?? new Date().toISOString().slice(0, 10)}:g${s.generation ?? 0}`, maxAttempts: 1, priority: o.priority ?? 1 });
  return "queued";
}

/** Takes one of today's website-check slots (UTC day) in a single atomic statement, so no number of concurrent
 *  workers can run more checks than the daily cap. Returns false when today's cap is used up. */
export async function takeDailySlot(db: Db, cap: number, day = new Date().toISOString().slice(0, 10)): Promise<boolean> {
  if (!(cap > 0)) return false;
  const r = await db.query(
    `INSERT INTO app_settings (key, value) VALUES ('research_day', jsonb_build_object('day', $1::text, 'n', 1))
     ON CONFLICT (key) DO UPDATE SET updated_at = now(), value = CASE WHEN app_settings.value->>'day' = $1::text
         THEN jsonb_build_object('day', $1::text, 'n', (app_settings.value->>'n')::int + 1) ELSE jsonb_build_object('day', $1::text, 'n', 1) END
     WHERE app_settings.value->>'day' IS DISTINCT FROM $1::text OR (app_settings.value->>'n')::int < $2::int
     RETURNING value`, [day, cap]);
  return r.length > 0;
}

export async function slotsUsed(db: Db, day = new Date().toISOString().slice(0, 10)): Promise<number> {
  const r = await db.query<{ value: { day?: string; n?: number } }>("SELECT value FROM app_settings WHERE key = 'research_day'");
  return r[0]?.value?.day === day ? Number(r[0].value.n ?? 0) : 0;
}

/** Only the holder of the scheduler lease may queue automatic research. Returns true when `holder` holds it. */
export async function holdLease(db: Db, holder: string, now = Date.now()): Promise<boolean> {
  const until = new Date(now + LEASE_MS).toISOString();
  await db.query("INSERT INTO app_settings (key, value) VALUES ('research_scheduler', '{}') ON CONFLICT (key) DO NOTHING");
  const r = await db.query(
    `UPDATE app_settings SET value = jsonb_build_object('holder', $1::text, 'until', $2::text), updated_at = now()
     WHERE key = 'research_scheduler' AND (value->>'holder' IS NULL OR value->>'holder' = $1 OR (value->>'until')::timestamptz < $3::timestamptz) RETURNING key`,
    [holder, until, new Date(now).toISOString()]);
  return r.length > 0;
}

/** Verification plan: Strong first, then Potential, then the most promising Awaiting verification, skipping anything
 *  verified in the last REUSE_DAYS days, blocked websites, test records and obviously unsuitable businesses. */
export async function nextToVerify(db: Db, n: number): Promise<string[]> {
  const { TIER_SQL } = await import("@/lib/discover");
  const r = await db.query<{ id: string }>(
    `SELECT x.id FROM dealerships x
     WHERE NOT x.is_test AND x.website IS NOT NULL AND x.stage NOT IN ('rejected', 'lost', 'client')
       AND COALESCE(x.access_status, '') NOT IN ('blocked_terms', 'blocked_robots', 'inactive_website')
       AND x.name !~* '(motorcycle|powersport|harley|camper|\\mrv\\M|marine|boat|trailer|golf cart|leasing|auction)'
       AND NOT EXISTS (SELECT 1 FROM research_checks c WHERE c.dealership_id = x.id AND c.started_at > now() - make_interval(days => $2))
       AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind = 'research.check_site' AND j.status IN ('queued', 'running') AND j.payload->>'id' = x.id::text)
     ORDER BY CASE ${TIER_SQL} WHEN 'strong' THEN 0 WHEN 'potential' THEN 1 WHEN 'awaiting' THEN 2 ELSE 3 END,
       (x.pipeline IS NOT NULL) DESC, (x.inventory_size BETWEEN 15 AND 300) DESC, (x.phone IS NOT NULL) DESC, x.score DESC NULLS LAST
     LIMIT $1`, [n, REUSE_DAYS]);
  return r.map((x) => x.id);
}
