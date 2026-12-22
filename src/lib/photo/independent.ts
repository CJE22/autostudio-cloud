// Independent outline check (local, $0): ISNet runs on this PC and is compared with the outline Photoroom made.
// Disagreement sends the photo to a person; the independent outline is never used to cut the vehicle.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { dataDir } from "@/lib/env";
import { engineCall } from "@/lib/photo/pool";
import { abs, DIRS, rel } from "@/lib/photo/storage";

export const INDEPENDENT_MODEL = "isnet-general-use";
export const INDEPENDENT_MODELS = ["isnet-general-use", "birefnet-general-lite", "rfdetr-seg-medium"] as const;
export type IndependentModel = (typeof INDEPENDENT_MODELS)[number];

/** The model file: AUTOSTUDIO_ISNET_MODEL (ISNet only), data/models, or the copy the original AutoStudio downloaded (read only). */
export function independentModelPath(model: IndependentModel = INDEPENDENT_MODEL): string | null {
  if (model === "rfdetr-seg-medium") return localConvertedModel();
  const c = [model === "isnet-general-use" ? process.env.AUTOSTUDIO_ISNET_MODEL : undefined, path.join(dataDir(), "models", `${model}.onnx`),
    path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "AutoStudio", "data", "models", "models", model, `${model}.onnx`)];
  return c.find((p) => p && fs.existsSync(p)) ?? null;
}

export type OutlineCheck = { iou: number; extraShare: number; missingShare: number; flags: string[] };

export async function runIndependentCheck(db: Db, photoId: string, name: IndependentModel = INDEPENDENT_MODEL): Promise<OutlineCheck & { ms: number; escalated?: boolean }> {
  const model = independentModelPath(name);
  if (!model) throw new Error(`The independent outline model (${name}.onnx) was not found: nothing was checked.`);
  const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
  const used = (await db.query<{ path: string }>("SELECT path FROM masks WHERE photo_id = $1 AND provider = 'photoroom'", [photoId]))[0];
  if (!p || !used) throw new Error("No Photoroom outline for this photo yet: nothing to compare.");
  const out = path.join(DIRS.masks(), photoId, `${name}.png`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const t0 = Date.now();
  let rss: number | null = null;
  // always re-run (the outline used may have changed since the last check)
  const ran = await engineCall<{ rssMb?: number; objects?: number; vehicles?: number }>("independentOutline", { originalPath: abs(p.original_path), modelPath: model, outPath: out, model: name });
  rss = ran.rssMb ?? null;
  const c = await engineCall<OutlineCheck>("crossCheck", { usedPath: abs(used.path), independentPath: out });
  // region-by-region findings (where to look): annotation for the reviewer only, they raise no flag of their own
  const regions = name === "rfdetr-seg-medium"
    ? (await engineCall<{ findings: unknown[] }>("regionCheck", { usedPath: abs(used.path), independentPath: out, originalPath: abs(p.original_path) })).findings : null;
  const ms = Date.now() - t0;
  await db.query(`INSERT INTO outline_checks (photo_id, model, used_mask, iou, extra_share, missing_share, flags, ms, rss_mb, regions) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (photo_id, model) DO UPDATE SET used_mask = $3, iou = $4, extra_share = $5, missing_share = $6, flags = $7, ms = $8, rss_mb = $9, regions = $10, created_at = now()`,
    [photoId, name, rel(abs(used.path)), c.iou, c.extraShare, c.missingShare, c.flags, ms, rss, regions ? JSON.stringify(regions) : null]);
  await db.query("INSERT INTO masks (photo_id, provider, path, sandbox) VALUES ($1, $3, $2, false) ON CONFLICT (photo_id, provider) DO NOTHING", [photoId, rel(out), name === "isnet-general-use" ? "isnet-local" : `${name}-local`]);
  // higher-risk photo (any region finding, or a noticeable disagreement below the 3% flag line): a second, slower
  // inspector (BiRefNet-lite, about 20 s) looks too. Clean photos are not sent to it.
  const risky = name === "rfdetr-seg-medium" && ((regions?.length ?? 0) > 0 || c.extraShare >= 0.01 || c.missingShare >= 0.01);
  if (risky) { const { enqueue } = await import("@/lib/jobs/queue");
    await enqueue(db, "photo.independent_check", { photoId, model: "birefnet-general-lite" }, { key: `independent_check:birefnet-general-lite:${photoId}:${Date.now()}`, maxAttempts: 1, priority: 2 }); }
  return { ...c, ms, escalated: risky };
}

/** RF-DETR-Seg converted to ONNX in the work session (scripts/segbench/export.py) and copied to this PC in parts;
 *  joined once and accepted only with the recorded SHA-256 (fixtures/models.json, "converted"). */
let verified: string | null = null;
export function localConvertedModel(): string | null {
  if (verified && fs.existsSync(verified)) return verified;
  const dir = path.join(dataDir(), "models", "rfdetr-seg-medium-onnx"), file = path.join(dir, "rfdetr-seg-medium-432.onnx");
  const SHA = "38bfab2d406cfcd81e55da6dc9783c2029d90eacc77ac90329690fe36a1073b7", SIZE = 137178679;
  const ok = (f: string) => fs.existsSync(f) && fs.statSync(f).size === SIZE && crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex") === SHA;
  if (fs.existsSync(file)) return (verified = ok(file) ? file : null);
  if (!fs.existsSync(dir)) return null;
  const parts = fs.readdirSync(dir).filter((n) => /^rfdetr-seg-medium-432\.onnx\.part\d\d$/.test(n)).sort();
  if (!parts.length) return null;
  const tmp = `${file}.joining`;
  fs.writeFileSync(tmp, Buffer.concat(parts.map((n) => fs.readFileSync(path.join(dir, n)))));
  if (!ok(tmp)) { fs.rmSync(tmp, { force: true }); return null; }
  fs.renameSync(tmp, file);
  return (verified = file);
}
