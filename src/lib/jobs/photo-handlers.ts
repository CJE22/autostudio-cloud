// Photo jobs: Photoroom mask (approved batches only), deterministic studio compositing, Photoroom comparison.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Db } from "@/lib/db";
import type { Job } from "@/lib/jobs/queue";
import { enqueue } from "@/lib/jobs/queue";
import { engineCall } from "@/lib/photo/pool";
import { abs, DIRS, rel, resultDir } from "@/lib/photo/storage";
import { batchCovers, externalAllowed, type PhotoRow } from "@/lib/photo/policy";
import { editShadowStyle, editWithAiShadow, ENVIRONMENTS, PhotoroomError, SHADOW_STYLES, sandboxPadded, segmentMask } from "@/lib/providers/photoroom";
import { assertAllowed, recordUsage } from "@/lib/spend";

import { PermanentError as PermanentPhotoError } from "@/lib/jobs/errors";
import { runLiveAnalysis, runLiveTrial } from "@/lib/photo/live-trial";

type Ctx = { db: Db; job: Job; fetch: typeof fetch };

async function photo(db: Db, id: string): Promise<PhotoRow> {
  const r = await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [id]);
  if (!r.length) throw new PermanentPhotoError("Photo not found");
  return r[0];
}

async function requireApproval(db: Db, batchId: string, p: PhotoRow, op: string) {
  if (!(await batchCovers(db, batchId, p.id, op))) throw new PermanentPhotoError("Not covered by an approved batch: nothing was sent.");
  const allowed = await externalAllowed(db, p);
  if (!allowed.ok) throw new PermanentPhotoError(`${allowed.reason}: nothing was sent.`);
}

function wrapPhotoroom(e: unknown): never {
  if (e instanceof PhotoroomError && !e.retryable) throw new PermanentPhotoError(e.message);
  throw e;
}

