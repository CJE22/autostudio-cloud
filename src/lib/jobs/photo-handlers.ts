// Photo jobs: Photoroom mask (approved batches only), deterministic studio compositing, Photoroom comparison.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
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

export const PHOTO_HANDLERS: Record<string, (ctx: Ctx) => Promise<unknown>> = {
  "photo.live_trial": (ctx) => runLiveTrial(ctx),
  "photo.live_analysis": (ctx) => runLiveAnalysis(ctx),
  "photo.shadow_style": (ctx) => runShadowStyle(ctx),
  "photo.sandbox_full": (ctx) => runSandboxFull(ctx),
  "photo.style_test": (ctx) => runStyleTest(ctx),
  "photo.environment": (ctx) => runEnvironment(ctx),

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
    await enqueue(db, "photo.screen", { photoId }, { key: `screen:${maskId}`, maxAttempts: 2 });
    await queueComposites(db, photoId, maskId);
    const b = await db.query<{ operations: string[] }>("SELECT operations FROM photo_batches WHERE id = $1", [batchId]);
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
  const r = await db.query<{ value: string }>("SELECT value FROM app_settings WHERE key = 'shadow_style'");
  if (typeof r[0]?.value === "string" && SHADOW_STYLES[r[0].value]) return r[0].value; // your own choice wins
  // otherwise the style chosen in the newest draft profile (sandbox tests only use this function)
  const d = await db.query<{ s: string | null }>("SELECT params->'shadow'->>'default' s FROM photo_profiles WHERE status = 'draft' ORDER BY version DESC LIMIT 1");
  return d[0]?.s && SHADOW_STYLES[d[0].s] ? d[0].s : "auto";
}

/** SANDBOX full pipeline test: the same padded HD cutout + AI shadow request as live processing (watermarked, free),
 *  then the normal local analysis and studio results (marked sandbox: test only, never deliverable). */
async function runSandboxFull({ db, job, fetch: f }: Ctx) {
  const { batchId, photoId } = job.payload as { batchId: string; photoId: string };
  const p = await photo(db, photoId);
  await requireApproval(db, batchId, p, "full_test");
  await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
  const style = await currentStyle(db);
  let r: { png: Buffer; padding: number };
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
    [versionId, photoId, rel(file), JSON.stringify({ batchId, shadowStyle: style, fields: { padding: r!.padding.toFixed(3) } }),
      JSON.stringify({ flags: [{ code: "sandbox_watermark", severity: "critical", label: "Photoroom sandbox output (watermarked): test only" }], verdict: "flagged" })]);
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
  let r: { png: Buffer; padding: number };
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
  let r: { png: Buffer; padding: number };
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
    [versionId, photoId, rel(file), JSON.stringify({ batchId, shadowStyle: style, fields: { padding: r!.padding.toFixed(3) } }),
      JSON.stringify({ flags: [{ code: "sandbox_watermark", severity: "critical", label: "Photoroom sandbox output (watermarked): test only" }], verdict: "flagged" })]);
  const draft = (await db.query<{ version: number }>("SELECT max(version)::int version FROM photo_profiles WHERE status = 'draft'"))[0]?.version;
  const run = Object.keys(SHADOW_STYLES).indexOf(style) + 1;
  await enqueue(db, "photo.live_analysis", { batchId, photoId, padId: versionId, run, ...(draft ? { profileVersion: draft } : {}) },
    { key: `live_analysis:${batchId}:${photoId}:${style}`, maxAttempts: 1 });
  return { versionId };
}
