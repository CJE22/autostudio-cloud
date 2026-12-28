// SigLIP background jobs: embedding (cached per photo) and the benchmark against the photo types you confirmed.
import fs from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Db } from "@/lib/db";
import type { Job } from "@/lib/jobs/queue";
import { PermanentError } from "@/lib/jobs/errors";
import { engineCall } from "@/lib/photo/pool";
import { abs } from "@/lib/photo/storage";
import { CONFIDENT, suggest, fromFeatures, type Features } from "@/lib/photo/classify";
import { modelDir, siglipCall, siglipThreads } from "@/lib/photo/siglip-pool";
// @ts-expect-error plain JS module
import { PROMPTS, SCENE_PROMPTS, SIGLIP, combine, nearest, zeroShot } from "@/photo-engine/siglip.mjs";

type Ctx = { db: Db; job: Job; fetch: typeof fetch };
type Setting = { download_approved?: boolean; enabled?: boolean };
type Pred = { type: string; confidence: number };

export async function siglipSetting(db: Db): Promise<Setting> {
  const r = await db.query<{ value: Setting }>("SELECT value FROM app_settings WHERE key = 'siglip'");
  return r[0]?.value ?? {};
}

function dirSize(p: string): number {
  if (!fs.existsSync(p)) return 0;
  let s = 0;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) s += e.isDirectory() ? dirSize(path.join(p, e.name)) : fs.statSync(path.join(p, e.name)).size;
  return s;
}

async function ensureLoaded(db: Db) {
  const st = await siglipSetting(db);
  if (!st.download_approved) throw new PermanentError("SigLIP download not approved: nothing was downloaded.");
  return siglipCall<{ cached: boolean; ms?: number }>("load", { cacheDir: modelDir(), allowDownload: true, threads: siglipThreads() });
}