const RAW_HANDLERS: Record<string, (ctx: Ctx) => Promise<unknown>> = {
  "photo.live_trial": (ctx) => runLiveTrial(ctx),
  "photo.native_compose": async ({ db, job }) => { const { batchId, photoId, padId, background } = job.payload as { batchId: string; photoId: string; padId: string; background?: string };
    return runNativeCompose(db, photoId, padId, background ?? (batchId ? await nativeBackground(db, batchId) : null) ?? "light_gray"); },
  "photo.production": async (ctx) => (await import("@/lib/photo/production")).runProduction(ctx),
  /** Research: Photoroom's own AI background guided by our environment image (SANDBOX, free, watermarked). */
  "photo.guided_bg_test": async ({ db, job, fetch: f }) => {
    const { photoId, env, scale, prompt, expand, model, label } = job.payload as { photoId: string; env: string; scale: number;
      prompt?: string; expand?: "auto" | "never"; model?: string; label?: string };
    const { ENV, platePath } = await import("@/lib/photo/environments");
    const e = ENV[env]; if (!e || e.kind !== "plate") throw new PermanentPhotoError("Unknown environment.");
    const p = (await db.query<{ original_path: string; original_name: string; width: number; height: number }>(
      "SELECT original_path, original_name, width, height FROM photos WHERE id = $1", [photoId]))[0];
    if (!p) throw new PermanentPhotoError("Photo not found.");
    await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
    const { sandboxGuidedBackground } = await import("@/lib/providers/photoroom");
    let png: Buffer;
    try {
      png = await sandboxGuidedBackground(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) },
        scale > 0 ? fs.readFileSync(platePath(env)) : null, { prompt: prompt ?? e.prompt!, seed: e.seed!, scale, expand, model });
      await recordUsage(db, { provider: "photoroom", operation: "sandbox.guided_bg_test", ok: true, sandbox: true, units: 1, costUsd: 0, jobId: job.id, detail: `${env} ${scale}` });
    } catch (err) { await recordUsage(db, { provider: "photoroom", operation: "sandbox.guided_bg_test", ok: false, sandbox: true, units: 0, costUsd: 0, jobId: job.id, detail: String(err).slice(0, 300) }); wrapPhotoroom(err); }
    const file = path.join(DIRS.work(), "guided-tests", `${photoId}-${label ? label.replace(/[^a-z0-9-]/gi, "") : `${env.slice(4)}-${scale}`}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, png!);
    return { file };
  },
  /** FREE sandbox render of the representative collection test (approved 28 Dec 2026; watermarked, never deliverable). */
  "photo.collection_test": async ({ db, job, fetch: f }) => {
    const { testId } = job.payload as { testId: string };
    const { runCollectionTest, testItem } = await import("@/lib/photo/collection-test");
    const t = testItem(testId);
    if ((job.payload as { photoId?: string }).photoId !== t.photoId) throw new PermanentPhotoError("Test and photo do not match.");
    const ph = (await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [t.photoId]))[0];
    if (!ph) throw new PermanentPhotoError("Photo not found.");
    const ok = await externalAllowed(db, ph);
    if (!ok.ok) throw new PermanentPhotoError(`Not sent: ${ok.reason}.`);
    await gateOrStop(db, t.photoId, testId, (m) => { throw new PermanentPhotoError(m); });
    await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
    const { sandboxGuidedBackground } = await import("@/lib/providers/photoroom");
    let used = false;
    try {
      return await runCollectionTest(db, testId, async (image, filename, dims, o) => {
        const png = await sandboxGuidedBackground(f, image, filename, dims, null, { prompt: o.prompt, seed: o.seed, scale: 0, expand: "never" });
        used = true;
        await recordUsage(db, { provider: "photoroom", operation: "sandbox.collection_test", ok: true, sandbox: true, units: 1, costUsd: 0, jobId: job.id, detail: testId });
        return png;
      });
    } catch (err) {
      if (!used) { await recordUsage(db, { provider: "photoroom", operation: "sandbox.collection_test", ok: false, sandbox: true, units: 0, costUsd: 0, jobId: job.id, detail: `${testId}: ${String(err).slice(0, 280)}` }); wrapPhotoroom(err); }
      throw err;
    }
  },
  /** AutoScene: analyse a vehicle gallery and choose one environment ($0, local). */
  "scene.analyse": async ({ db, job }) => {
    const { vehicle, photoIds, prefer, autoStart } = job.payload as { vehicle: string; photoIds: string[]; prefer?: string | null; autoStart?: { collection: string; by: string } };
    const { analyseGallery } = await import("@/lib/photo/autoscene");
    const r = await analyseGallery(db, vehicle, photoIds);
    // the collection you chose when creating the job is shown first when you confirm (you still confirm it)
    if (prefer) await db.query("UPDATE scenes SET analysis = analysis || jsonb_build_object('preferred', $2::text) WHERE id = $1", [r.id, prefer]);
    // Create (simple workspace): the background you picked there IS your confirmation of the environment, so the
    // gallery is confirmed with it (photos the check is unsure about are left out) and a FREE watermarked preview
    // starts. Paid full-resolution work still needs an allowance you approved; nothing is approved for delivery.
    if (autoStart) {
      const { isLaunch, COLLECTIONS } = await import("@/lib/photo/collections");
      const { confirmScene, PREVIEW_COLLECTIONS } = await import("@/lib/photo/autoscene");
      // preview collections (Daylight Showroom, Graphite Studio, Charcoal Loft): the one you picked, or for "auto" the
      // one recommended from the originals' light; the light wording always follows the originals
      const rec = (r.choice as { preview?: { key: string; light: "bright" | "mall" | "outdoor" | "dim" } }).preview;
      const pv = PREVIEW_COLLECTIONS.find((p) => p.key === (autoStart.collection === "auto" ? rec?.key ?? "daylight" : autoStart.collection));
      const want = pv ? pv.collection : autoStart.collection === "auto" ? (isLaunch(r.choice.collection) ? r.choice.collection : "showroom") : autoStart.collection;
      if (pv || isLaunch(want)) {
        const variant = pv ? pv.variant : r.choice.collection === want ? r.choice.variant : COLLECTIONS.find((c) => c.key === want)!.variants[0].key;
        try {
          const conf = await confirmScene(db, { sceneId: r.id, collection: want, variant, light: rec?.light ?? null, by: autoStart.by, note: `background chosen in Create${pv ? `: ${pv.name}${autoStart.collection === "auto" ? " (recommended)" : ""}` : ""}` });
          const expPrefix = `preview-${r.id.slice(0, 20)}-${Date.now().toString(36)}`;
          await enqueue(db, "scene.run_gallery", { sceneId: r.id, expPrefix }, { key: `scene_run_preview:${expPrefix}`, maxAttempts: 1, priority: 7 });
          return { scene: r.id, confirmed: conf.confirmed, preview: expPrefix, leftOut: conf.notIncluded.length };
        } catch (e) { return { scene: r.id, autoStart: `not started: ${e instanceof Error ? e.message : String(e)}` }; }
      }
    }
    return { scene: r.id, choice: { collection: r.choice.collection, variant: r.choice.variant, weather: r.choice.weather, flagged: r.choice.flagged } };
  },
  /** AutoScene gallery run on the FREE sandbox (watermarked): the hero photo first, then the other angles with the
   *  locked scene prompt and seed, optionally guided by the hero's result; then the gallery consistency check. */
  "scene.run_gallery": async ({ db, job }) => {
    const pl = job.payload as { sceneId: string; expPrefix: string; guidance?: { scale: number } | null; testOverride?: boolean; paid?: boolean; stage?: string; auth?: string };
    const sc = (await db.query<{ photo_ids: string[]; collection: string; analysis: { choice?: { usable: string[] }; testOverride?: { photos: string[] }; confirmation?: { photos: string[] } }; status: string }>("SELECT photo_ids, collection, analysis, status FROM scenes WHERE id = $1", [pl.sceneId]))[0];
    if (!sc) throw new PermanentPhotoError("Scene not found.");
    // nothing renders until a person has confirmed the gallery's environment (one click on the AutoScene page)
    if (!pl.testOverride && sc.status !== "locked") throw new PermanentPhotoError("This gallery's environment has not been confirmed by a person yet: nothing was sent.");
    // a logged free-sandbox test override renders every photo of the gallery, so the automatic decisions can be scored
    const usable = pl.testOverride ? (sc.analysis.testOverride?.photos ?? []) : (sc.analysis.confirmation?.photos ?? []);
    if (!usable.length) throw new PermanentPhotoError("No photo to render in this gallery: nothing was sent.");
    if (pl.paid && pl.testOverride) throw new PermanentPhotoError("A test override can never use paid credits.");
    const { defaultGuidance } = await import("@/lib/photo/autoscene");
    const guidance = pl.guidance === undefined ? defaultGuidance(sc.collection) : pl.guidance;
    const hero = usable[0];
    const heroExp = `${pl.expPrefix}-hero`;
    const kind = pl.paid ? "photo.scene_render_paid" : "photo.scene_render";
    await enqueue(db, kind, { sceneId: pl.sceneId, photoId: hero, expId: heroExp, guidance: null, testOverride: !!pl.testOverride, stage: pl.stage, auth: pl.auth }, { key: `${kind}:${heroExp}:${hero}`, maxAttempts: pl.paid ? 1 : 2, priority: 8 });
    // the others wait for the hero when guidance is used (scene.finish_gallery re-checks and queues them)
    await enqueue(db, "scene.finish_gallery", { ...pl, guidance, hero, heroExp, others: usable.slice(1) }, { key: `scene_finish:${pl.expPrefix}`, maxAttempts: 60, priority: 7 });
    return { hero, others: usable.length - 1, guidance };
  },
  "scene.finish_gallery": async ({ db, job }) => {
    const pl = job.payload as { sceneId: string; expPrefix: string; guidance?: { scale: number } | null; hero: string; heroExp: string; others: string[]; testOverride?: boolean; paid?: boolean; stage?: string; auth?: string };
    const kind = pl.paid ? "photo.scene_render_paid" : "photo.scene_render";
    const hv = (await db.query<{ id: string }>("SELECT id FROM photo_versions WHERE photo_id = $1 AND provider = 'autoscene' AND params->>'expId' = $2", [pl.hero, pl.heroExp]))[0];
    if (!hv) {
      const hj = (await db.query<{ status: string }>("SELECT status FROM jobs WHERE kind = $2 AND payload->>'expId' = $1 ORDER BY id DESC LIMIT 1", [pl.heroExp, kind]))[0];
      if (hj?.status === "failed" || hj?.status === "cancelled") throw new PermanentPhotoError("The hero photo could not be rendered: the gallery stops here.");
      throw new Error("waiting for the hero photo");   // retried later (attempts are many and cheap: no call is made here)
    }
    // a hero result with a defect must not be copied into the guided angles (rule gallery.hold_on_flagged_hero)
    if (pl.guidance && !(pl as { released?: boolean }).released) {
      const { ruleStatus } = await import("@/lib/photo/qc");
      const st = await ruleStatus(db, "gallery.hold_on_flagged_hero");
      if (st === "enabled" || st === "testing") {
        const hc = (await db.query<{ checks: { qc?: unknown; autoVerdict?: string; flags?: { code: string; severity: string; label: string }[]; notes?: string[] } }>("SELECT checks FROM photo_versions WHERE id = $1", [hv.id]))[0]?.checks ?? {};
        if (!hc.qc) throw new Error("waiting for the hero photo's checks");   // retried; no call is made here
        const { HOLD_CODES } = await import("@/lib/photo/approval");
        const bad = (hc.flags ?? []).filter((f) => HOLD_CODES.has(f.code) && f.severity === "critical").map((f) => f.label);
        const testNotes = ((hc as { qc?: { notes?: string[] } }).qc?.notes ?? []).filter((t) => t.startsWith("test rule:"));
        if (bad.length && st === "enabled") {
          const hold = { at: new Date().toISOString(), heroVersion: hv.id, reasons: bad, payload: pl };
          await db.query("UPDATE scenes SET analysis = analysis || jsonb_build_object('hold', $2::jsonb), updated_at = now() WHERE id = $1", [pl.sceneId, JSON.stringify(hold)]);
          await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('autoscene', 'gallery.held', $1, $2)", [pl.sceneId, JSON.stringify({ heroVersion: hv.id, reasons: bad, others: pl.others.length, paid: !!pl.paid })]);
          return { held: true, reasons: bad, queued: 0 };
        }
        if (bad.length || testNotes.length) await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('autoscene', 'gallery.would_hold', $1, $2)", [pl.sceneId, JSON.stringify({ heroVersion: hv.id, reasons: [...bad, ...testNotes], rule: st })]);
      }
    }
    let n = 0;
    for (const p of pl.others) {
      const exp = `${pl.expPrefix}-${pl.guidance ? "guided" : "prompt"}`;
      const q = await enqueue(db, kind, { sceneId: pl.sceneId, photoId: p, expId: exp, guidance: pl.guidance ? { versionId: hv.id, scale: pl.guidance.scale, includeCar: false } : null, testOverride: !!pl.testOverride, stage: pl.stage, auth: pl.auth },
        { key: `${kind}:${exp}:${p}`, maxAttempts: pl.paid ? 1 : 2, priority: 8 });
      if (q.created) n++;
    }
    await enqueue(db, "scene.check_gallery", { sceneId: pl.sceneId, expPrefix: pl.expPrefix, photos: [pl.hero, ...pl.others] }, { key: `scene_check:${pl.expPrefix}`, maxAttempts: 40, priority: 6 });
    return { queued: n };
  },
  /** Gallery consistency after all renders: flags (or, when far apart, rejects) photos that do not look like the same place. */
  "scene.check_gallery": async ({ db, job }) => {
    const pl = job.payload as { sceneId: string; expPrefix: string; photos: string[] };
    const vs = await db.query<{ id: string; photo_id: string; checks: { qc?: { stats?: unknown } } }>(
      "SELECT id, photo_id, checks FROM photo_versions WHERE provider = 'autoscene' AND params->>'sceneId' = $1 AND params->>'expId' LIKE $2", [pl.sceneId, `${pl.expPrefix}-%`]);
    const pending = await db.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE ((kind IN ('photo.scene_render', 'photo.scene_render_paid') AND payload->>'expId' LIKE $2) OR kind = 'photo.scene_qc') AND payload->>'sceneId' = $1 AND status IN ('queued', 'running')", [pl.sceneId, `${pl.expPrefix}-%`]);
    if (Number(pending[0]?.n ?? 0) > 0) throw new Error("waiting for the gallery's renders");
    const { checkGallery } = await import("@/lib/photo/autoscene");
    return checkGallery(db, pl.sceneId, vs);
  },
  /** AutoScene consistency experiment on the FREE sandbox only (watermarked, never deliverable): the locked scene
   *  prompt and seed, optionally guided by the hero photo's result. */
  "photo.scene_render": async ({ db, job, fetch: f }) => {
    const pl = job.payload as { sceneId: string; photoId: string; expId: string; guidance?: { versionId: string; scale: number; includeCar: boolean } | null; promptOverride?: string; testOverride?: boolean };
    const { SCENE_PROVIDER, guidancePlate, sceneResultPath } = await import("@/lib/photo/autoscene");
    const { sandboxGuidedBackground } = await import("@/lib/providers/photoroom");
    const done = await db.query("SELECT 1 FROM photo_versions WHERE photo_id = $1 AND provider = $2 AND params->>'expId' = $3", [pl.photoId, SCENE_PROVIDER, pl.expId]);
    if (done.length) return { reused: true };
    const sc = (await db.query<{ prompt: string; seed: string; collection: string; variant: string }>("SELECT prompt, seed, collection, variant FROM scenes WHERE id = $1", [pl.sceneId]))[0];
    if (!sc) throw new PermanentPhotoError("Scene not found.");
    const ph = (await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [pl.photoId]))[0];
    if (!ph) throw new PermanentPhotoError("Photo not found.");
    const ok = await externalAllowed(db, ph);
    if (!ok.ok) throw new PermanentPhotoError(`Not sent: ${ok.reason}.`);
    const { preRenderGate } = await import("@/lib/photo/qc");
    const g = await preRenderGate(db, pl.photoId);
    // free-sandbox test override (logged, watermarked, never deliverable): the photo is rendered anyway so the gate's
    // decision can be scored against the result; the gate's decision is kept with the result
    if (!g.send && !pl.testOverride) throw new PermanentPhotoError(`Not sent: ${g.why}. Nothing was sent.`);
    let guidance: Buffer | null = null;
    if (pl.guidance) {
      const hv = (await db.query<{ photo_id: string; path: string }>("SELECT photo_id, path FROM photo_versions WHERE id = $1", [pl.guidance.versionId]))[0];
      if (!hv) throw new PermanentPhotoError("Guidance result not found.");
      const png = abs(hv.path).replace(/result\.jpg$/, "result.png"), file = fs.existsSync(png) ? png : abs(hv.path);
      if (pl.guidance.includeCar) guidance = await sharp(file).resize(2048, 2048, { fit: "inside" }).png().toBuffer();
      else {
        const { vehicleMask } = await import("@/lib/photo/qc");
        const plate = path.join(DIRS.work(), "scene-plates", `${pl.guidance.versionId}.png`);
        if (!fs.existsSync(plate)) await guidancePlate(file, await vehicleMask(db, hv.photo_id), plate);
        guidance = fs.readFileSync(plate);
      }
    }
    await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
    const prompt = pl.promptOverride ?? sc.prompt;
    const img = fs.readFileSync(abs(ph.original_path));
    const dims = { width: ph.width ?? 0, height: ph.height ?? 0 };
    const t0 = Date.now();
    let png: Buffer;
    try { png = await sandboxGuidedBackground(f, img, ph.original_name, dims, guidance, { prompt, seed: Number(sc.seed), scale: pl.guidance?.scale ?? 0, expand: "never" }); }
    catch (e) { await recordUsage(db, { provider: "photoroom", operation: "sandbox.scene_render", ok: false, sandbox: true, units: 1, jobId: job.id, detail: String(e).slice(0, 200) }); throw e; }
    const ms = Date.now() - t0;
    await recordUsage(db, { provider: "photoroom", operation: "sandbox.scene_render", ok: true, sandbox: true, units: 1, jobId: job.id, detail: pl.expId });
    const dir = sceneResultPath(pl.photoId, pl.expId); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "result.png"), png);
    await sharp(png).jpeg({ quality: 90 }).toFile(path.join(dir, "result.jpg"));
    const { preservation } = await import("@/lib/photo/collection-test");
    const pres = await preservation(abs(ph.original_path), png, pl.photoId).catch(() => null);
    const v = await db.query<{ id: string }>("INSERT INTO photo_versions (photo_id, kind, provider, path, sandbox, params, checks) VALUES ($1, 'composite', $2, $3, true, $4, $5) RETURNING id",
      [pl.photoId, SCENE_PROVIDER, rel(path.join(dir, "result.jpg")), JSON.stringify({ sceneId: pl.sceneId, expId: pl.expId, testId: pl.expId, collection: sc.collection, variant: sc.variant, prompt, seed: Number(sc.seed), guidance: pl.guidance ?? null, ms, billing: "sandbox", gate: { send: g.send, why: g.why ?? null }, testOverride: !!pl.testOverride }),
        JSON.stringify({ verdict: "test", preservation: pres, flags: [{ code: "sandbox_watermark", severity: "info", label: "Free sandbox experiment (watermarked): never deliverable" }] })]);
    await enqueue(db, "photo.scene_qc", { versionId: v[0].id, sceneId: pl.sceneId }, { key: `scene_qc:${v[0].id}`, maxAttempts: 2, priority: 8 });
    return { versionId: v[0].id, ms };
  },
  /** The local quality checks of an AutoScene result ($0), as their own job so Photoroom calls can run in parallel
   *  lanes while these CPU-heavy checks stay one at a time. */
  "photo.scene_qc": async ({ db, job }) => {
    const { versionId } = job.payload as { versionId: string };
    const t0 = Date.now();
    const { postRenderChecks } = await import("@/lib/photo/qc");
    const r = await postRenderChecks(db, versionId).catch((e) => { throw new Error(`checks failed: ${e instanceof Error ? e.message : String(e)}`); });
    return { autoRejected: r?.autoRejected ?? null, ms: Date.now() - t0 };
  },
  /** PAID AutoScene render (Phase 3b, authorized by Casey 30 Dec 2026 19:21: at most 19 existing Photoroom credits).
   *  Same request as the free sandbox render, on the production key, full resolution and without watermark. Only a
   *  gallery a person confirmed, only a collection offered for sale, each photo once: a credit is claimed in ONE atomic
   *  database update BEFORE the call (overall authorization, the stage ceiling, never the same photo twice), the
   *  account and monthly limits are checked first, an interrupted call stays counted, nothing is retried. A result is
   *  never approved automatically. */
  "photo.scene_render_paid": async ({ db, job, fetch: f }) => {
    const pl = job.payload as { sceneId: string; photoId: string; expId: string; guidance?: { versionId: string; scale: number; includeCar: boolean } | null; stage?: string; auth?: string };
    const stage = String(pl.stage ?? "");
    // which standing allowance pays: the test credits, or the dealership demonstrations (from 1 Jan 2027)
    const authKey = pl.auth === "demo" ? "demo_paid_authorization" : pl.auth === "client" ? "client_paid_authorization" : "collection_paid_authorization";
    const claimKey = `scene:${pl.expId}:${pl.photoId}`;
    const stop = (m: string): never => { throw new PermanentPhotoError(`Paid render ${pl.expId}: ${m.replace(/HTTP 429/g, "status 429").replace(/^Could not reach/, "No connection to")} Not retried.`); };
    if (pl.auth === "demo" && !stage.startsWith("demo:")) stop("a demonstration needs its dealership.");
    if (pl.auth === "client" && !stage.startsWith("client:")) stop("client work needs its client.");
    if (!stage) stop("no stage allowance given.");
    const { SCENE_PROVIDER, guidancePlate, sceneResultPath } = await import("@/lib/photo/autoscene");
    const done = await db.query("SELECT 1 FROM photo_versions WHERE photo_id = $1 AND provider = $2 AND params->>'expId' = $3", [pl.photoId, SCENE_PROVIDER, pl.expId]);
    if (done.length) return { reused: true };
    const sc = (await db.query<{ prompt: string; seed: string; collection: string; variant: string; status: string; analysis: { confirmation?: { photos: string[] } } }>("SELECT prompt, seed, collection, variant, status, analysis FROM scenes WHERE id = $1", [pl.sceneId]))[0];
    if (!sc) stop("scene not found.");
    if (sc.status !== "locked" || !sc.analysis.confirmation?.photos.includes(pl.photoId)) stop("this photo is not in a gallery a person confirmed.");
    const { isLaunch } = await import("@/lib/photo/collections");
    if (!isLaunch(sc.collection)) stop("this collection is still in development and is not rendered on paid credits.");
    // preview collections stay on free watermarked previews until Casey approves a paid validation for that collection
    const { previewFor } = await import("@/lib/photo/autoscene");
    const pv = previewFor(sc.collection, sc.variant);
    if (pv) {
      const { getSetting } = await import("@/lib/sales");
      const ok = await getSetting<{ keys: string[] }>(db, "preview_paid_validation", { keys: [] });
      if (!ok.keys.includes(pv.key) || pl.auth === "client" || pl.auth === "demo") stop(`${pv.name} is a preview collection: free previews only until you approve its paid validation.`);
    }
    const ph = (await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [pl.photoId]))[0];
    if (!ph) stop("photo not found.");
    const ok = await externalAllowed(db, ph);
    if (!ok.ok) stop(`${ok.reason}.`);
    // the same pre-render check as the free path (2 Jan 2027): an unsuitable original never spends a credit
    const { preRenderGate } = await import("@/lib/photo/qc");
    const gate = await preRenderGate(db, pl.photoId);
    if (!gate.send) stop(`not sent: ${gate.why}. No credit was used.`);
    if (pl.auth === "demo") {
      const { demoAuth } = await import("@/lib/demos");
      const da = await demoAuth(db);
      if (!da) stop("no demonstration allowance is recorded.");
      if (Date.now() < new Date(da!.startsAt).getTime()) stop("the demonstration allowance starts on 1 January 2027.");
      const owner = (await db.query<{ dealership_id: string | null }>("SELECT c.dealership_id FROM clients c WHERE c.id = $1", [ph.client_id ?? null]))[0]?.dealership_id;
      if (!owner || `demo:${owner}` !== stage) stop("a demonstration may only use that dealership's own photos.");
    }
    if (pl.auth === "client") {
      if (!ph.client_id || `client:${ph.client_id}` !== stage) stop("client work may only use that client's own photos.");
      const { clientAllowance } = await import("@/lib/client-allowance");
      const ca = await clientAllowance(db, ph.client_id!);
      if (!ca.active) stop("no active production allowance for this client.");
      if (ca.missing.length) stop(`${ca.missing.join("; ")}.`);
    }
    const { isSet } = await import("@/lib/env");
    if (!isSet("PHOTOROOM_PRODUCTION_KEY")) stop("no paid key is saved.");
    let guidance: Buffer | null = null;
    if (pl.guidance) {
      const hv = (await db.query<{ photo_id: string; path: string; sandbox: boolean }>("SELECT photo_id, path, sandbox FROM photo_versions WHERE id = $1", [pl.guidance.versionId]))[0];
      if (!hv) stop("guidance result not found.");
      if (hv.sandbox) stop("guidance must come from a paid (unwatermarked) hero result.");
      const png = abs(hv.path).replace(/result\.jpg$/, "result.png"), file = fs.existsSync(png) ? png : abs(hv.path);
      const { vehicleMask } = await import("@/lib/photo/qc");
      const plate = path.join(DIRS.work(), "scene-plates", `${pl.guidance.versionId}.png`);
      if (!fs.existsSync(plate)) await guidancePlate(file, await vehicleMask(db, hv.photo_id), plate);
      guidance = fs.readFileSync(plate);
    }
    const { getAccount, liveGuidedBackground } = await import("@/lib/providers/photoroom-live");
    const { evaluateProduction, productionPlan, productionCallsThisMonth } = await import("@/lib/photo/production");
    const plan = await productionPlan(db);
    const before = await getAccount(f, "production");
    const reasons = evaluateProduction(before, plan, 1, await productionCallsThisMonth(db));
    if (reasons.length) stop(reasons.join(" "));
    const claimed = await db.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(jsonb_set(value, '{used}', to_jsonb((value->>'used')::numeric + 1)),
        '{done}', COALESCE(value->'done', '[]'::jsonb) || to_jsonb($1::text)),
        '{stageUsed}', COALESCE(value->'stageUsed', '{}'::jsonb) || jsonb_build_object($2::text, COALESCE((value->'stageUsed'->>$2)::numeric, 0) + 1)), updated_at = now()
      WHERE key = $3 AND (value->>'used')::numeric + 1 <= (value->>'max')::numeric AND NOT (COALESCE(value->'done', '[]'::jsonb) ? $1)
        AND value->'caps'->>$2 IS NOT NULL AND COALESCE((value->'stageUsed'->>$2)::numeric, 0) + 1 <= (value->'caps'->>$2)::numeric RETURNING value`, [claimKey, stage, authKey]);
    if (!claimed.length) {
      const a = (await db.query<{ value: { done?: string[]; caps?: Record<string, number>; stageUsed?: Record<string, number> } }>("SELECT value FROM app_settings WHERE key = $1", [authKey]))[0]?.value;
      if (a?.done?.includes(claimKey)) stop("this photo already ran on paid credits (never sent twice).");
      if (a?.caps?.[stage] == null) stop(`no credit allowance is set for ${stage}.`);
      const cap = a?.caps?.[stage] ?? 0;
      if ((a?.stageUsed?.[stage] ?? 0) + 1 > cap) stop(`the ${cap}-credit allowance for ${stage} would be exceeded (${a?.stageUsed?.[stage] ?? 0} used). Ask Casey before going further.`);
      stop("the authorized credits are used up.");
    }
    const price = plan ? plan.monthly_price_usd / plan.subscription : 0;
    try { await assertAllowed(db, "photoroom", { estCostUsd: price, sandbox: false, units: 1 }); }
    catch (e) { await refund(db, claimKey, stage, authKey); stop(e instanceof Error ? e.message : String(e)); }
    const img = fs.readFileSync(abs(ph.original_path));
    const dims = { width: ph.width ?? 0, height: ph.height ?? 0 };
    let called = false, png: Buffer;
    const t0 = Date.now();
    try { called = true; png = (await liveGuidedBackground(f, img, ph.original_name, dims, guidance, { prompt: sc.prompt, seed: Number(sc.seed), scale: pl.guidance?.scale ?? 0, expand: "never" })).png; }
    catch (err) {
      await recordUsage(db, { provider: "photoroom", operation: "production.scene_render", ok: false, sandbox: false, units: 0, costUsd: 0, jobId: job.id, detail: `${claimKey}: ${String(err).slice(0, 280)}` });
      return stop(err instanceof Error ? err.message : String(err));
    }
    const ms = Date.now() - t0;
    void called;
    const after = await getAccount(f, "production").catch(() => null);
    // ONE credit per successful edit (Photoroom Plus). The balance change is NOT used to count: with parallel calls it
    // includes the other lane's call (31 Dec 2026: 7 renders were counted as 12). Photoroom's own balance is kept with
    // the result and reconciled against the records afterwards.
    const used = 1;
    await recordUsage(db, { provider: "photoroom", operation: "production.scene_render", ok: true, sandbox: false, units: used, costUsd: price * used, jobId: job.id, detail: claimKey });
    const dir = sceneResultPath(pl.photoId, pl.expId); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "result.png"), png);
    await sharp(png).jpeg({ quality: 92 }).toFile(path.join(dir, "result.jpg"));
    const { preservation } = await import("@/lib/photo/collection-test");
    const pres = await preservation(abs(ph.original_path), png, pl.photoId).catch(() => null);
    const v = await db.query<{ id: string }>("INSERT INTO photo_versions (photo_id, kind, provider, path, sandbox, params, checks) VALUES ($1, 'composite', $2, $3, false, $4, $5) RETURNING id",
      [pl.photoId, SCENE_PROVIDER, rel(path.join(dir, "result.jpg")), JSON.stringify({ sceneId: pl.sceneId, expId: pl.expId, testId: pl.expId, collection: sc.collection, variant: sc.variant, prompt: sc.prompt, seed: Number(sc.seed), guidance: pl.guidance ?? null, ms, billing: "paid", credits: used, balanceAfter: after?.available ?? null, stage }),
        JSON.stringify({ verdict: "test", preservation: pres, flags: [{ code: "needs_owner_approval", severity: "info", label: "Paid render: never delivered until you approve it" }] })]);
    await enqueue(db, "photo.scene_qc", { versionId: v[0].id, sceneId: pl.sceneId }, { key: `scene_qc:${v[0].id}`, maxAttempts: 2, priority: 8 });
    return { versionId: v[0].id, ms, credits: used };
  },
  /** Local quality analysis of an original ($0): suitability and environment compatibility. */
  "photo.qc_analyse": async ({ db, job }) => {
    const { photoId } = job.payload as { photoId: string };
    const { analyseSuitability, analyseCompatibility } = await import("@/lib/photo/qc");
    const s = await analyseSuitability(db, photoId, { fresh: true });
    const c = await analyseCompatibility(db, photoId);
    return { suitability: (s.result as { decision: unknown }).decision, best: c.recommendation.best };
  },
  /** Re-runs the automatic checks on an existing collection test result ($0). */
  "photo.qc_recheck": async ({ db, job }) => {
    const { versionId } = job.payload as { versionId: string };
    const { postRenderChecks } = await import("@/lib/photo/qc");
    const r = await postRenderChecks(db, versionId);
    return r ? { autoRejected: r.autoRejected, reasons: r.reasons, ms: r.ms } : { skipped: true };
  },
  /** PAID collection test render (authorized 28 Dec 2026 23:25: up to 100 existing Photoroom credits, within the
   *  monthly spending limit; no purchases, no upgrades). Same request as the free sandbox test it replaces. A credit is
   *  claimed BEFORE the call (an interrupted call counts), the real cost is read from the account balance afterwards,
   *  each test runs once and is never retried, and the account and monthly limits are checked first. */
  "photo.collection_test_paid": async ({ db, job, fetch: f }) => {
    const { testId } = job.payload as { testId: string };
    const stop = (m: string): never => { throw new PermanentPhotoError(`Paid test ${testId}: ${m.replace(/HTTP 429/g, "status 429").replace(/^Could not reach/, "No connection to")} Not retried.`); };
    const { runCollectionTest, testItem, TEST_PROVIDER } = await import("@/lib/photo/collection-test");
    const t = testItem(testId);
    if ((job.payload as { photoId?: string }).photoId !== t.photoId) stop("test and photo do not match.");
    const done = await db.query("SELECT 1 FROM photo_versions WHERE photo_id = $1 AND provider = $2 AND params->>'testId' = $3", [t.photoId, TEST_PROVIDER, testId]);
    if (done.length) return { reused: true };
    // the same photo, prompt and seed was already rendered by another test: reuse it, no credit, no call
    const { collectionPrompt, COLLECTION } = await import("@/lib/photo/collections");
    const twin = await db.query("SELECT 1 FROM photo_versions WHERE photo_id = $1 AND provider = $2 AND params->>'prompt' = $3 AND (params->>'seed')::bigint = $4",
      [t.photoId, TEST_PROVIDER, collectionPrompt(t.collection, t.variant, t.wording, t.weather), COLLECTION[t.collection].seed]);
    if (twin.length) return runCollectionTest(db, testId, async () => { throw new Error("no call expected"); }, "paid");
    const ph = (await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [t.photoId]))[0];
    if (!ph) stop("photo not found.");
    const ok = await externalAllowed(db, ph);
    if (!ok.ok) stop(`${ok.reason}.`);
    const { vehicleGuard } = await import("@/lib/photo/collection-test");
    const guard = await vehicleGuard(db, t.photoId);
    if (guard) stop(`not rendered: ${guard}. Nothing was sent.`);
    await gateOrStop(db, t.photoId, testId, (m) => stop(m));
    const { isSet } = await import("@/lib/env");
    if (!isSet("PHOTOROOM_PRODUCTION_KEY")) stop("no paid key is saved.");
    const { getAccount, liveGuidedBackground } = await import("@/lib/providers/photoroom-live");
    const { evaluateProduction, productionPlan, productionCallsThisMonth } = await import("@/lib/photo/production");
    const plan = await productionPlan(db);
    const before = await getAccount(f, "production");
    const reasons = evaluateProduction(before, plan, 1, await productionCallsThisMonth(db));
    if (reasons.length) stop(reasons.join(" "));
    // ONE atomic claim (a single UPDATE, so two jobs running at the same time cannot both pass): the overall
    // authorization, this test not already claimed, and the stage ceiling if one was set (credits counted per stage
    // in the same record). The claim is made BEFORE the call and survives restarts; an interrupted call stays counted.
    const stage = String(t.stage);
    const claimed = await db.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(jsonb_set(value, '{used}', to_jsonb((value->>'used')::numeric + 1)),
        '{done}', COALESCE(value->'done', '[]'::jsonb) || to_jsonb($1::text)),
        '{stageUsed}', COALESCE(value->'stageUsed', '{}'::jsonb) || jsonb_build_object($2::text, COALESCE((value->'stageUsed'->>$2)::numeric, 0) + 1)), updated_at = now()
      WHERE key = 'collection_paid_authorization' AND (value->>'used')::numeric + 1 <= (value->>'max')::numeric AND NOT (COALESCE(value->'done', '[]'::jsonb) ? $1)
        AND (value->'caps'->>$2 IS NULL OR COALESCE((value->'stageUsed'->>$2)::numeric, 0) + 1 <= (value->'caps'->>$2)::numeric) RETURNING value`, [testId, stage]);
    if (!claimed.length) {
      const a = (await db.query<{ value: { used: number; max: number; done?: string[]; caps?: Record<string, number>; stageUsed?: Record<string, number> } }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value;
      if (a?.done?.includes(testId)) stop("this test already ran on paid credits (never sent twice).");
      if (a?.caps?.[stage] != null && (a.stageUsed?.[stage] ?? 0) + 1 > a.caps[stage]) stop(`the ${a.caps[stage]}-credit allowance for Stage ${stage} would be exceeded (${a.stageUsed?.[stage] ?? 0} used). Ask Casey before going further.`);
      stop("the authorized credits are used up.");
    }
    let called = false;
    // reserve the call in the spending record before it is sent (settled below; an interruption leaves it counted)
    const price = plan ? plan.monthly_price_usd / plan.subscription : 0;
    try { await assertAllowed(db, "photoroom", { estCostUsd: price, sandbox: false, units: 1 }); }
    catch (e) { await refund(db, testId, stage); stop(e instanceof Error ? e.message : String(e)); }
    try {
      const r = await runCollectionTest(db, testId, async (image, filename, dims, o) => {
        called = true;
        return (await liveGuidedBackground(f, image, filename, dims, null, { prompt: o.prompt, seed: o.seed, scale: 0, expand: "never" })).png;
      }, "paid");
      const after = await getAccount(f, "production").catch(() => null);
      const used = after?.available != null && before.available != null ? Math.max(0, +(before.available - after.available).toFixed(2)) : 1;
      if (used !== 1) await db.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(value, '{used}', to_jsonb((value->>'used')::numeric + $1::numeric)),
          '{stageUsed}', COALESCE(value->'stageUsed', '{}'::jsonb) || jsonb_build_object($2::text, COALESCE((value->'stageUsed'->>$2)::numeric, 0) + $1::numeric)) WHERE key = 'collection_paid_authorization'`, [used - 1, stage]);
      await recordUsage(db, { provider: "photoroom", operation: "production.collection_test", ok: true, sandbox: false, units: used, costUsd: price * used, jobId: job.id, detail: testId });
      if ("versionId" in r && !("reused" in r)) await db.query("UPDATE photo_versions SET params = params || $2::jsonb WHERE id = $1", [r.versionId, JSON.stringify({ credits: used, balanceAfter: after?.available ?? null })]);
      return { ...r, credits: used };
    } catch (err) {
      await recordUsage(db, { provider: "photoroom", operation: "production.collection_test", ok: false, sandbox: false, units: 0, costUsd: 0, jobId: job.id, detail: `${testId}: ${String(err).slice(0, 280)}${called ? "" : " (not sent)"}` });
      if (!called) await refund(db, testId, stage);
      stop(err instanceof Error ? err.message : String(err));
    }
  },
  /** PAID run of one experiment you authorized (Dec 27, 2026: at most five calls, from the Plus subscription). The
   *  request is identical to the free sandbox experiment it replaces. Each experiment is claimed BEFORE its call (an
   *  interrupted call counts), can run only once, and is never retried; the account and monthly limits are checked first. */
  "photo.guided_bg_paid": async ({ db, job, fetch: f }) => {
    const pl = job.payload as { photoId: string; env: string; scale: number; prompt?: string; expand?: "auto" | "never"; model?: string; label: string };
    const stop = (m: string): never => { throw new PermanentPhotoError(`Paid experiment ${pl.label}: ${m.replace(/HTTP 429/g, "status 429").replace(/^Could not reach/, "No connection to")} Not retried.`); };
    const auth = (await db.query<{ value: { max: number; used: number; done: string[]; jobs: { label: string; payload: unknown }[] } }>(
      "SELECT value FROM app_settings WHERE key = 'guided_paid_authorization'"))[0]?.value;
    const spec = auth?.jobs.find((j) => j.label === pl.label);
    if (!auth || !spec || JSON.stringify(spec.payload) !== JSON.stringify(pl)) stop("not covered by your authorization.");
    const { ENV, platePath } = await import("@/lib/photo/environments");
    const e = ENV[pl.env]; if (!e || e.kind !== "plate") stop("unknown environment.");
    const out = path.join(DIRS.work(), "guided-tests", `${pl.photoId}-${pl.label.replace(/[^a-z0-9-]/gi, "")}-paid.png`);
    if (fs.existsSync(out)) return { file: out, reused: true };
    const p = (await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [pl.photoId]))[0];
    if (!p) stop("photo not found.");
    const allowed = await externalAllowed(db, p);
    if (!allowed.ok) stop(`${allowed.reason}.`);
    const { isSet } = await import("@/lib/env");
    if (!isSet("PHOTOROOM_PRODUCTION_KEY")) stop("no paid key is saved.");
    const { getAccount, liveGuidedBackground } = await import("@/lib/providers/photoroom-live");
    const { evaluateProduction, productionPlan, productionCallsThisMonth } = await import("@/lib/photo/production");
    const plan = await productionPlan(db);
    const before = await getAccount(f, "production");
    const reasons = evaluateProduction(before, plan, 1, await productionCallsThisMonth(db));
    if (reasons.length) stop(reasons.join(" "));
    // claim: one of the authorized calls, and this experiment only once (atomic)
    const claimed = await db.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(value, '{used}', to_jsonb((value->>'used')::int + 1)),
        '{done}', COALESCE(value->'done', '[]'::jsonb) || to_jsonb($1::text)), updated_at = now()
      WHERE key = 'guided_paid_authorization' AND (value->>'used')::int < (value->>'max')::int AND NOT (COALESCE(value->'done', '[]'::jsonb) ? $1) RETURNING value`, [pl.label]);
    if (!claimed.length) stop("the authorized number of calls is used up, or this experiment already ran.");
    let r: { png: Buffer; headers: Record<string, string> };
    try {
      r = await liveGuidedBackground(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) },
        pl.scale > 0 ? fs.readFileSync(platePath(pl.env)) : null, { prompt: pl.prompt ?? e.prompt!, seed: e.seed!, scale: pl.scale, expand: pl.expand, model: pl.model });
    } catch (err) {
      await recordUsage(db, { provider: "photoroom", operation: "production.guided_bg_test", ok: false, sandbox: false, units: 0, costUsd: 0, jobId: job.id, detail: `${pl.label}: ${String(err).slice(0, 280)}` });
      stop(err instanceof Error ? err.message : String(err));
    }
    const after = await getAccount(f, "production").catch(() => null);
    const used = after?.available != null && before.available != null ? Math.max(1, before.available - after.available) : 1;
    const price = plan ? plan.monthly_price_usd / plan.subscription : 0;
    await recordUsage(db, { provider: "photoroom", operation: "production.guided_bg_test", ok: true, sandbox: false, units: used, costUsd: price * used, jobId: job.id, detail: pl.label });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, r!.png);
    fs.writeFileSync(out.replace(/\.png$/, ".json"), JSON.stringify({ label: pl.label, payload: pl, response: r!.headers, balanceBefore: before.available, balanceAfter: after?.available ?? null, at: new Date().toISOString() }, null, 1));
    return { file: out, balanceBefore: before.available, balanceAfter: after?.available ?? null };
  },
  /** Free SANDBOX preview of an environment's empty scene (watermarked; approved by you on the Portfolio page). */
  "photo.environment_preview": async ({ db, job, fetch: f }) => {
    const { env } = job.payload as { env: string };
    const { ENV, platePath } = await import("@/lib/photo/environments");
    const e = ENV[env]; if (!e || e.kind !== "plate") throw new PermanentPhotoError("Unknown environment.");
    await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
    const { sandboxImageFromPrompt } = await import("@/lib/providers/photoroom");
    let png: Buffer;
    try { png = await sandboxImageFromPrompt(f, e.prompt!, e.seed!); await recordUsage(db, { provider: "photoroom", operation: "environment_preview", ok: true, sandbox: true, units: 1, costUsd: 0, jobId: job.id, detail: env }); }
    catch (err) { await recordUsage(db, { provider: "photoroom", operation: "environment_preview", ok: false, sandbox: true, units: 0, costUsd: 0, jobId: job.id, detail: String(err).slice(0, 300) }); wrapPhotoroom(err); }
    const file = platePath(env).replace(/\.png$/, "-sandbox-preview.png");
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, png!);
    return { file };
  },
  /** $0, local: one of the six signature environments from an existing Photoroom cutout (no call). */
  "photo.environment_compose": async ({ db, job }) => {
    const { photoId, padId, env } = job.payload as { photoId: string; padId: string; env: string };
    const { composeEnvironment } = await import("@/lib/photo/env-compose");
    const { ENV, envState } = await import("@/lib/photo/environments");
    if (!ENV[env]) throw new PermanentPhotoError(`Unknown environment ${env}`);
    const pad = (await db.query<{ path: string; sandbox: boolean }>("SELECT path, sandbox FROM photo_versions WHERE id = $1 AND photo_id = $2", [padId, photoId]))[0];
    if (!pad) throw new PermanentPhotoError("Cutout not found.");
    const p = await photo(db, photoId);
    const t0 = Date.now();
    const r = await composeEnvironment(abs(pad.path), Number(p.width), env, (await envState(db)).plateHorizon[env]);
    const versionId = crypto.randomUUID(), dir = resultDir(photoId, versionId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `environment-${env.slice(4)}.jpg`);
    fs.writeFileSync(file, r.buf);
    const flags = pad.sandbox ? [{ code: "sandbox_watermark", severity: "critical", label: "Photoroom sandbox output (watermarked): test only" }] : [];
    await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
       VALUES ($1, $2, 'composite', $3, 'environment', $4, $5, $6, 'pending')`,
      [versionId, photoId, rel(file), pad.sandbox, JSON.stringify({ background: env, backgroundName: ENV[env].name, padId }),
        JSON.stringify({ vehicleBox: r.box, size: r.size, flags, verdict: pad.sandbox ? "flagged" : "unreviewed", ms: Date.now() - t0 })]);
    return { versionId };
  },
  "photo.live_analysis": async (ctx) => {
    const r = await runLiveAnalysis(ctx);
    // the primary independent inspector (RF-DETR-Seg, local, about 2 s) checks every new exterior studio result;
    // it only flags and annotates, it never changes a mask
    const photoId = (ctx.job.payload as { photoId?: string }).photoId;
    const { localConvertedModel } = await import("@/lib/photo/independent");
    if (photoId && localConvertedModel()) await enqueue(ctx.db, "photo.independent_check", { photoId, model: "rfdetr-seg-medium" },
      { key: `independent_check:rfdetr-seg-medium:${photoId}:${Date.now()}`, maxAttempts: 1, priority: 3 });
    return r;
  },
  "photo.shadow_style": (ctx) => runShadowStyle(ctx),
  "photo.sandbox_full": (ctx) => runSandboxFull(ctx),
  "photo.style_test": (ctx) => runStyleTest(ctx),
  "photo.environment": (ctx) => runEnvironment(ctx),
  "photo.interior_outline": (ctx) => runInteriorOutline(ctx),
  "photo.interior_reflection": (ctx) => runReflectionOutline(ctx),
  "photo.triage": (ctx) => runTriage(ctx),
  "photo.primary_outline": (ctx) => runPrimaryOutline(ctx),
  "photo.environment_recompose": (ctx) => runEnvironmentRecompose(ctx),
  "photo.interior_render": (ctx) => runInteriorRender(ctx),
  // $0, local: independent outline (ISNet) compared with Photoroom's; disagreement sends the photo to a person
  // the pinned, licence-checked model files of fixtures/models.json (free; hash-verified)
  async "models.download"() {
    const { downloadModels } = await import("@/lib/photo/models");
    return { files: await downloadModels() };
  },
  async "photo.independent_check"({ db, job }) {
    const { runIndependentCheck } = await import("@/lib/photo/independent");
    const { photoId, model } = job.payload as { photoId: string; model?: "isnet-general-use" | "birefnet-general-lite" | "rfdetr-seg-medium" };
    return runIndependentCheck(db, photoId, model);
  },
  async "photo.classify"({ db, job }) {
    const { photoId } = job.payload as { photoId: string };
    const p = await photo(db, photoId);
    const { classifyPhoto } = await import("@/lib/photo/classify");
    const f = await engineCall<import("@/lib/photo/classify").Features>("shotFeatures", { path: abs(p.original_path) }).catch(() => null);
    const r = await classifyPhoto(db, photoId, f);
    // optional local SigLIP engine: a second, image-based suggestion in its own background job
    const { siglipSetting } = await import("@/lib/jobs/siglip-handlers");
    if ((await siglipSetting(db)).enabled) await enqueue(db, "siglip.classify", { photoId }, { key: `siglip_classify:${photoId}`, maxAttempts: 2, priority: 4 });
    else await enqueue(db, "photo.triage", { photoId }, { key: `triage:${photoId}:${Date.now()}`, maxAttempts: 2, priority: 7 });
    return r;
  },

  async "photo.screen"({ db, job }) {
    const { photoId } = job.payload as { photoId: string };
    const { screenPhotoById } = await import("@/lib/photo/screening");
    const s = await screenPhotoById(db, photoId);
    return { verdict: s?.verdict ?? "no outline" };
  },

  async "photo.segment"({ db, job, fetch: f }) {
    const { batchId, photoId } = job.payload as { batchId: string; photoId: string };
    const p = await photo(db, photoId);
    const existing = await db.query<{ id: string }>("SELECT id FROM masks WHERE photo_id = $1 AND provider = 'photoroom'", [photoId]);
    let maskId = existing[0]?.id;
    const { typeSettled } = await import("@/lib/photo/classify");
    const pt = p as PhotoRow & { shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null };
    if (!typeSettled(pt)) throw new PermanentPhotoError("The photo type is not confirmed yet (exterior or which interior view): confirm it first. Nothing was sent.");
    // mixed views (door, tailgate or hood open) take the exterior process with the openings protected (see assertExterior)
    const isInterior = pt.shot_type !== "exterior" && pt.shot_type !== "mixed";
    if (!maskId) {
      await requireApproval(db, batchId, p, "segment");
      await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
      await db.query("UPDATE photos SET status = 'processing' WHERE id = $1", [photoId]);
      let out;
      try {
        out = await segmentMask(f, fs.readFileSync(abs(p.original_path)), p.original_name);
        await recordUsage(db, { provider: "photoroom", operation: "segment", ok: true, sandbox: true, jobId: job.id });
      } catch (e) {
        await recordUsage(db, { provider: "photoroom", operation: "segment", ok: false, sandbox: true, units: 0, jobId: job.id,
          detail: e instanceof Error ? e.message : String(e) });
        wrapPhotoroom(e);
      }
      const file = path.join(DIRS.masks(), photoId, "photoroom.png");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, out.png);
      const r = await db.query<{ id: string }>(
        "INSERT INTO masks (photo_id, provider, path, sandbox, uncertainty) VALUES ($1, 'photoroom', $2, true, $3) RETURNING id",
        [photoId, rel(file), out.uncertainty]);
      maskId = r[0].id;
    }
    const b = await db.query<{ operations: string[] }>("SELECT operations FROM photo_batches WHERE id = $1", [batchId]);
    if (isInterior) {
      // interior photos: the default outline is one of the two outlines of the interior process; no exterior step runs
      if (b[0]?.operations.includes("interior_outline"))
        await enqueue(db, "photo.interior_outline", { batchId, photoId }, { key: `interior_outline:${batchId}:${photoId}`, maxAttempts: 2 });
      if (b[0]?.operations.includes("primary_outline"))
        await enqueue(db, "photo.primary_outline", { batchId, photoId }, { key: `primary_outline:${batchId}:${photoId}`, maxAttempts: 2 });
      if (b[0]?.operations.includes("interior_reflection"))
        await enqueue(db, "photo.interior_reflection", { batchId, photoId }, { key: `interior_reflection:${batchId}:${photoId}`, maxAttempts: 2 });
      return { maskId, reused: existing.length > 0, interior: true };
    }
    await enqueue(db, "photo.screen", { photoId }, { key: `screen:${maskId}`, maxAttempts: 2 });
    await queueComposites(db, photoId, maskId);
    // crowded-lot research: the "main vehicle only" outline (regression: was only queued for interior photos)
    if (b[0]?.operations.includes("primary_outline"))
      await enqueue(db, "photo.primary_outline", { batchId, photoId }, { key: `primary_outline:${batchId}:${photoId}`, maxAttempts: 2 });
    for (const op of b[0]?.operations ?? []) {
      if (op.startsWith("style_test:"))
        await enqueue(db, "photo.style_test", { batchId, photoId, style: op.slice(11) }, { key: `style_test:${batchId}:${photoId}:${op}`, maxAttempts: 2 });
      if (op === "full_test") await enqueue(db, "photo.sandbox_full", { batchId, photoId }, { key: `sandbox_full:${batchId}:${photoId}`, maxAttempts: 2 });
      if (op.startsWith("environment:"))
        await enqueue(db, "photo.environment", { batchId, photoId, environment: op.slice(12) }, { key: `environment:${batchId}:${photoId}:${op}`, maxAttempts: 2 });
    }
    for (const op of b[0]?.operations ?? []) if (op.startsWith("shadow_style:"))
      await enqueue(db, "photo.shadow_style", { batchId, photoId, style: op.slice(13) }, { key: `shadow_style:${batchId}:${photoId}:${op}`, maxAttempts: 2 });
    if (b[0]?.operations.includes("edit_ai_shadow")) {
      const bg = await db.query<{ id: string }>("SELECT id FROM backgrounds WHERE slug = 'showroom-gray'");
      await enqueue(db, "photo.pr_edit", { batchId, photoId, backgroundId: bg[0].id }, { key: `pr_edit:${batchId}:${photoId}`, maxAttempts: 3 });
    }
    return { maskId, reused: existing.length > 0 };
  },

  async "photo.composite"({ db, job }) {
    const { photoId, maskId, backgroundId } = job.payload as { photoId: string; maskId: string; backgroundId: string };
    const p = await photo(db, photoId);
    const m = (await db.query<{ path: string; provider: string; sandbox: boolean; uncertainty: string | null }>(
      "SELECT path, provider, sandbox, uncertainty FROM masks WHERE id = $1", [maskId]))[0];
    const bg = (await db.query<{ slug: string; name: string; params: Record<string, unknown> }>(
      "SELECT slug, name, params FROM backgrounds WHERE id = $1", [backgroundId]))[0];
    if (!m || !bg) throw new PermanentPhotoError("Mask or background missing");
    const versionId = crypto.randomUUID();
    const outDir = resultDir(photoId, versionId);
    const report = await engineCall<{ flags: { severity: string }[]; files: { result: string } }>("runComposite", {
      originalPath: abs(p.original_path), maskPath: abs(m.path), params: bg.params, outDir,
      maskInfo: { sandbox: m.sandbox, uncertainty: m.uncertainty === null ? null : Number(m.uncertainty) },
    });
    await db.query(
      `INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
       VALUES ($1, $2, 'composite', $3, 'autostudio-compositor', $4, $5, $6, $7)`,
      [versionId, photoId, rel(path.join(outDir, report.files.result)), m.sandbox,
        JSON.stringify({ background: bg.slug, backgroundName: bg.name, maskProvider: m.provider, maskId }),
        JSON.stringify(report), report.flags.length ? "flagged" : "pending"]);
    await db.query("UPDATE photos SET status = 'needs_review' WHERE id = $1 AND status IN ('uploaded', 'queued', 'processing')", [photoId]);
    return { versionId, flags: report.flags.length };
  },

  async "photo.pr_edit"({ db, job, fetch: f }) {
    const { batchId, photoId, backgroundId } = job.payload as { batchId: string; photoId: string; backgroundId: string };
    const p = await photo(db, photoId);
    await requireApproval(db, batchId, p, "edit_ai_shadow");
    const m = (await db.query<{ path: string }>("SELECT path FROM masks WHERE photo_id = $1 AND provider = 'photoroom'", [photoId]))[0];
    if (!m) throw new Error("Waiting for the Photoroom mask");
    const bg = (await db.query<{ slug: string; params: Record<string, unknown> }>("SELECT slug, params FROM backgrounds WHERE id = $1", [backgroundId]))[0];
    await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
    const versionId = crypto.randomUUID();
    const outDir = resultDir(photoId, versionId);
    fs.mkdirSync(outDir, { recursive: true });
    const studioFile = path.join(outDir, "empty-studio.jpg");
    await engineCall("renderEmptyStudioFor", { originalPath: abs(p.original_path), maskPath: abs(m.path), params: bg.params, outFile: studioFile });
    let png: Buffer;
    try {
      png = await editWithAiShadow(f, fs.readFileSync(abs(p.original_path)), p.original_name, fs.readFileSync(studioFile));
      await recordUsage(db, { provider: "photoroom", operation: "edit.ai_shadow", ok: true, sandbox: true, jobId: job.id });
    } catch (e) {
      await recordUsage(db, { provider: "photoroom", operation: "edit.ai_shadow", ok: false, sandbox: true, units: 0, jobId: job.id,
        detail: e instanceof Error ? e.message : String(e) });
      wrapPhotoroom(e);
    }
    const resultFile = path.join(outDir, "photoroom.png");
    fs.writeFileSync(resultFile, png);
    const preservation = await engineCall<Record<string, unknown>>("measurePreservation", { originalPath: abs(p.original_path), maskPath: abs(m.path), resultPath: resultFile });
    const flags = [{ code: "sandbox_watermark", severity: "warning", label: "Photoroom sandbox output (watermarked): test only, never deliverable" }];
    if (!preservation.comparable) flags.push({ code: "geometry_changed", severity: "critical", label: `Photoroom changed the image size or position: ${preservation.reason}` });
    else if (Number(preservation.changedShare) > 0.001) flags.push({ code: "preservation_failed", severity: "critical",
      label: `${(Number(preservation.changedShare) * 100).toFixed(2)}% of vehicle pixels changed by more than 3/255 (mean ${Number(preservation.meanDiff).toFixed(2)}, max ${preservation.maxDiff})` });
    await db.query(
      `INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
       VALUES ($1, $2, 'composite', $3, 'photoroom-ai-shadow', true, $4, $5, 'flagged')`,
      [versionId, photoId, rel(resultFile), JSON.stringify({ background: bg.slug, shadow: "ai.soft", relight: false, beautify: false }),
        JSON.stringify({ preservation, flags, verdict: flags.some((x) => x.severity === "critical") ? "flagged_critical" : "flagged" })]);
    return { versionId, preservation };
  },
};

