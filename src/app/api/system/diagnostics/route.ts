// Read-only health and integrity report (local; nothing is sent anywhere): job queue by kind and state, stuck or
// waiting jobs, outside calls that would be duplicates, originals missing on disk, and versions whose files are gone.
// ?verify=1 also re-hashes every original (slow: reads all photos).
import fs from "node:fs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { abs, sha256 } from "@/lib/photo/storage";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const verify = new URL(req.url).searchParams.get("verify") === "1";
  const d = await db();
  if (new URL(req.url).searchParams.get("legacy") === "1") {
    const [r] = await d.query(`SELECT (SELECT count(*)::int FROM dealerships WHERE legacy_id IS NOT NULL) dealerships,
      (SELECT count(DISTINCT legacy_id)::int FROM dealerships WHERE legacy_id IS NOT NULL) distinct_ids,
      (SELECT count(*)::int FROM dealer_listings WHERE legacy_id IS NOT NULL) listings,
      (SELECT count(*)::int FROM dealer_feedback WHERE legacy_id IS NOT NULL) feedback,
      (SELECT count(*)::int FROM research_runs WHERE legacy_id IS NOT NULL) searches,
      (SELECT count(*)::int FROM (SELECT lower(domain) FROM dealerships WHERE domain IS NOT NULL GROUP BY 1 HAVING count(*) > 1) x) duplicate_domains,
      (SELECT count(*)::int FROM dealerships WHERE pipeline IS NOT NULL) prospects`);
    return Response.json(r);
  }
  const jobs = await d.query<{ kind: string; status: string; n: number }>("SELECT kind, status, count(*)::int n FROM jobs GROUP BY kind, status ORDER BY kind, status");
  const waiting = await d.query<{ kind: string; n: number; next_run: string }>(
    "SELECT kind, count(*)::int n, min(run_after)::text next_run FROM jobs WHERE status = 'queued' GROUP BY kind");
  const stuck = await d.query<{ id: number; kind: string; locked_at: string }>(
    "SELECT id, kind, locked_at::text FROM jobs WHERE status = 'running' AND locked_at < now() - interval '15 minutes'");
  const recentFailures = await d.query<{ kind: string; last_error: string; n: number }>(
    "SELECT kind, left(coalesce(last_error, ''), 160) last_error, count(*)::int n FROM jobs WHERE status = 'failed' GROUP BY 1, 2 ORDER BY n DESC LIMIT 20");
  // a successful outside call for the same photo and operation more than once = possible duplicate spending
  const dupCalls = await d.query<{ operation: string; photo_id: string; n: number }>(
    `SELECT u.operation, j.payload->>'photoId' photo_id, count(*)::int n FROM usage_events u JOIN jobs j ON j.id = u.job_id
     WHERE u.ok AND u.provider = 'photoroom' GROUP BY 1, 2 HAVING count(*) > 1 ORDER BY n DESC LIMIT 50`);
  const calls = await d.query<{ day: string; sandbox: boolean; ok: boolean; n: number; units: number; cost: string }>(
    `SELECT created_at::date::text AS day, sandbox, ok, count(*)::int n, sum(units)::int units, sum(cost_usd)::text cost
     FROM usage_events WHERE provider = 'photoroom' AND created_at > now() - interval '7 days' GROUP BY 1, 2, 3 ORDER BY 1`);
  const photos = await d.query<{ id: string; original_path: string; sha256: string }>("SELECT id, original_path, sha256 FROM photos");
  let missingOriginals = 0, changedOriginals = 0;
  for (const p of photos) {
    const f = abs(p.original_path);
    if (!fs.existsSync(f)) { missingOriginals++; continue; }
    if (verify && sha256(fs.readFileSync(f)) !== p.sha256) changedOriginals++;
  }
  const versions = await d.query<{ path: string }>("SELECT path FROM photo_versions");
  const missingVersionFiles = versions.filter((v) => !fs.existsSync(abs(v.path))).length;
  const masks = await d.query<{ path: string }>("SELECT path FROM masks");
  const missingMasks = masks.filter((m) => !fs.existsSync(abs(m.path))).length;
  // independent outline checks per photo and model (for benchmarking against reviewed ground truth)
  const outlineChecks = new URL(req.url).searchParams.get("checks") === "1" ? await d.query<{ photo_id: string; model: string; flags: string[]; extra_share: string; missing_share: string; ms: number; rss_mb: number | null }>(
    "SELECT photo_id, model, flags, extra_share, missing_share, ms, rss_mb FROM outline_checks ORDER BY photo_id, model") : undefined;
  // Photoroom-native comparison data: unwatermarked live results and Photoroom's own uncertainty score per outline
  const cmp = new URL(req.url).searchParams.get("compare") === "1";
  const native = cmp ? await d.query<{ photo_id: string; name: string; original_path: string; provider: string; path: string; params: unknown }>(
    `SELECT v.photo_id, p.original_name name, p.original_path, v.provider, v.path, v.params FROM photo_versions v JOIN photos p ON p.id = v.photo_id
     WHERE v.provider LIKE 'photoroom-live%' OR (v.provider = 'hybrid-photoroom-shadow' AND NOT v.sandbox) ORDER BY v.created_at`) : undefined;
  const uncertainty = cmp ? await d.query<{ photo_id: string; name: string; provider: string; uncertainty: string }>(
    "SELECT m.photo_id, p.original_name name, m.provider, m.uncertainty FROM masks m JOIN photos p ON p.id = m.photo_id WHERE m.uncertainty IS NOT NULL") : undefined;
  return NextResponse.json({ outlineChecks, native, uncertainty,
    jobs, waiting, stuck, recentFailures, duplicateCalls: dupCalls, photoroomCalls7d: calls,
    integrity: { photos: photos.length, missingOriginals, changedOriginals: verify ? changedOriginals : "not checked (add ?verify=1)",
      versions: versions.length, missingVersionFiles, masks: masks.length, missingMasks },
  });
}
