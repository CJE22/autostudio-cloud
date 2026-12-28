// Representative collection test (approved 28 Dec 2026): queue one stage of free sandbox renders, or read progress.
// Local only. Each render is queued once (a repeated request queues nothing new). Never uses a paid key.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { MUST_FLAG, TEST_PLAN } from "@/lib/photo/collections";
import { TEST_PROVIDER, vehicleGuard } from "@/lib/photo/collection-test";

export const dynamic = "force-dynamic";
const local = (req: Request) => ["127.0.0.1", "localhost", "::1"].includes(new URL(req.url).hostname);

export async function GET(req: Request) {
  if (!local(req)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const d = await db();
  const jobs = await d.query<{ test: string; status: string; attempts: number; last_error: string | null; run_after: string }>(
    "SELECT payload->>'testId' test, status, attempts, last_error, run_after FROM jobs WHERE kind = 'photo.collection_test' ORDER BY id");
  const versions = await d.query<{ test: string; id: string; ms: number; review: string | null }>(
    `SELECT v.params->>'testId' test, v.id, (v.params->>'ms')::int ms,
       (SELECT r.verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY r.created_at DESC LIMIT 1) review
     FROM photo_versions v WHERE v.provider = $1`, [TEST_PROVIDER]);
  return NextResponse.json({ planned: TEST_PLAN.length, jobs, versions, twoVehicleGuard: { photo: MUST_FLAG.photo, stoppedBecause: await vehicleGuard(d, MUST_FLAG.photoId) } });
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