/** Exterior-only job kinds: they extract the vehicle from its surroundings. They never run on a photo whose type is
 *  not exterior (dashboard, seats, cargo, engine...): those go through the interior background-only process. A photo
 *  with an unsettled automatic type is refused too, so a guess can never send an interior through extraction. */
export const EXTERIOR_ONLY = new Set(["photo.live_trial", "photo.live_analysis", "photo.shadow_style", "photo.sandbox_full", "photo.style_test",
  "photo.environment", "photo.screen", "photo.composite", "photo.pr_edit", "photo.guided_bg_test", "photo.guided_bg_paid", "photo.collection_test", "photo.collection_test_paid", "photo.scene_render", "photo.scene_render_paid"]);
export async function assertExterior(db: Db, photoId: string | undefined): Promise<void> {
  if (!photoId) return;
  const p = (await db.query<{ shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null }>(
    "SELECT shot_type, shot_type_source, shot_type_confidence FROM photos WHERE id = $1", [photoId]))[0];
  if (!p) return;
  const { typeSettled } = await import("@/lib/photo/classify");
  // mixed views go through the exterior process only when YOU confirmed the type (never on an automatic suggestion);
  // the engine then keeps everything enclosed by the outline (interior seen through openings) as original pixels
  if (p.shot_type === "mixed") { if (p.shot_type_source !== "manual") throw new PermanentPhotoError("Mixed view (open door/tailgate/hood): confirm the type yourself first. Nothing was sent."); return; }
  if (p.shot_type && p.shot_type !== "exterior") throw new PermanentPhotoError(`This is a ${p.shot_type} photo: the exterior extraction is never applied to it (interior process only). Nothing was sent.`);
  if (!typeSettled(p)) throw new PermanentPhotoError("The photo type is not confirmed yet: confirm it is an exterior photo first. Nothing was sent.");
}