async function prompts(set: "types" | "scene" = "types"): Promise<Record<string, number[]>> {
  const { createHash } = await import("node:crypto");
  const f = path.join(modelDir(), `${SIGLIP.name}-prompts-${set === "scene" ? "scene-" : ""}${createHash("sha1").update(JSON.stringify(set === "scene" ? SCENE_PROMPTS : PROMPTS)).digest("hex").slice(0, 8)}.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  const r = await siglipCall<Record<string, number[]>>("prompts", { set });
  fs.writeFileSync(f, JSON.stringify(r.result));
  return r.result;
}

/** Embeds one photo (cached). Measures time, CPU and main-thread delay (how much the website is held up). */
async function embedPhoto(db: Db, photoId: string, originalPath: string) {
  const hit = await db.query<{ embedding: number[] }>("SELECT embedding FROM photo_embeddings WHERE photo_id = $1 AND model = $2", [photoId, SIGLIP.name]);
  if (hit.length) return { emb: hit[0].embedding, cached: true, ms: 0, cpuMs: 0, rss: 0, loop: 0 };
  const h = monitorEventLoopDelay({ resolution: 10 }); h.enable();
  const r = await siglipCall<number[]>("embed", { path: abs(originalPath) });
  h.disable();
  const loop = h.max / 1e6;
  await db.query("INSERT INTO photo_embeddings (photo_id, model, embedding, ms, cpu_ms, loop_delay_ms) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
    [photoId, SIGLIP.name, r.result, r.ms, r.cpuMs, loop]);
  return { emb: r.result, cached: false, ms: r.ms, cpuMs: r.cpuMs, rss: r.rss, loop };
}

const pct = (a: number[], q: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const INTERIOR = (t: string) => t !== "exterior";

function score(rows: { truth: string; pred: Pred }[]) {
  const n = rows.length, correct = rows.filter((r) => r.pred.type === r.truth).length;
  const confident = rows.filter((r) => r.pred.confidence >= CONFIDENT);
  const confidentWrong = confident.filter((r) => r.pred.type !== r.truth);
  // the dangerous mistake: an interior photo named exterior with confidence (would enter the exterior process)
  const interiorAsExterior = rows.filter((r) => INTERIOR(r.truth) && r.pred.type === "exterior");
  const exteriorSplit = rows.filter((r) => INTERIOR(r.truth) === INTERIOR(r.pred.type)).length;
  const byType: Record<string, { n: number; correct: number }> = {};
  for (const r of rows) { const b = (byType[r.truth] ??= { n: 0, correct: 0 }); b.n++; if (r.pred.type === r.truth) b.correct++; }
  return {
    n, accuracy: n ? correct / n : 0, exteriorInteriorSplit: n ? exteriorSplit / n : 0,
    confidentShare: n ? confident.length / n : 0, confidentAccuracy: confident.length ? 1 - confidentWrong.length / confident.length : null,
    confidentWrong: confidentWrong.length, interiorAsExterior: interiorAsExterior.length,
    interiorAsExteriorConfident: interiorAsExterior.filter((r) => r.pred.confidence >= CONFIDENT).length, byType,
  };
}

/** Decision rule for a SigLIP suggestion (pure, tested). A suggestion is only "confident" (used without your
 *  confirmation) when zero-shot and your confirmed examples agree. Exterior needs more: confidence >= 0.9 and no
 *  sign of an interior type in the file name, because an interior photo must never enter the exterior process. */
export function siglipDecision(c: { type: string; confidence: number; source: string }, nameType: string | null): { type: string; confidence: number; reason: string } {
  const agree = c.source === "both agree";
  let conf = agree ? c.confidence : Math.min(c.confidence, 0.6);
  let reason = `SigLIP (local): ${c.source}, ${Math.round(c.confidence * 100)}%`;
  // mixed views (open doors, tailgate, hood) are never routed automatically: a person confirms them
  if (c.type === "mixed") { conf = Math.min(conf, 0.6); reason += "; mixed view (opening visible): please confirm"; }
  if (c.type === "exterior") {
    if (nameType && nameType !== "exterior") { conf = Math.min(conf, 0.5); reason += `; file name suggests ${nameType}: please confirm`; }
    else if (conf < 0.9) conf = Math.min(conf, 0.79);
  }
  return { type: c.type, confidence: +conf.toFixed(3), reason };
}

export const SIGLIP_HANDLERS: Record<string, (ctx: Ctx) => Promise<unknown>> = {
  /** Suggests a photo type with SigLIP (optional engine; runs only when enabled). Never overrides a type you set. */
  async "siglip.classify"({ db, job }) {
    const { photoId } = job.payload as { photoId: string };
    const st = await siglipSetting(db);
    if (!st.enabled) return { skipped: "SigLIP not enabled" };
    const p = (await db.query<{ original_name: string; original_path: string; shot_type_source: string | null }>(
      "SELECT original_name, original_path, shot_type_source FROM photos WHERE id = $1", [photoId]))[0];
    if (!p || p.shot_type_source === "manual") return { skipped: "type set by you" };
    await ensureLoaded(db);
    const pr = await prompts();
    const e = await embedPhoto(db, photoId, p.original_path);
    const ex = await db.query<{ id: string; type: string; emb: number[] }>(
      `SELECT p.id, p.shot_type type, e.embedding emb FROM photos p JOIN photo_embeddings e ON e.photo_id = p.id AND e.model = $1
       WHERE p.shot_type_source = 'manual' AND p.id <> $2 AND NOT ('holdout' = ANY(p.tags))`, [SIGLIP.name, photoId]);
    const c = combine(zeroShot(e.emb, pr), nearest(e.emb, ex.map((x) => ({ ...x, group: x.id })))) as { type: string; confidence: number; source: string };
    const { fromName } = await import("@/lib/photo/classify");
    const d = siglipDecision(c, fromName(p.original_name)?.type ?? null);
    // re-check: you may have set the type while this job ran
    await db.query("UPDATE photos SET shot_type = $2, shot_type_source = 'auto', shot_type_confidence = $3, shot_type_reason = $4 WHERE id = $1 AND shot_type_source IS DISTINCT FROM 'manual'",
      [photoId, d.type, d.confidence, d.reason]);
    const { enqueue } = await import("@/lib/jobs/queue");
    await enqueue(db, "photo.triage", { photoId }, { key: `triage:${photoId}:${Date.now()}`, maxAttempts: 2, priority: 7 });
    return d;
  },

  /** Photography conditions of one original (local only, free): indoor or outdoor with SigLIP, and for outdoor photos
   *  a cautious sun / overcast / uncertain estimate from the scene. Stored for the Collection tests page and for
   *  choosing environments; never decides anything about a photo on its own. */
  async "siglip.scene"({ db, job }) {
    const { photoId } = job.payload as { photoId: string };
    const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
    if (!p) throw new PermanentError("Photo not found");
    await ensureLoaded(db);
    const pr = await prompts("scene");
    const e = await embedPhoto(db, photoId, p.original_path);
    const z = zeroShot(e.emb, pr) as { type: "indoor" | "outdoor"; confidence: number };
    const { DIRS } = await import("@/lib/photo/storage");
    const mask = ["rfdetr-seg-medium", "birefnet", "isnet"].map((m) => path.join(DIRS.masks(), photoId, `${m}.png`)).find((f) => fs.existsSync(f)) ?? null;
    const { measureOutdoorLight } = await import("@/lib/photo/conditions");
    const light = z.type === "outdoor" ? await measureOutdoorLight(abs(p.original_path), mask) : null;
    await db.query(
      `INSERT INTO photo_conditions (photo_id, place, place_confidence, light, details) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (photo_id) DO UPDATE SET place = EXCLUDED.place, place_confidence = EXCLUDED.place_confidence, light = EXCLUDED.light, details = EXCLUDED.details, measured_at = now()`,
      [photoId, z.type, z.confidence, light?.light ?? null, JSON.stringify({ light, outline: mask ? path.basename(mask, ".png") : null })]);
    return { place: z.type, confidence: z.confidence, light: light?.light ?? null };
  },

  async "siglip.embed"({ db, job }) {
    const { photoId } = job.payload as { photoId: string };
    const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
    if (!p) throw new PermanentError("Photo not found");
    await ensureLoaded(db);
    const r = await embedPhoto(db, photoId, p.original_path);
    return { cached: r.cached, ms: r.ms };
  },

  /** Full benchmark on every photo whose type you confirmed. Embeds missing photos one after another (large-batch
   *  test), pings the website meanwhile, then scores SigLIP and the existing classifier on the same photos. */
  async "siglip.benchmark"({ db }) {
    const t0 = Date.now();
    const rssBefore = process.memoryUsage().rss;
    const load = await ensureLoaded(db);
    const rssLoaded = process.memoryUsage().rss;
    const pr = await prompts();
    const photos = await db.query<{ id: string; original_name: string; original_path: string; shot_type: string; tags: string[] }>(
      "SELECT id, original_name, original_path, shot_type, tags FROM photos WHERE shot_type_source = 'manual' AND shot_type IS NOT NULL AND NOT ('holdout' = ANY(tags)) ORDER BY created_at");
    // website responsiveness: ping the health page every 2 s while photos are analysed
    const pings: number[] = []; let pinging = true;
    const port = process.env.PORT ?? "3000";
    const pinger = (async () => {
      while (pinging) {
        const s = Date.now();
        try { await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(15000) }); pings.push(Date.now() - s); } catch { pings.push(15000); }
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
    const examples: { id: string; type: string; group: string; emb: number[]; name: string; path: string }[] = [];
    const times: number[] = [], cpu: number[] = [], loops: number[] = [], rss: number[] = [];
    const skipped: string[] = [];
    for (const p of photos) {
      let e;
      try { e = await embedPhoto(db, p.id, p.original_path); } catch (err) { skipped.push(`${p.original_name}: ${err instanceof Error ? err.message.split("\n")[0] : err}`); continue; }
      if (!e.cached) { times.push(e.ms); cpu.push(e.cpuMs); loops.push(e.loop); rss.push(e.rss); }
      const group = p.tags.find((t) => t.startsWith("gallery:")) ?? p.id;
      examples.push({ id: p.id, type: p.shot_type, group, emb: e.emb, name: p.original_name, path: p.original_path });
    }
    pinging = false; await pinger;
    const batchMs = Date.now() - t0;
    // predictions
    const zs: { truth: string; pred: Pred }[] = [], nn: typeof zs = [], comb: typeof zs = [], oldAll: typeof zs = [], oldImg: typeof zs = [];
    const mistakes: { name: string; truth: string; siglip: Pred; source: string }[] = [];
    for (const [i, ex] of examples.entries()) {
      const p = { original_name: ex.name, original_path: ex.path };
      const z = zeroShot(ex.emb, pr) as Pred;
      // leave-one-vehicle-out: the examples never include this vehicle (as with a new car on your lot)
      const k = nearest(ex.emb, examples, { exclude: ex.id, excludeGroup: ex.group.startsWith("gallery:") ? ex.group : null }) as Pred | null;
      const c = combine(z, k) as Pred & { source: string };
      zs.push({ truth: ex.type, pred: z }); if (k) nn.push({ truth: ex.type, pred: k }); comb.push({ truth: ex.type, pred: c });
      if (c.type !== ex.type) mistakes.push({ name: p.original_name, truth: ex.type, siglip: { type: c.type, confidence: +c.confidence.toFixed(3) }, source: c.source });
      const f = await engineCall<Features>("shotFeatures", { path: abs(p.original_path) }).catch(() => null);
      oldAll.push({ truth: ex.type, pred: suggest(p.original_name, f) });
      oldImg.push({ truth: ex.type, pred: f ? fromFeatures(f) : { type: "exterior", confidence: 0 } });
    }
    // hold-out: vehicles never used for tuning, types not set by you; labels reviewed separately (fixture truth map)
    const truthFile = path.join(/*turbopackIgnore: true*/ process.cwd(), "fixtures", "holdout-sets.json");
    const truth: Record<string, string> = fs.existsSync(truthFile) ? (JSON.parse(fs.readFileSync(truthFile, "utf8")).truth ?? {}) : {};
    const hold = await db.query<{ id: string; original_name: string; original_path: string }>(
      "SELECT id, original_name, original_path FROM photos WHERE 'holdout' = ANY(tags) ORDER BY original_name");
    const ho: { truth: string; pred: Pred }[] = [], hoMist: typeof mistakes = [];
    const { fromName } = await import("@/lib/photo/classify");
    for (const p of hold) {
      const t = truth[p.original_name]; if (!t) continue;
      let e;
      try { e = await embedPhoto(db, p.id, p.original_path); } catch (err) { skipped.push(`${p.original_name}: ${err instanceof Error ? err.message.split("\n")[0] : err}`); continue; }
      const c = combine(zeroShot(e.emb, pr), nearest(e.emb, examples)) as Pred & { source: string };
      const dcs = siglipDecision(c, fromName(p.original_name)?.type ?? null);
      ho.push({ truth: t, pred: dcs });
      if (dcs.type !== t) hoMist.push({ name: p.original_name, truth: t, siglip: { type: dcs.type, confidence: dcs.confidence }, source: c.source });
    }
    const report = {
      model: SIGLIP, threads: siglipThreads(), photos: photos.length, newlyEmbedded: times.length,
      types: Object.fromEntries(Object.entries(examples.reduce((a, e) => { a[e.type] = (a[e.type] ?? 0) + 1; return a; }, {} as Record<string, number>))),
      storage: { modelBytes: dirSize(modelDir()), embeddingBytesPerPhoto: 768 * 4 },
      timing: { loadMs: load.ms, firstLoad: !load.result.cached, perPhotoMs: { median: pct(times, 0.5), p95: pct(times, 0.95), max: pct(times, 1) },
        cpuMsPerPhoto: pct(cpu, 0.5), batchMs, photosPerMinute: times.length ? +(times.length / (batchMs / 60000)).toFixed(1) : null },
      memory: { rssBeforeMB: Math.round(rssBefore / 2 ** 20), rssLoadedMB: Math.round(rssLoaded / 2 ** 20), rssPeakMB: Math.round(Math.max(rssLoaded, ...rss) / 2 ** 20),
        rssEndMB: Math.round(process.memoryUsage().rss / 2 ** 20) },
      responsiveness: { mainThreadDelayMs: { p95: pct(loops, 0.95), max: pct(loops, 1) }, healthPingMs: { median: pct(pings, 0.5), p95: pct(pings, 0.95), max: pct(pings, 1), n: pings.length } },
      holdout: { photos: hold.length, labelled: ho.length, mistakes: hoMist }, skipped,
      accuracy: { ...(ho.length ? { holdoutNewVehicles: score(ho) } : {}), siglipZeroShot: score(zs), siglipExamplesNewVehicle: score(nn), siglipCombined: score(comb), existingNameAndImage: score(oldAll), existingImageOnly: score(oldImg) },
      mistakes: mistakes.slice(0, 60),
    };
    await db.query("INSERT INTO classifier_benchmarks (model, report) VALUES ($1, $2)", [SIGLIP.name, report]);
    return { photos: photos.length, accuracy: report.accuracy.siglipCombined.accuracy };
  },
};
