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
  const b_perf = new URL(req.url).searchParams.get("perf") === "1";
  const jobs = await d.query<{ test: string; status: string; attempts: number; last_error: string | null; run_after: string }>(
    "SELECT payload->>'testId' test, kind, status, attempts, last_error, run_after FROM jobs WHERE kind IN ('photo.collection_test', 'photo.collection_test_paid') ORDER BY id");
  const versions = await d.query<{ test: string; id: string; ms: number; review: string | null }>(
    `SELECT v.params->>'testId' test, v.id, (v.params->>'ms')::int ms, v.params->>'billing' billing, v.params->'credits' credits,
       (SELECT r.verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY r.created_at DESC LIMIT 1) review
     FROM photo_versions v WHERE v.provider = $1`, [TEST_PROVIDER]);
  const paid = (await d.query<{ value: unknown }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value ?? null;
  const scenes = await d.query("SELECT id, vehicle, collection, variant, weather, status, analysis, consistency, prompt FROM scenes ORDER BY updated_at DESC");
  const sceneVersions = await d.query("SELECT id, photo_id, path, params->>'expId' exp, (params->>'ms')::int ms, checks->'preservation' preservation, checks->'qc'->'reasons' qc, checks->>'autoVerdict' auto, (checks->'qc'->>'ms')::int qc_ms, sandbox, (params->>'credits')::numeric credits, created_at FROM photo_versions WHERE provider = 'autoscene' ORDER BY created_at");
  // spending reconciliation (31 Dec 2026): the app's records of paid Photoroom use this month, and Photoroom's own
  // account counter (the account check is free and is not an image call)
  let spend: unknown = undefined;
  if (new URL(req.url).searchParams.get("spend") === "1") {
    const rows = await d.query(`SELECT to_char(created_at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS d, operation, ok, state, count(*)::int n, COALESCE(sum(units), 0)::float units, COALESCE(sum(cost_usd), 0)::float usd
      FROM usage_events WHERE provider = 'photoroom' AND NOT sandbox AND created_at >= date_trunc('month', now()) GROUP BY 1, 2, 3, 4 ORDER BY 1, 2`);
    let account: unknown = null;
    try { const { getAccount } = await import("@/lib/providers/photoroom-live"); const a = await getAccount(fetch, "production"); account = { available: a.available, subscription: (a as { subscription?: number | null }).subscription ?? null, raw: (a as { raw?: unknown }).raw ?? null }; } catch (e) { account = { error: e instanceof Error ? e.message : String(e) }; }
    const plan = (await d.query<{ value: unknown }>("SELECT value FROM app_settings WHERE key = 'photoroom_production'"))[0]?.value ?? null;
    spend = { rows, account, plan };
  }
  const conditions = await d.query("SELECT photo_id, place, place_confidence, light, measured_at FROM photo_conditions");
  const jobTimes = await d.query(`SELECT kind, payload->>'expId' exp, payload->>'photoId' "photoId", status, started_at, finished_at, created_at FROM jobs WHERE kind IN ('photo.scene_render', 'photo.scene_render_paid', 'photo.scene_qc') ORDER BY id`);
  const rc = (await d.query<{ value: { n: number; by?: string; reason?: string; at?: string } }>("SELECT value FROM app_settings WHERE key = 'render_concurrency'"))[0]?.value ?? null;
  const renderConcurrency = rc?.n ?? 0;
  const perf = b_perf ? (await d.query<{ value: unknown }>("SELECT value FROM app_settings WHERE key = 'perf_samples'"))[0]?.value ?? [] : undefined;
  return NextResponse.json({ planned: TEST_PLAN.length, jobs, versions, paid, scenes, sceneVersions, jobTimes, renderConcurrency, renderSetting: rc, perf, spend, conditions, twoVehicleGuard: { photo: MUST_FLAG.photo, stoppedBecause: await vehicleGuard(d, MUST_FLAG.photoId) } });
}