/** Gives back a paid-test claim whose call was never sent. */
async function refund(db: Db, testId: string, stage: string, key = "collection_paid_authorization") {
  await db.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(jsonb_set(value, '{used}', to_jsonb((value->>'used')::numeric - 1)), '{done}', (value->'done') - $1),
      '{stageUsed}', COALESCE(value->'stageUsed', '{}'::jsonb) || jsonb_build_object($2::text, GREATEST(COALESCE((value->'stageUsed'->>$2)::numeric, 0) - 1, 0))) WHERE key = $3`, [testId, stage, key]);
}

/** Suitability gate before a collection test render: an unsuitable or uncertain original is stopped before any call
 *  (free or paid) and the stop is recorded as a quality finding. Not repeated for a test that was already rendered. */
async function gateOrStop(db: Db, photoId: string, testId: string, stop: (m: string) => never | void) {
  const done = await db.query("SELECT 1 FROM photo_versions WHERE photo_id = $1 AND provider = 'collection-test' AND params->>'testId' = $2", [photoId, testId]);
  if (done.length) return;
  const { preRenderGate, recordFailure } = await import("@/lib/photo/qc");
  let g: { send: boolean; why?: string };
  try { g = await preRenderGate(db, photoId); }
  catch (e) { stop(`Not sent: the suitability check could not run (${e instanceof Error ? e.message : String(e)}). Nothing was sent.`); return; }
  if (g.send) return;
  await db.query("DELETE FROM quality_failures WHERE test_id = $1 AND code = 'unsuitable_original' AND source = 'auto'", [testId]);
  await recordFailure(db, { source: "auto", photoId, testId, code: "unsuitable_original", cause: g.why ?? "unsuitable original",
    correctiveAction: "Stopped before any call. Choose another photo of this vehicle, or check it yourself and allow it on the Collection tests page.", ruleId: "qc.suitability_gate" });
  stop(`Not sent: ${g.why}. Nothing was sent and no credit was used.`);
}

export const PHOTO_HANDLERS: Record<string, (ctx: Ctx) => Promise<unknown>> = Object.fromEntries(Object.entries(RAW_HANDLERS).map(([k, h]) =>
  [k, EXTERIOR_ONLY.has(k) ? async (ctx: Ctx) => { await assertExterior(ctx.db, (ctx.job.payload as { photoId?: string }).photoId); return h(ctx); } : h]));

/** Compose the photo once per active studio background (each combination only once). */
export async function queueComposites(db: Db, photoId: string, maskId: string) {
  const bgs = await db.query<{ id: string }>("SELECT id FROM backgrounds WHERE active AND kind = 'studio' ORDER BY name");
  for (const b of bgs) await enqueue(db, "photo.composite", { photoId, maskId, backgroundId: b.id }, { key: `composite:${maskId}:${b.id}`, maxAttempts: 2 });
}

/** SANDBOX shadow-style comparison: Photoroom's own AI shadow with one documented style preset (watermarked, free). */
async function runShadowStyle({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId, style } = job.payload as { batchId: string; photoId: string; style: string };
  if (!SHADOW_STYLES[style]) throw new PermanentPhotoError(`Unknown shadow style ${style}`);
  const p = await photo(db, photoId);
  await requireApproval(db, batchId, p, `shadow_style:${style}`);
  await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
  const t0 = Date.now();
  let png: Buffer;
  try {
    png = await editShadowStyle(f, fs.readFileSync(abs(p.original_path)), p.original_name, style, { width: Number(p.width), height: Number(p.height) });
    await recordUsage(db, { provider: "photoroom", operation: `shadow_style.${style}`, ok: true, sandbox: true, jobId: job.id });
  } catch (e) {
    await recordUsage(db, { provider: "photoroom", operation: `shadow_style.${style}`, ok: false, sandbox: true, units: 0, jobId: job.id,
      detail: e instanceof Error ? e.message : String(e) });
    wrapPhotoroom(e);
  }
  const versionId = crypto.randomUUID();
  const outDir = resultDir(photoId, versionId);
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `photoroom-shadow-${style}.png`);
  fs.writeFileSync(file, png);
  const flags = [{ code: "sandbox_watermark", severity: "warning", label: "Photoroom sandbox output (watermarked): shadow-style comparison only, never deliverable" }];
  await db.query(
    `INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
     VALUES ($1, $2, 'composite', $3, 'photoroom-shadow-style', true, $4, $5, 'flagged')`,
    [versionId, photoId, rel(file), JSON.stringify({ shadowStyle: style, backgroundName: SHADOW_STYLES[style].label, batchId }),
      JSON.stringify({ flags, verdict: "flagged", ms: Date.now() - t0 })]);
  return { versionId };
}

async function currentStyle(db: Ctx["db"]): Promise<string> {
  // sandbox tests test the newest draft, so its chosen shadow comes first; then your own setting; then automatic
  const d = await db.query<{ s: string | null }>("SELECT params->'shadow'->>'default' s FROM photo_profiles WHERE status = 'draft' ORDER BY version DESC LIMIT 1");
  if (d[0]?.s && SHADOW_STYLES[d[0].s]) return d[0].s;
  const r = await db.query<{ value: string }>("SELECT value FROM app_settings WHERE key = 'shadow_style'");
  return typeof r[0]?.value === "string" && SHADOW_STYLES[r[0].value] ? r[0].value : "auto";
}

/** Simple Production Mode batches carry "native:<background>" in their operations (Photoroom only, 1 call). */
async function nativeBackground(db: Db, batchId: string): Promise<string | null> {
  const b = (await db.query<{ operations: string[] }>("SELECT operations FROM photo_batches WHERE id = $1", [batchId]))[0];
  const op = b?.operations.find((o) => o.startsWith("native:")); return op ? op.slice(7) : null;
}

/** Simple Production Mode: Photoroom's result over the chosen background, nothing else ($0, local). */
export async function runNativeCompose(db: Db, photoId: string, padId: string, background: string) {
  const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
  const pad = (await db.query<{ path: string; sandbox: boolean; params: { fields?: { padding?: string } } }>("SELECT path, sandbox, params FROM photo_versions WHERE id = $1", [padId]))[0];
  if (!p || !pad) throw new Error("Photoroom result not found.");
  const bg = SIMPLE_BACKGROUNDS[background] ?? SIMPLE_BACKGROUNDS.light_gray;
  const versionId = crypto.randomUUID(), outDir = resultDir(photoId, versionId); fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "result.jpg"), t0 = Date.now();
  const r = await engineCall<{ frame: { ox: number; oy: number; W: number; H: number } }>("compositeNative",
    { paddedPath: abs(pad.path), originalPath: abs(p.original_path), padding: pad.params.fields?.padding ?? 0, outFile: file, color: bg.color });
  const flags = pad.sandbox ? [{ code: "sandbox_watermark", severity: "critical", label: "Photoroom sandbox output (watermarked): test only" }] : [];
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
    VALUES ($1, $2, 'composite', $3, 'photoroom-native', $4, $5, $6, 'flagged')`,
    [versionId, photoId, rel(file), pad.sandbox, JSON.stringify({ background, backgroundName: bg.name, padId, mode: "simple" }),
      JSON.stringify({ frame: r.frame, flags, verdict: pad.sandbox ? "flagged" : "unreviewed", ms: Date.now() - t0 })]);
  return { versionId };
}
export const SIMPLE_BACKGROUNDS: Record<string, { name: string; color: string }> = {
  light_gray: { name: "Light grey studio", color: "#ececec" }, white: { name: "White", color: "#ffffff" },
  mid_gray: { name: "Mid grey", color: "#c8c9cb" }, dark: { name: "Dark showroom", color: "#2b2d31" } };

