// Representative collection test (approved 28 Dec 2026): queue one stage of free sandbox renders, or read progress.
// Local only. Each render is queued once (a repeated request queues nothing new). Paid test renders only with the
// confirmation for Casey's authorization of 28 Dec 2026 23:25 (up to 100 existing credits, within the monthly limit);
// a test already rendered (free or paid) is never sent again, and its queued free job is cancelled when it goes paid.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { MUST_FLAG, TEST_PLAN } from "@/lib/photo/collections";
import { TEST_PROVIDER, vehicleGuard } from "@/lib/photo/collection-test";

export const dynamic = "force-dynamic";
const PAID_CONFIRM = "paid-test-credits-authorized-2026-12-28";
const local = (req: Request) => ["127.0.0.1", "localhost", "::1"].includes(new URL(req.url).hostname);

export async function GET(req: Request) {
  if (!local(req)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const d = await db();
  const jobs = await d.query<{ test: string; status: string; attempts: number; last_error: string | null; run_after: string }>(
    "SELECT payload->>'testId' test, kind, status, attempts, last_error, run_after FROM jobs WHERE kind IN ('photo.collection_test', 'photo.collection_test_paid') ORDER BY id");
  const versions = await d.query<{ test: string; id: string; ms: number; review: string | null }>(
    `SELECT v.params->>'testId' test, v.id, (v.params->>'ms')::int ms, v.params->>'billing' billing, v.params->'credits' credits,
       (SELECT r.verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY r.created_at DESC LIMIT 1) review
     FROM photo_versions v WHERE v.provider = $1`, [TEST_PROVIDER]);
  const paid = (await d.query<{ value: unknown }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value ?? null;
  return NextResponse.json({ planned: TEST_PLAN.length, jobs, versions, paid, twoVehicleGuard: { photo: MUST_FLAG.photo, stoppedBecause: await vehicleGuard(d, MUST_FLAG.photoId) } });
}

export async function POST(req: Request) {
  if (!local(req)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b.action === "conditions") {
    // local analysis only (SigLIP + measurements on this computer): no external call, no credits
    const d = await db();
    const ids = [...new Set(TEST_PLAN.map((t) => t.photoId))];
    let n = 0;
    for (const id of ids) if ((await enqueue(d, "siglip.scene", { photoId: id }, { key: `scene:${id}`, maxAttempts: 2, priority: 6 })).created) n++;
    return NextResponse.json({ photos: ids.length, queued: n });
  }
  if (b.mode === "paid") {
    if (b.confirm !== PAID_CONFIRM) return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const stage = Number(b.stage);
    const items = TEST_PLAN.filter((t) => t.stage === stage);
    if (!items.length) return NextResponse.json({ error: "unknown stage" }, { status: 400 });
    const d = await db();
    await d.query(`INSERT INTO app_settings (key, value) VALUES ('collection_paid_authorization', $1) ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify({ max: 100, used: 0, done: [], authorized: "2026-12-28T23:25-05:00", by: "Casey",
        terms: "Up to 100 existing paid Photoroom credits for photography testing, within the existing monthly spending limit. No purchases, upgrades or other paid APIs." })]);
    const queued: string[] = [], skipped: string[] = [];
    for (const t of items) {
      const done = await d.query("SELECT 1 FROM photo_versions WHERE photo_id = $1 AND provider = $2 AND params->>'testId' = $3", [t.photoId, TEST_PROVIDER, t.id]);
      if (done.length) { skipped.push(t.id); continue; }
      await d.query("UPDATE jobs SET status = 'cancelled', last_error = 'Replaced by a paid test render (authorized 28 Dec 2026)' WHERE kind = 'photo.collection_test' AND status = 'queued' AND payload->>'testId' = $1", [t.id]);
      const r = await enqueue(d, "photo.collection_test_paid", { testId: t.id, photoId: t.photoId }, { key: `collection_paid:${t.id}`, maxAttempts: 1, priority: 8 });
      if (r.created) queued.push(t.id);
    }
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'collection_test.paid_queued', $1, $2)", [`stage ${stage}`, JSON.stringify({ queued, skipped_already_rendered: skipped })]);
    return NextResponse.json({ stage, queued: queued.length, alreadyRendered: skipped.length });
  }
  if (b.confirm !== "free-sandbox-only") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
  const stage = Number(b.stage);
  const items = TEST_PLAN.filter((t) => t.stage === stage);
  if (!items.length) return NextResponse.json({ error: "unknown stage" }, { status: 400 });
  const d = await db();
  const queued: string[] = [];
  for (const t of items) {
    const r = await enqueue(d, "photo.collection_test", { testId: t.id, photoId: t.photoId }, { key: `collection_test:${t.id}`, maxAttempts: 2, priority: 8 });
    if (r.created) queued.push(t.id);
  }
  await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'collection_test.queued', $1, $2)", [`stage ${stage}`, JSON.stringify({ renders: items.length, free_sandbox: true })]);
  return NextResponse.json({ stage, renders: items.length, queued: queued.length });
}