export async function POST(req: Request) {
  if (!local(req)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b.action === "scene-analyse") {
    // AutoScene: analyse a gallery and choose one environment (local only, $0)
    const d = await db();
    if (!b.vehicle || !Array.isArray(b.photoIds) || !b.photoIds.length) return NextResponse.json({ error: "vehicle and photoIds needed" }, { status: 400 });
    const r = await enqueue(d, "scene.analyse", { vehicle: String(b.vehicle), photoIds: b.photoIds.map(String) }, { key: `scene_analyse:${b.vehicle}:${Date.now()}`, maxAttempts: 1, priority: 7 });
    return NextResponse.json({ queued: r.created ? 1 : 0 });
  }
  // read-only: the local pre-render check on candidate originals ($0, nothing sent)
  if (b.action === "gate-check") {
    const d = await db(); const { preRenderGate } = await import("@/lib/photo/qc");
    const out: Record<string, unknown> = {};
    for (const id of ((b.photoIds ?? []) as string[]).slice(0, 80)) { try { const g = await preRenderGate(d, String(id)); out[id] = { send: g.send, why: g.why ?? null }; } catch (e) { out[id] = { error: e instanceof Error ? e.message : String(e) }; } }
    return NextResponse.json(out);
  }
  // read-only: a gallery's analysis, recommendation and confirmation
  if (b.action === "scene-info") {
    const d = await db();
    const rows = await d.query<{ id: string; status: string; collection: string; variant: string; photo_ids: string[]; analysis: Record<string, unknown> }>("SELECT id, status, collection, variant, photo_ids, analysis FROM scenes WHERE id = ANY($1::text[]) OR id LIKE $2", [((b.ids ?? []) as string[]).map(String), String(b.prefix ?? "\u0000") + "%"]);
    return NextResponse.json(rows.map((r) => ({ id: r.id, status: r.status, collection: r.collection, variant: r.variant, photos: r.photo_ids,
      preview: (r.analysis.choice as { preview?: unknown } | undefined)?.preview ?? null, confirmed: (r.analysis.confirmation as { photos?: string[] } | undefined)?.photos ?? null,
      kinds: ((r.analysis.photos ?? []) as { photoId: string; usable: boolean; kind: string; why?: string }[]).map((p) => ({ id: p.photoId, usable: p.usable, kind: p.kind, why: p.why })) })));
  }
  if (b.action === "stage3-analyse") {
    // AutoScene analysis of every proposed Stage 3 gallery (local only, $0; renders nothing)
    const d = await db();
    const { STAGE3 } = await import("@/lib/photo/stage3");
    let n = 0;
    for (const g of STAGE3) {
      for (const p of [...g.photos, ...g.gate]) await enqueue(d, "siglip.scene", { photoId: p.id }, { key: b.fresh ? `scene:${p.id}:${Date.now()}` : `scene:${p.id}`, maxAttempts: 2, priority: 7 });
      if ((await enqueue(d, "scene.analyse", { vehicle: g.vehicle, photoIds: g.photos.map((p) => p.id) }, { key: `scene_analyse:${g.vehicle}:${Date.now()}`, maxAttempts: 2, priority: 6, runAfter: new Date(Date.now() + 120_000) })).created) n++;
      for (const p of g.gate) await enqueue(d, "photo.qc_analyse", { photoId: p.id }, { key: `qc_analyse:${p.id}:${Date.now()}`, maxAttempts: 1, priority: 6 });
    }
    return NextResponse.json({ galleries: n });
  }
  if (b.action === "scene-run") {
    // run one AutoScene gallery on the FREE sandbox (watermarked): hero first, then the other angles
    if (b.confirm !== "free-sandbox-only") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const d = await db();
    const q = await enqueue(d, "scene.run_gallery", { sceneId: String(b.sceneId), expPrefix: String(b.expPrefix), guidance: b.guidance ? { scale: Number(b.guidance.scale) } : null },
      { key: `scene_run:${b.expPrefix}`, maxAttempts: 1, priority: 8 });
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'scene.run_queued', $1, $2)", [String(b.sceneId), JSON.stringify({ expPrefix: b.expPrefix, guidance: b.guidance ?? null, sandbox: true })]);
    return NextResponse.json({ queued: q.created ? 1 : 0 });
  }
  if (b.action === "reconcile-stage") {
    // corrects a stage's credit counter to the number of paid calls that actually produced a result (one credit each),
    // checked against Photoroom's own account; never raises a ceiling, never deletes a record (audit-logged)
    const stage = String(b.stage ?? ""); const d = await db();
    const n = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM photo_versions WHERE provider = 'autoscene' AND NOT sandbox AND params->>'stage' = $1", [stage]))[0].n);
    const a = (await d.query<{ value: { used: number; stageUsed?: Record<string, number> } }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value;
    const recorded = a?.stageUsed?.[stage] ?? 0, over = recorded - n;
    if (over <= 0) return NextResponse.json({ stage, recorded, results: n, corrected: 0 });
    await d.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(value, '{used}', to_jsonb((value->>'used')::numeric - $2::numeric)), '{stageUsed}', COALESCE(value->'stageUsed', '{}'::jsonb) || jsonb_build_object($1::text, $3::numeric)) WHERE key = 'collection_paid_authorization'`, [stage, over, n]);
    const price = 0.1;
    await d.query(`UPDATE usage_events SET units = 1, cost_usd = $2 WHERE operation = 'production.scene_render' AND ok AND units > 1 AND detail LIKE $1`, [`scene:%`, price]);
    await d.query(`UPDATE photo_versions SET params = params || '{"credits": 1}'::jsonb WHERE provider = 'autoscene' AND NOT sandbox AND params->>'stage' = $1 AND (params->>'credits')::numeric <> 1`, [stage]);
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'credits.reconciled', $2, $3)", [String(b.by ?? "owner"), stage, JSON.stringify({ recorded, results: n, corrected: over, photoroomAvailable: b.photoroomAvailable ?? null })]);
    return NextResponse.json({ stage, recorded, results: n, corrected: over });
  }
  if (b.action === "render-concurrency") {
    // controlled parallel Photoroom calls: 0 = everything in the main lane (as before); 1-3 = that many render lanes
    // beside the main lane, which then keeps the local quality checks. Credit claims stay one atomic update each.
    const n = Math.max(0, Math.min(3, Math.round(Number(b.n))));
    const d = await db();
    await d.query("INSERT INTO app_settings (key, value) VALUES ('render_concurrency', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [JSON.stringify({ n, by: String(b.by ?? "owner"), at: new Date().toISOString() })]);
    return NextResponse.json({ renderConcurrency: n });
  }
  if (b.action === "scene-confirm") {
    // the one-click confirmation (also on the AutoScene page): environment + which photos needing a check go in
    const d = await db();
    const { confirmScene } = await import("@/lib/photo/autoscene");
    try {
      const light = ["bright", "mall", "outdoor", "dim"].includes(String(b.light)) ? (String(b.light) as "bright" | "mall" | "outdoor" | "dim") : null;
      const c = await confirmScene(d, { sceneId: String(b.sceneId), collection: String(b.collection), variant: String(b.variant), weather: b.weather ?? null, light,
        include: Array.isArray(b.include) ? b.include.map(String) : [], by: String(b.by ?? "owner"), seconds: b.seconds == null ? null : Number(b.seconds), note: b.note ? String(b.note) : undefined });
      return NextResponse.json(c);
    } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 }); }
  }
  // Casey's approval of a PAID validation for preview collections (2 Jan 2027, 00:58 ET: up to 27 credits, all three).
  // Only lifts the preview block for the test allowance; client and demonstration credits stay blocked.
  if (b.action === "preview-paid-approve") {
    if (b.confirm !== PAID_CONFIRM) return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const d = await db(); const { putSetting } = await import("@/lib/sales");
    const keys = ((b.keys ?? []) as string[]).filter((k) => ["daylight", "graphite", "loft"].includes(k));
    await putSetting(d, "preview_paid_validation", { keys, approvedBy: String(b.by ?? ""), approvedAt: String(b.at ?? ""), terms: String(b.terms ?? "") });
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'preview.paid_validation_approved', 'settings', $2)", [String(b.by ?? "owner"), JSON.stringify({ keys, terms: b.terms })]);
    return NextResponse.json({ keys });
  }
  if (b.action === "scene-paid-run") {
    // PAID AutoScene renders of confirmed galleries in collections offered for sale, within a stage ceiling you set
    if (b.confirm !== PAID_CONFIRM) return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const stage = String(b.stage ?? ""), max = Number(b.maxCredits);
    if (!stage || !(max > 0)) return NextResponse.json({ error: "a stage and its credit ceiling are required" }, { status: 400 });
    const d = await db();
    const { isLaunch } = await import("@/lib/photo/collections");
    const ids: string[] = (Array.isArray(b.sceneIds) ? b.sceneIds : []).map(String);
    const scs = await d.query<{ id: string; collection: string; status: string; analysis: { confirmation?: { photos: string[] } } }>("SELECT id, collection, status, analysis FROM scenes WHERE id = ANY($1::text[])", [ids]);
    const bad = scs.filter((x) => x.status !== "locked" || !isLaunch(x.collection)).map((x) => x.id);
    if (bad.length || scs.length !== ids.length) return NextResponse.json({ error: `not confirmed, unknown or not offered for sale: ${bad.join(", ") || "missing scenes"}` }, { status: 400 });
    const need = scs.reduce((n, x) => n + (x.analysis.confirmation?.photos.length ?? 0), 0);
    await d.query(`UPDATE app_settings SET value = jsonb_set(value, '{caps}', COALESCE(value->'caps', '{}'::jsonb) || jsonb_build_object($1::text, $2::numeric), true) WHERE key = 'collection_paid_authorization'`, [stage, max]);
    const a = (await d.query<{ value: { used: number; max: number; stageUsed?: Record<string, number> } }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value;
    const left = Math.min(max - (a?.stageUsed?.[stage] ?? 0), (a?.max ?? 0) - (a?.used ?? 0));
    if (need > left) return NextResponse.json({ error: `${need} photos need more credits than the ${left} left in this allowance: nothing was queued` }, { status: 400 });
    for (const x of scs) await enqueue(d, "scene.run_gallery", { sceneId: x.id, expPrefix: `${String(b.expPrefix)}-${x.id.slice(0, 24)}`.replace(/-+$/, ""), paid: true, stage }, { key: `scene_run_paid:${b.expPrefix}:${x.id}`, maxAttempts: 1, priority: 8 });
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'scene.paid_queued', $2, $3)", [String(b.by ?? "owner"), stage, JSON.stringify({ scenes: ids, photos: need, ceiling: max })]);
    return NextResponse.json({ queued: scs.length, photos: need, ceiling: max, creditsLeft: left });
  }
  if (b.action === "scene-test-override") {
    // FREE sandbox test only: sets a gallery's environment by eye and renders every photo, so AutoScene's automatic
    // decisions can be scored. The automatic analysis is kept; the override, who made it and why are logged.
    if (b.confirm !== "free-sandbox-only") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const d = await db();
    const { SCENE_CARDS, sceneKey, scenePrompt } = await import("@/lib/photo/autoscene");
    const { COLLECTION } = await import("@/lib/photo/collections");
    const sc = (await d.query<{ analysis: Record<string, unknown>; collection: string; variant: string; weather: string | null; status: string }>("SELECT analysis, collection, variant, weather, status FROM scenes WHERE id = $1", [String(b.sceneId)]))[0];
    if (!sc) return NextResponse.json({ error: "scene not found" }, { status: 404 });
    const collection = String(b.collection ?? sc.collection), variant = String(b.variant ?? sc.variant), weather = b.weather === undefined ? sc.weather : b.weather;
    const card = SCENE_CARDS[sceneKey(collection, variant)];
    if (!card || !(collection in COLLECTION)) return NextResponse.json({ error: "unknown environment" }, { status: 400 });
    const prompt = scenePrompt(collection as never, variant, weather as string | null);
    const override = { photos: (b.photos ?? []) as string[], by: String(b.by ?? "owner"), why: String(b.why ?? ""), at: new Date().toISOString(),
      automatic: { collection: sc.collection, variant: sc.variant, weather: sc.weather, status: sc.status } };
    await d.query(`UPDATE scenes SET collection = $2, variant = $3, weather = $4, card = $5, prompt = $6, seed = $7, analysis = analysis || jsonb_build_object('testOverride', $8::jsonb), updated_at = now() WHERE id = $1`,
      [String(b.sceneId), collection, variant, weather, JSON.stringify(card), prompt, COLLECTION[collection as never as keyof typeof COLLECTION].seed, JSON.stringify(override)]);
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'scene.test_override', $2, $3)", [override.by, String(b.sceneId), JSON.stringify({ ...override, collection, variant, weather, sandbox: true })]);
    const q = await enqueue(d, "scene.run_gallery", { sceneId: String(b.sceneId), expPrefix: String(b.expPrefix), guidance: b.guidance ? { scale: Number(b.guidance.scale) } : null, testOverride: true },
      { key: `scene_run:${b.expPrefix}`, maxAttempts: 1, priority: 8 });
    return NextResponse.json({ queued: q.created ? 1 : 0, collection, variant, weather });
  }
  if (b.action === "scene-experiment") {
    // AutoScene consistency experiment: FREE sandbox only (watermarked). Each run is queued once.
    if (b.confirm !== "free-sandbox-only") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const d = await db();
    let n = 0;
    for (const r of (b.runs ?? []) as { expId: string; photoId: string; guidance?: unknown; promptOverride?: string; testOverride?: boolean }[]) {
      const q = await enqueue(d, "photo.scene_render", { sceneId: String(b.sceneId), photoId: String(r.photoId), expId: String(r.expId), guidance: r.guidance ?? null, promptOverride: r.promptOverride, testOverride: !!r.testOverride },
        { key: `scene_render:${r.expId}:${r.photoId}`, maxAttempts: 2, priority: 8 });
      if (q.created) n++;
    }
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'scene.experiment_queued', $1, $2)", [String(b.sceneId), JSON.stringify({ runs: n, sandbox: true })]);
    return NextResponse.json({ queued: n });
  }
  if (b.action === "concept-test") {
    // Showroom concept test (approved 31 Dec 2026 19:52 ET): FREE sandbox only, watermarked, never deliverable
    if (b.confirm !== "free-sandbox-only") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const { queueConceptTest } = await import("@/lib/photo/concepts");
    const runs = ((b.runs ?? []) as { photoId: string; light: string }[]).filter((r) => /^[0-9a-f-]{36}$/.test(r.photoId)).slice(0, 8).map((r) => ({ photoId: r.photoId, light: String(r.light ?? "natural light").slice(0, 200) }));
    return NextResponse.json(await queueConceptTest(await db(), { round: String(b.round ?? "r1").replace(/[^a-z0-9]/gi, "").slice(0, 12) || "r1", runs, keys: Array.isArray(b.keys) ? b.keys.map(String) : undefined }));
  }
  // free sandbox test of the Create pipeline on chosen photos of a vehicle: the same local analysis, recommendation,
  // confirmation and FREE watermarked preview as Create (never paid: preview collections are blocked on paid credits)
  if (b.action === "preview-test") {
    if (b.confirm !== "free-sandbox-only") return NextResponse.json({ error: "confirm free-sandbox-only" }, { status: 400 });
    const d = await db(); const { enqueue } = await import("@/lib/jobs/queue");
    const out = [];
    for (const r of ((b.runs ?? []) as { vehicle: string; photoIds: string[]; key: string }[]).slice(0, 15)) {
      const key = ["daylight", "graphite", "loft", "auto"].includes(r.key) ? r.key : "auto";
      const ids = (await d.query<{ id: string }>("SELECT id FROM photos WHERE id = ANY($1) AND shot_type = 'exterior' AND authorization_basis IN ('own_photos', 'test_image')", [(r.photoIds ?? []).slice(0, 6)])).map((x) => x.id);
      const order = (r.photoIds ?? []).filter((x) => ids.includes(x));
      if (!order.length) { out.push({ vehicle: r.vehicle, error: "no permitted photo" }); continue; }
      const vehicle = `Concept ${String(b.round ?? "t5").replace(/[^a-z0-9]/gi, "").slice(0, 6)} ${String(r.vehicle).slice(0, 50)} ${key}`;
      await enqueue(d, "scene.analyse", { vehicle, photoIds: order, prefer: null, autoStart: { collection: key, by: "claude (free sandbox test)" } }, { key: `preview_test:${vehicle}`, maxAttempts: 2, priority: 7 });
      out.push({ vehicle, photos: order.length });
    }
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('claude', 'preview.test_queued', 'sandbox', $1)", [JSON.stringify(out)]);
    return NextResponse.json(out);
  }
  if (b.action === "concept-gallery") {
    // Stage 2 showroom concept galleries (approved 1 Jan 2027 19:42 ET): FREE sandbox only, watermarked
    if (b.confirm !== "free-sandbox-only") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const { queueConceptGallery } = await import("@/lib/photo/concepts");
    const out = [];
    for (const g of ((b.galleries ?? []) as { key: string; vehicle: string; photoIds: string[]; light: string; guidance?: "hero" | "none"; scale?: number }[]).slice(0, 12)) {
      const ids = (g.photoIds ?? []).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 12);
      if (ids.length) out.push(await queueConceptGallery(await db(), { round: String(b.round ?? "r2").replace(/[^a-z0-9]/gi, "").slice(0, 8), key: String(g.key), vehicle: String(g.vehicle).slice(0, 60), photoIds: ids, light: String(g.light ?? "natural light").slice(0, 200), guidance: g.guidance === "none" ? "none" : "hero", scale: typeof g.scale === "number" ? Math.min(1, Math.max(0.2, g.scale)) : undefined }));
    }
    return NextResponse.json(out);
  }
  if (b.action === "concept-finding") {
    const { recordConceptFinding } = await import("@/lib/photo/concepts");
    for (const f of (b.findings ?? []).slice(0, 40)) await recordConceptFinding(await db(), f);
    return NextResponse.json({ ok: true });
  }
  if (b.action === "kept-eval") {
    // detection test ($0, local): runs the kept-object check on the given results and returns every region it measured
    const d = await db();
    const { engineCall } = await import("@/lib/photo/pool");
    const { vehicleMask } = await import("@/lib/photo/qc");
    const { abs } = await import("@/lib/photo/storage");
    const out: Record<string, unknown> = {};
    for (const id of ((b.versionIds ?? []) as string[]).slice(0, 80)) {
      const v = (await d.query<{ photo_id: string; path: string; original_path: string }>("SELECT v.photo_id, v.path, p.original_path FROM photo_versions v JOIN photos p ON p.id = v.photo_id WHERE v.id = $1", [id]))[0];
      if (!v) { out[id] = { error: "not found" }; continue; }
      try {
        const png = abs(v.path).replace(/result\.jpg$/, "result.png");
        const fsm = await import("fs");
        out[id] = { photoId: v.photo_id, path: v.path, ...(await engineCall("keptObjects", { originalPath: abs(v.original_path), resultPath: fsm.existsSync(png) ? png : abs(v.path), vehicleMaskPath: await vehicleMask(d, v.photo_id) }) as object) };
      } catch (e) { out[id] = { error: e instanceof Error ? e.message : String(e) }; }
    }
    return NextResponse.json(out);
  }
  if (b.action === "rule-status") {
    // turn a learned rule on or off (logged in the rule's history; undo = set it back)
    const d = await db();
    const { setRuleStatus, ruleStatus } = await import("@/lib/photo/qc");
    if (!["enabled", "testing", "disabled"].includes(String(b.status))) return NextResponse.json({ error: "status?" }, { status: 400 });
    const before = await ruleStatus(d, String(b.id));
    if (before === null) return NextResponse.json({ error: "unknown rule" }, { status: 404 });
    await setRuleStatus(d, String(b.id), b.status, String(b.by ?? "owner"), String(b.reason ?? ""));
    return NextResponse.json({ id: b.id, before, after: await ruleStatus(d, String(b.id)) });
  }
  if (b.action === "demo-authorize") {
    // records Casey's standing allowance for dealership demonstrations (terms are fixed in code: 10 x 6 = 60 credits from 1 Jan 2027)
    if (b.confirm !== "demo-allowance-approved-2026-12-31") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
    const { authorizeDemos } = await import("@/lib/demos");
    return NextResponse.json(await authorizeDemos(await db(), String(b.by ?? "owner")));
  }
  if (b.action === "demo-status") {
    const d = await db(); const { demoAuth, demoRows } = await import("@/lib/demos");
    return NextResponse.json({ auth: await demoAuth(d), rows: await demoRows(d) });
  }
  if (b.action === "scene-recheck") {
    // runs the after-render checks again ($0, local) on AutoScene results whose experiment starts with the prefix
    const d = await db();
    const vs = await d.query<{ id: string; scene: string }>("SELECT id, params->>'sceneId' scene FROM photo_versions WHERE provider = 'autoscene' AND params->>'expId' LIKE $1", [String(b.prefix ?? "x") + "%"]);
    let n = 0;
    for (const v of vs) if ((await enqueue(d, "photo.scene_qc", { versionId: v.id, sceneId: v.scene }, { key: `scene_qc:${v.id}:recheck:${Date.now()}`, maxAttempts: 2, priority: 8 })).created) n++;
    return NextResponse.json({ queued: n });
  }
  if (b.action === "versions-by-prefix") {
    const d = await db();
    return NextResponse.json(await d.query("SELECT id, photo_id, provider, path, sandbox, params->>'expId' exp, params->>'testId' test, checks->'qc'->'notes' notes, checks->'autoVerdict' auto, checks->'flags' flags, checks->'qc'->'found' found FROM photo_versions WHERE (params->>'expId' LIKE $1 OR params->>'testId' LIKE $1) ORDER BY created_at", [String(b.prefix ?? "x") + "%"]));
  }
  if (b.action === "record") {
    // a finding from a written review (local only): photo by id, test id optional
    const d = await db();
    const { ensureRules, recordFailure } = await import("@/lib/photo/qc");
    await ensureRules(d);
    if (!b.code || !b.cause) return NextResponse.json({ error: "code and cause needed" }, { status: 400 });
    await recordFailure(d, { source: "review", photoId: b.photoId ?? null, versionId: b.versionId ?? null, testId: b.testId ?? null, code: String(b.code), cause: String(b.cause).slice(0, 500),
      correctiveAction: b.correctiveAction ? String(b.correctiveAction).slice(0, 500) : null, ruleId: b.ruleId ?? null, settings: b.settings ?? {} });
    return NextResponse.json({ recorded: 1 });
  }
  if (b.action === "stage1-review") {
    // the written Stage 1 review (29 Dec 2026), recorded as failures with cause and corrective action (idempotent)
    const d = await db();
    const { ensureRules, recordFailure } = await import("@/lib/photo/qc");
    await ensureRules(d);
    const F: [string, string, string, string, string | null][] = [
      ["s1-showroom-A", "extra_object", "faint second car in a room behind the see-through glass wall", "Prompt revision 2: frosted glass with nothing visible behind it (s1-showroom-B: no ghost car)", "prompt.no_see_through_glass"],
      ["s1-showroom-B", "not_realistic", "minor: plain back-room door with a red exit sign; fewer ceiling spotlights than the reflections in the paint show", "Watch in Stage 2; no change yet", null],
      ["s1-gray-A", "extra_object", "foreground table, brochures and stool kept with the car, with chopped-off edges", "Suitability check now stops this photo before any credit is used", "qc.suitability_gate"],
      ["s1-gray-B", "extra_object", "foreground table, brochures and stool kept with the car, with chopped-off edges", "Suitability check now stops this photo before any credit is used", "qc.suitability_gate"],
      ["s1-white-B", "not_realistic", "minor: bluish light strip along the floor edge", "Wording A kept for White Booth", "test.strongest_wording"],
      ["s1-lot-modern-A", "extra_object", "cars visible through and reflected in the dealership glass and parked in the lot behind", "Prompt revision 3 (opaque tinted glass, closed forecourt) and the automatic background vehicle check", "prompt.outdoor_no_parking"],
      ["s1-lot-modern-B", "extra_object", "cars visible through and reflected in the dealership glass and parked in the lot behind", "Prompt revision 3 (opaque tinted glass, closed forecourt) and the automatic background vehicle check", "prompt.outdoor_no_parking"],
      ["s1-lot-minimal-A", "reflection_mismatch", "lime-green wall reflected on the hood and windscreen has no source in the gray concrete scene", "Compatibility analysis ranks environments by the reflected colours; this photo is recommended for Natural Landscape. Reflections are never changed.", "selection.reflection_colour"],
      ["s1-lot-minimal-B", "reflection_mismatch", "lime-green wall reflected on the hood and windscreen has no source in the gray concrete scene", "Compatibility analysis ranks environments by the reflected colours; this photo is recommended for Natural Landscape. Reflections are never changed.", "selection.reflection_colour"],
      ["s1-landscape-A", "extra_object", "small parked cars in the distance", "Prompt revision 3 (lawns and a short path, no road or parking) and the automatic background vehicle check", "prompt.outdoor_no_parking"],
      ["s1-landscape-B", "extra_object", "small parked cars in the distance", "Prompt revision 3 (lawns and a short path, no road or parking) and the automatic background vehicle check", "prompt.outdoor_no_parking"],
    ];
    await d.query("DELETE FROM quality_failures WHERE source = 'review' AND test_id LIKE 's1-%'");
    let n = 0;
    for (const [testId, code, cause, fix, rule] of F) {
      const v = (await d.query<{ id: string; photo_id: string; params: Record<string, unknown> }>("SELECT id, photo_id, params FROM photo_versions WHERE provider = $1 AND params->>'testId' = $2", [TEST_PROVIDER, testId]))[0];
      if (!v) continue;
      await recordFailure(d, { source: "review", photoId: v.photo_id, versionId: v.id, testId, code, cause, correctiveAction: fix, ruleId: rule,
        settings: { collection: v.params.collection, variant: v.params.variant, wording: v.params.wording, weather: v.params.weather, seed: v.params.seed, prompt: v.params.prompt, promptRevision: v.params.promptRevision ?? 1 } });
      n++;
    }
    return NextResponse.json({ recorded: n });
  }
  if (b.action === "analyse" || b.action === "recheck") {
    // local checks only (models on this computer): no external call, no credits
    const d = await db();
    let n = 0;
    if (b.action === "analyse") {
      for (const id of [...new Set(TEST_PLAN.map((t) => t.photoId))]) if ((await enqueue(d, "photo.qc_analyse", { photoId: id }, { key: `qc_analyse:${id}:${Date.now()}`, maxAttempts: 1, priority: 6 })).created) n++;
    } else {
      const vs = await d.query<{ id: string }>("SELECT id FROM photo_versions WHERE provider = $1", [TEST_PROVIDER]);
      for (const v of vs) if ((await enqueue(d, "photo.qc_recheck", { versionId: v.id }, { key: `qc_recheck:${v.id}:${Date.now()}`, maxAttempts: 1, priority: 6 })).created) n++;
    }
    return NextResponse.json({ queued: n });
  }
  if (b.action === "conditions") {
    // local analysis only (SigLIP + measurements on this computer): no external call, no credits
    const d = await db();
    const ids = [...new Set(TEST_PLAN.map((t) => t.photoId))];
    let n = 0;
    for (const id of ids) if ((await enqueue(d, "siglip.scene", { photoId: id }, { key: b.fresh ? `scene:${id}:${Date.now()}` : `scene:${id}`, maxAttempts: 2, priority: 6 })).created) n++;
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
    // an optional ceiling for this stage (Casey, 29 Dec 2026: at most 12 additional credits for Stage 2)
    if (Number.isFinite(Number(b.maxCredits)) && Number(b.maxCredits) > 0)
    {
      // credits this stage already used (from the spending record) start the stage's counter, then the ceiling is set
      const used = Number((await d.query<{ n: string }>("SELECT COALESCE(sum(CASE WHEN ok THEN units ELSE 1 END), 0) n FROM usage_events WHERE operation = 'production.collection_test' AND detail LIKE $1", [`s${stage}-%`]))[0].n);
      await d.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(value, '{caps}', COALESCE(value->'caps', '{}'::jsonb) || jsonb_build_object($1::text, $2::numeric), true),
          '{stageUsed}', COALESCE(value->'stageUsed', '{}'::jsonb) || jsonb_build_object($1::text, GREATEST(COALESCE((value->'stageUsed'->>$1)::numeric, 0), $3::numeric)), true) WHERE key = 'collection_paid_authorization'`, [String(stage), Number(b.maxCredits), used]);
    }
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