/** SANDBOX full pipeline test: the same padded HD cutout + AI shadow request as live processing (watermarked, free),
 *  then the normal local analysis and studio results (marked sandbox: test only, never deliverable). */
async function runSandboxFull({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId } = job.payload as { batchId: string; photoId: string };
  const p = await photo(db, photoId);
  await requireApproval(db, batchId, p, "full_test");
  const style = await currentStyle(db);
  // never pay twice for the same thing: an HD result with the same shadow style already stored for this photo (from any
  // approved batch) is reused; only the local analysis runs again (found: 21 photos had been sent twice)
  const prev = (await db.query<{ id: string }>(
    `SELECT id FROM photo_versions WHERE photo_id = $1 AND provider = 'photoroom-sandbox-hd-shadow-padded' AND params->>'shadowStyle' = $2
     ORDER BY created_at DESC LIMIT 1`, [photoId, style]))[0];
  if (prev && fs.existsSync(abs((await db.query<{ path: string }>("SELECT path FROM photo_versions WHERE id = $1", [prev.id]))[0].path))) {
    const draft = (await db.query<{ v: number | null }>("SELECT max(version)::int v FROM photo_profiles WHERE status = 'draft'"))[0]?.v;
    if (await nativeBackground(db, batchId) !== null) await enqueue(db, "photo.native_compose", { batchId, photoId, padId: prev.id }, { key: `native_compose:${batchId}:${photoId}`, maxAttempts: 2 });
    else await enqueue(db, "photo.live_analysis", { batchId, photoId, padId: prev.id, ...(draft ? { profileVersion: draft } : {}) },
      { key: `live_analysis:${batchId}:${photoId}`, maxAttempts: 1 });
    return { versionId: prev.id, reused: true };
  }
  await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
  let r: { png: Buffer; padding: number; uncertainty?: number | null };
  try {
    r = await sandboxPadded(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) }, { shadowStyle: style });
    await recordUsage(db, { provider: "photoroom", operation: "sandbox.full_test", ok: true, sandbox: true, jobId: job.id });
  } catch (e) {
    await recordUsage(db, { provider: "photoroom", operation: "sandbox.full_test", ok: false, sandbox: true, units: 0, jobId: job.id, detail: e instanceof Error ? e.message : String(e) });
    wrapPhotoroom(e);
  }
  const versionId = crypto.randomUUID(), outDir = resultDir(photoId, versionId);
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "photoroom-sandbox-hd_shadow_padded.png");
  fs.writeFileSync(file, r!.png);
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
    VALUES ($1, $2, 'cutout', $3, 'photoroom-sandbox-hd-shadow-padded', true, $4, $5, 'flagged')`,
    [versionId, photoId, rel(file), JSON.stringify({ batchId, shadowStyle: style, fields: { padding: r!.padding.toFixed(3) }, uncertainty: r!.uncertainty ?? null }),
      JSON.stringify({ flags: [{ code: "sandbox_watermark", severity: "critical", label: "Photoroom sandbox output (watermarked): test only" }], verdict: "flagged" })]);
  if (await nativeBackground(db, batchId) !== null) { await enqueue(db, "photo.native_compose", { batchId, photoId, padId: versionId }, { key: `native_compose:${batchId}:${photoId}`, maxAttempts: 2 }); return { versionId }; }
  // the Photoroom-only result is also made from the same response ($0, local) so every test gives a direct
  // native-vs-AutoStudio pair on identical photos
  await enqueue(db, "photo.native_compose", { batchId, photoId, padId: versionId }, { key: `native_compose:${batchId}:${photoId}`, maxAttempts: 2, priority: 2 });
  // sandbox tests are rendered with the newest draft (what is being tested), not the version in use
  const draft = (await db.query<{ v: number | null }>("SELECT max(version)::int v FROM photo_profiles WHERE status = 'draft'"))[0]?.v;
  await enqueue(db, "photo.live_analysis", { batchId, photoId, padId: versionId, ...(draft ? { profileVersion: draft } : {}) },
    { key: `live_analysis:${batchId}:${photoId}`, maxAttempts: 1 });
  return { versionId };
}

/** SANDBOX AI environment: Photoroom generates the environment (and the shadow in it) around the vehicle; AutoStudio
 *  copies every vehicle pixel back from the original and frames it with the active profile. Watermarked, test only. */
async function runEnvironment({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId, environment } = job.payload as { batchId: string; photoId: string; environment: string };
  if (!ENVIRONMENTS[environment]) throw new PermanentPhotoError(`Unknown environment ${environment}`);
  const p = await photo(db, photoId);
  await requireApproval(db, batchId, p, `environment:${environment}`);
  await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
  const mask = (await db.query<{ path: string }>("SELECT path FROM masks WHERE photo_id = $1 ORDER BY (provider = 'photoroom') DESC, created_at DESC LIMIT 1", [photoId]))[0];
  if (!mask) throw new PermanentPhotoError("No outline for this photo yet.");
  const style = await currentStyle(db);
  const t0 = Date.now();
  let r: { png: Buffer; padding: number; uncertainty?: number | null };
  try {
    r = await sandboxPadded(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) }, { shadowStyle: style, environment });
    await recordUsage(db, { provider: "photoroom", operation: `sandbox.environment.${environment}`, ok: true, sandbox: true, jobId: job.id });
  } catch (e) {
    await recordUsage(db, { provider: "photoroom", operation: `sandbox.environment.${environment}`, ok: false, sandbox: true, units: 0, jobId: job.id, detail: e instanceof Error ? e.message : String(e) });
    wrapPhotoroom(e);
  }
  const callMs = Date.now() - t0;
  const rawId = crypto.randomUUID(), rawDir = resultDir(photoId, rawId);
  fs.mkdirSync(rawDir, { recursive: true });
  const rawFile = path.join(rawDir, `photoroom-environment-${environment}.png`);
  fs.writeFileSync(rawFile, r!.png);
  const flags = [{ code: "sandbox_watermark", severity: "critical", label: "Made from a Photoroom sandbox result: test only, never deliverable" }];
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
    VALUES ($1, $2, 'composite', $3, 'photoroom-environment-direct', true, $4, $5, 'flagged')`,
    [rawId, photoId, rel(rawFile), JSON.stringify({ batchId, environment, backgroundName: `${ENVIRONMENTS[environment].label} (Photoroom direct)`, shadowStyle: style }),
      JSON.stringify({ flags, verdict: "flagged", ms: callMs })]);
  const { activeProfile } = await import("@/lib/photo/profiles");
  const prof = await activeProfile(db);
  const { engineCall } = await import("@/lib/photo/pool");
  const id = crypto.randomUUID(), dir = resultDir(photoId, id);
  const c = await engineCall<{ file: string; flags: { code: string; severity: string; label: string }[]; frame: unknown; preservation: unknown; ms: number }>("composeOnProvided",
    { originalPath: abs(p.original_path), maskPath: abs(mask.path), providedPath: rawFile, padding: r!.padding, outDir: dir, frameOpts: prof.params.framing ?? {} });
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
    VALUES ($1, $2, 'composite', $3, 'hybrid-photoroom-environment', true, $4, $5, 'flagged')`,
    [id, photoId, rel(c.file), JSON.stringify({ batchId, environment, backgroundName: ENVIRONMENTS[environment].label, shadowStyle: style, profileVersion: prof.version }),
      JSON.stringify({ flags: [...flags, ...c.flags, { code: "generated_environment", severity: "warning",
        label: "Generated environment: check for extra vehicles, distracting objects, unrealistic architecture and floor perspective" }],
        verdict: "flagged", frame: c.frame, preservation: c.preservation, ms: callMs + c.ms })]);
  return { versionId: id };
}

/** SANDBOX shadow-style test that is reused for everything: one transparent padded HD cutout + Photoroom AI shadow in the
 *  given documented style, then AutoStudio's local analysis and ALL studio environments of the newest draft from it.
 *  So one free call per photo and style answers "which shadow, in which studio". Watermarked: test only. */
async function runStyleTest({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId, style } = job.payload as { batchId: string; photoId: string; style: string };
  if (!SHADOW_STYLES[style]) throw new PermanentPhotoError(`Unknown shadow style ${style}`);
  const p = await photo(db, photoId);
  await requireApproval(db, batchId, p, `style_test:${style}`);
  await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
  let r: { png: Buffer; padding: number; uncertainty?: number | null };
  try {
    r = await sandboxPadded(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) }, { shadowStyle: style });
    await recordUsage(db, { provider: "photoroom", operation: `sandbox.style_test.${style}`, ok: true, sandbox: true, jobId: job.id });
  } catch (e) {
    await recordUsage(db, { provider: "photoroom", operation: `sandbox.style_test.${style}`, ok: false, sandbox: true, units: 0, jobId: job.id, detail: e instanceof Error ? e.message : String(e) });
    wrapPhotoroom(e);
  }
  const versionId = crypto.randomUUID(), outDir = resultDir(photoId, versionId);
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `photoroom-sandbox-${style}.png`);
  fs.writeFileSync(file, r!.png);
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
    VALUES ($1, $2, 'cutout', $3, 'photoroom-sandbox-hd-shadow-padded', true, $4, $5, 'flagged')`,
    [versionId, photoId, rel(file), JSON.stringify({ batchId, shadowStyle: style, fields: { padding: r!.padding.toFixed(3) }, uncertainty: r!.uncertainty ?? null }),
      JSON.stringify({ flags: [{ code: "sandbox_watermark", severity: "critical", label: "Photoroom sandbox output (watermarked): test only" }], verdict: "flagged" })]);
  const draft = (await db.query<{ version: number }>("SELECT max(version)::int version FROM photo_profiles WHERE status = 'draft'"))[0]?.version;
  const run = Object.keys(SHADOW_STYLES).indexOf(style) + 1;
  await enqueue(db, "photo.live_analysis", { batchId, photoId, padId: versionId, run, ...(draft ? { profileVersion: draft } : {}) },
    { key: `live_analysis:${batchId}:${photoId}:${style}`, maxAttempts: 1 });
  return { versionId };
}


// ------------------------------------------------------------------------------------------- interiors
/** Second outline for an interior photo (Photoroom text-guided segmentation, sandbox). Approved batches only. */
async function runInteriorOutline({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId } = job.payload as { batchId: string; photoId: string };
  const p = await photo(db, photoId) as PhotoRow & { shot_type: string | null };
  if (!p.shot_type || p.shot_type === "exterior") throw new PermanentPhotoError("Not an interior photo: nothing was sent.");
  const existing = await db.query<{ id: string }>("SELECT id FROM masks WHERE photo_id = $1 AND provider = 'photoroom-interior'", [photoId]);
  if (!existing.length) {
    await requireApproval(db, batchId, p, "interior_outline");
    await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
    const { interiorOutline } = await import("@/lib/providers/photoroom");
    let png: Buffer;
    try {
      png = await interiorOutline(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) });
      await recordUsage(db, { provider: "photoroom", operation: "interior_outline", ok: true, sandbox: true, jobId: job.id });
    } catch (e) {
      await recordUsage(db, { provider: "photoroom", operation: "interior_outline", ok: false, sandbox: true, units: 0, jobId: job.id, detail: e instanceof Error ? e.message : String(e) });
      wrapPhotoroom(e);
    }
    const file = path.join(DIRS.masks(), photoId, "photoroom-interior.png");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, png);
    await db.query("INSERT INTO masks (photo_id, provider, path, sandbox) VALUES ($1, 'photoroom-interior', $2, true)", [photoId, rel(file)]);
  }
  await queueInteriorRenders(db, photoId);
  return { reused: existing.length > 0 };
}

/** Research: outline of the main vehicle only (crowded lots). Approved sandbox batch only; stored as its own mask. */
async function runPrimaryOutline({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId } = job.payload as { batchId: string; photoId: string };
  const p = await photo(db, photoId) as PhotoRow & { shot_type: string | null };
  if (p.shot_type !== "exterior") throw new PermanentPhotoError("Not an exterior photo: nothing was sent.");
  const existing = await db.query<{ id: string }>("SELECT id FROM masks WHERE photo_id = $1 AND provider = 'photoroom-primary'", [photoId]);
  if (existing.length) return { reused: true };
  await requireApproval(db, batchId, p, "primary_outline");
  await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
  const { primaryVehicleOutline } = await import("@/lib/providers/photoroom");
  const { vehicleDescription } = await import("@/lib/photo/describe");
  let png: Buffer;
  try {
    png = await primaryVehicleOutline(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) }, vehicleDescription(p.tags, p.original_name));
    await recordUsage(db, { provider: "photoroom", operation: "primary_outline", ok: true, sandbox: true, jobId: job.id });
  } catch (e) {
    await recordUsage(db, { provider: "photoroom", operation: "primary_outline", ok: false, sandbox: true, units: 0, jobId: job.id, detail: e instanceof Error ? e.message : String(e) });
    wrapPhotoroom(e);
  }
  const file = path.join(DIRS.masks(), photoId, "photoroom-primary.png");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);
  await db.query("INSERT INTO masks (photo_id, provider, path, sandbox) VALUES ($1, 'photoroom-primary', $2, true)", [photoId, rel(file)]);
  return { reused: false };
}

/** $0 inventory triage of one photo (see lib/photo/triage.ts). */
async function runTriage({ db, job }: Ctx) {
  const { photoId } = job.payload as { photoId: string };
  const p = (await db.query<{ original_path: string; shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null;
    screening: { verdict: "suitable" | "review" | "retake" } | null; category: string | null }>(
    "SELECT original_path, shot_type, shot_type_source, shot_type_confidence, screening, category FROM photos WHERE id = $1", [photoId]))[0];
  if (!p) throw new PermanentPhotoError("Photo not found");
  const { typeSettled, CLOSE_UPS } = await import("@/lib/photo/classify");
  const { triage } = await import("@/lib/photo/triage");
  const settled = typeSettled({ shot_type: p.shot_type, shot_type_source: p.shot_type_source, shot_type_confidence: p.shot_type_confidence });
  const iv = (await db.query<{ checks: { verdict?: string; outsideShare?: number } }>(
    "SELECT checks FROM photo_versions WHERE photo_id = $1 AND provider = 'interior-background' ORDER BY created_at DESC LIMIT 1", [photoId]))[0];
  const border = p.shot_type === "exterior" ? await engineCall<{ sd: number; sat: number; edges: number; mean: number }>("borderStats", { path: abs(p.original_path) }) : null;
  const cfg = (await db.query<{ value: { consistent_environment?: boolean } }>("SELECT value FROM app_settings WHERE key = 'triage'"))[0]?.value ?? {};
  const integ = await engineCall<{ ok: boolean; detail?: string }>("integrity", { path: abs(p.original_path) }).catch((e) => ({ ok: false, detail: String(e) }));
  const r = triage({ damaged: integ.ok ? null : integ.detail ?? "unreadable", consistentEnvironment: cfg.consistent_environment !== false, shotType: p.shot_type, typeSettled: settled, closeUp: !!p.shot_type && (CLOSE_UPS as readonly string[]).includes(p.shot_type),
    screening: p.screening, category: p.category, border,
    interior: iv ? { verdict: iv.checks.verdict ?? "needs_review", outsideShare: iv.checks.outsideShare ?? 0 } : null });
  await db.query("UPDATE photos SET triage = $2 WHERE id = $1", [photoId, JSON.stringify({ ...r, border, damaged: integ.ok ? null : integ.detail, at: new Date().toISOString() })]);
  return r;
}

/** Research: Photoroom's idea of where the reflections on the glass are (approved sandbox batch only). Stored as a
 *  separate mask; nothing is rendered from it until the local reflection test has shown it can be used safely. */
async function runReflectionOutline({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId } = job.payload as { batchId: string; photoId: string };
  const p = await photo(db, photoId) as PhotoRow & { shot_type: string | null };
  if (!p.shot_type || p.shot_type === "exterior") throw new PermanentPhotoError("Not an interior photo: nothing was sent.");
  const existing = await db.query<{ id: string }>("SELECT id FROM masks WHERE photo_id = $1 AND provider = 'photoroom-reflection'", [photoId]);
  if (existing.length) return { reused: true };
  await requireApproval(db, batchId, p, "interior_reflection");
  await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
  const { reflectionOutline } = await import("@/lib/providers/photoroom");
  let png: Buffer;
  try {
    png = await reflectionOutline(f, fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) });
    await recordUsage(db, { provider: "photoroom", operation: "interior_reflection", ok: true, sandbox: true, jobId: job.id });
  } catch (e) {
    await recordUsage(db, { provider: "photoroom", operation: "interior_reflection", ok: false, sandbox: true, units: 0, jobId: job.id, detail: e instanceof Error ? e.message : String(e) });
    wrapPhotoroom(e);
  }
  const file = path.join(DIRS.masks(), photoId, "photoroom-reflection.png");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);
  await db.query("INSERT INTO masks (photo_id, provider, path, sandbox) VALUES ($1, 'photoroom-reflection', $2, true)", [photoId, rel(file)]);
  return { reused: false };
}

/** $0 local renders of an interior photo in the studios of the newest photography draft (the same studios as the
 *  vehicle's exterior photos), with the exterior set's horizon where the view needs it. */
export async function queueInteriorRenders(db: Db, photoId: string, studios?: string[]) {
  const prof = (await db.query<{ version: number; params: { backgrounds?: string[] } }>(
    "SELECT version, params FROM photo_profiles WHERE status IN ('draft', 'active') ORDER BY (status = 'draft') DESC, version DESC LIMIT 1"))[0];
  const list = studios?.length ? studios : prof?.params.backgrounds?.length ? prof.params.backgrounds : ["soft-gray-booth"];
  const run = Date.now();
  for (const bg of list) await enqueue(db, "photo.interior_render", { photoId, background: bg, profileVersion: prof?.version ?? null },
    { key: `interior_render:${photoId}:${bg}:${run}`, maxAttempts: 1 });
}

async function runInteriorRender({ db, job }: Ctx) {
  const { photoId, background, profileVersion, production, batchId, env } = job.payload as { photoId: string; background: string; profileVersion: number | null; production?: boolean; batchId?: string; env?: string };
  const p = await photo(db, photoId) as PhotoRow & { shot_type: string | null; tags: string[] };
  if (!p.shot_type || p.shot_type === "exterior") throw new PermanentPhotoError("Not an interior photo.");
  // paid production uses only the paid (unwatermarked) outlines; sandbox tests only the sandbox ones
  const [keep, other] = production ? ["photoroom-interior-live", "photoroom-live"] : ["photoroom-interior", "photoroom"];
  const masks = await db.query<{ provider: string; path: string }>("SELECT provider, path FROM masks WHERE photo_id = $1 AND provider IN ($2, $3) AND sandbox = $4 ORDER BY created_at DESC", [photoId, keep, other, !production]);
  const primary = masks.find((m) => m.provider === keep), secondary = masks.find((m) => m.provider === other);
  if (production && (!primary || !secondary)) throw new PermanentPhotoError("Both paid interior outlines are needed for safe separation; the original is kept.");
  const { CLOSE_UPS } = await import("@/lib/photo/classify");
  if (!primary && !secondary && !CLOSE_UPS.includes(p.shot_type)) throw new PermanentPhotoError("No outline for this photo yet.");
  const bg = (await db.query<{ slug: string; params: Record<string, unknown> }>("SELECT slug, params FROM backgrounds WHERE slug = $1", [background]))[0];
  if (!bg) throw new PermanentPhotoError(`Unknown studio ${background}`);
  // the vehicle's exterior horizon in this studio (median of its exterior renders), used for views into the vehicle
  let galleryHorizon: number | null = null;
  const tag = (p.tags ?? []).find((t) => t.startsWith("gallery:"));
  if (tag) {
    const { galleryItems } = await import("@/lib/photo/gallery");
    const hs = (await galleryItems(db, tag, background, profileVersion)).filter((i) => i.m && !i.m.critical).map((i) => i.m!.horizon).sort((a, b) => a - b);
    if (hs.length) galleryHorizon = hs[Math.floor(hs.length / 2)];
  }
  const versionId = crypto.randomUUID(), outDir = resultDir(photoId, versionId);
  // the customer's environment through the windows (its own scene), when one is chosen
  let scene: { path: string; horizon: number } | null = null;
  if (env) {
    const { sceneForInteriors } = await import("@/lib/photo/env-compose");
    const { envState } = await import("@/lib/photo/environments");
    scene = await sceneForInteriors(env, path.join(DIRS.work(), "scenes"), (await envState(db)).plateHorizon[env]);
  }
  const report = await engineCall<{ verdict: string; flags: string[]; files: { result: string; unchanged?: boolean } }>("runInterior", {
    originalPath: abs(p.original_path), primaryPath: primary ?? secondary ? abs((primary ?? secondary)!.path) : null, secondaryPath: primary && secondary ? abs(secondary.path) : null,
    shotType: p.shot_type, studio: bg.params, outDir, galleryHorizon, ruleOpts: await (await import("@/lib/photo/rules")).interiorRuleOptions(db),
    scenePath: scene?.path ?? null, sceneHorizon: scene?.horizon ?? 0.5 });
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
    VALUES ($1, $2, 'composite', $3, 'interior-background', $6, $4, $5, 'flagged')`,
    [versionId, photoId, rel(path.join(outDir, report.files.result)), JSON.stringify({ background: env ?? background, studio: background, shotType: p.shot_type, profileVersion, galleryHorizon, engine: (report as { engine?: string }).engine ?? "interior-background", production: !!production, batchId: batchId ?? null }), JSON.stringify(report), !production]);
  return { verdict: report.verdict, flags: report.flags };
}


/** $0: rebuilds a generated-environment result from Photoroom's stored environment image with the current engine and
 *  the newest photography draft's framing (no call). The original vehicle pixels are restored as always. */
async function runEnvironmentRecompose({ db, job }: Ctx) {
  const { rawVersionId } = job.payload as { rawVersionId: string };
  const raw = (await db.query<{ photo_id: string; path: string; params: { batchId?: string; environment: string; shadowStyle?: string } }>(
    "SELECT photo_id, path, params FROM photo_versions WHERE id = $1 AND provider = 'photoroom-environment-direct'", [rawVersionId]))[0];
  if (!raw || !ENVIRONMENTS[raw.params.environment]) throw new PermanentPhotoError("Environment image not found.");
  const p = await photo(db, raw.photo_id);
  const mask = (await db.query<{ path: string }>("SELECT path FROM masks WHERE photo_id = $1 AND provider = 'photoroom' ORDER BY created_at DESC LIMIT 1", [raw.photo_id]))[0];
  if (!mask) throw new PermanentPhotoError("No outline for this photo.");
  const prof = (await db.query<{ version: number; params: { framing?: Record<string, unknown> } }>(
    "SELECT version, params FROM photo_profiles WHERE status IN ('draft', 'active') ORDER BY (status = 'draft') DESC, version DESC LIMIT 1"))[0];
  const { paddedGeometry } = await import("@/lib/providers/photoroom");
  const id = crypto.randomUUID(), dir = resultDir(raw.photo_id, id);
  const c = await engineCall<{ file: string; flags: { code: string; severity: string; label: string }[]; frame: unknown; preservation: unknown; ms: number }>("composeOnProvided",
    { originalPath: abs(p.original_path), maskPath: abs(mask.path), providedPath: abs(raw.path), padding: paddedGeometry(Number(p.width), Number(p.height)).padding, outDir: dir, frameOpts: prof?.params.framing ?? {} });
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
    VALUES ($1, $2, 'composite', $3, 'hybrid-photoroom-environment', true, $4, $5, 'flagged')`,
    [id, raw.photo_id, rel(c.file), JSON.stringify({ ...raw.params, backgroundName: ENVIRONMENTS[raw.params.environment].label, profileVersion: prof?.version ?? null, rebuiltFrom: rawVersionId, engine: "v5.2" }),
      JSON.stringify({ flags: [{ code: "sandbox_watermark", severity: "critical", label: "Made from a Photoroom sandbox result: test only, never deliverable" }, ...c.flags,
        { code: "generated_environment", severity: "warning", label: "Generated environment: check for extra vehicles, distracting objects, unrealistic architecture and floor perspective" }],
        verdict: "flagged", frame: c.frame, preservation: c.preservation, ms: c.ms })]);
  return { versionId: id };
}
