// Independent outline check (local, $0): ISNet runs on this PC and is compared with the outline Photoroom made.
// Disagreement sends the photo to a person; the independent outline is never used to cut the vehicle.
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { dataDir } from "@/lib/env";
import { engineCall } from "@/lib/photo/pool";
import { abs, DIRS, rel } from "@/lib/photo/storage";

export const INDEPENDENT_MODEL = "isnet-general-use";
export const INDEPENDENT_MODELS = ["isnet-general-use", "birefnet-general-lite"] as const;
export type IndependentModel = (typeof INDEPENDENT_MODELS)[number];

/** The model file: AUTOSTUDIO_ISNET_MODEL (ISNet only), data/models, or the copy the original AutoStudio downloaded (read only). */
export function independentModelPath(model: IndependentModel = INDEPENDENT_MODEL): string | null {
  const c = [model === "isnet-general-use" ? process.env.AUTOSTUDIO_ISNET_MODEL : undefined, path.join(dataDir(), "models", `${model}.onnx`),
    path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "AutoStudio", "data", "models", "models", model, `${model}.onnx`)];
  return c.find((p) => p && fs.existsSync(p)) ?? null;
}

export type OutlineCheck = { iou: number; extraShare: number; missingShare: number; flags: string[] };

export async function runIndependentCheck(db: Db, photoId: string, name: IndependentModel = INDEPENDENT_MODEL): Promise<OutlineCheck & { ms: number }> {
  const model = independentModelPath(name);
  if (!model) throw new Error(`The independent outline model (${name}.onnx) was not found: nothing was checked.`);
  const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
  const used = (await db.query<{ path: string }>("SELECT path FROM masks WHERE photo_id = $1 AND provider = 'photoroom'", [photoId]))[0];
  if (!p || !used) throw new Error("No Photoroom outline for this photo yet: nothing to compare.");
  const out = path.join(DIRS.masks(), photoId, `${name}.png`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const t0 = Date.now();
  if (!fs.existsSync(out)) await engineCall("independentOutline", { originalPath: abs(p.original_path), modelPath: model, outPath: out, model: name });
  const c = await engineCall<OutlineCheck>("crossCheck", { usedPath: abs(used.path), independentPath: out });
  const ms = Date.now() - t0;
  await db.query(`INSERT INTO outline_checks (photo_id, model, used_mask, iou, extra_share, missing_share, flags, ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (photo_id, model) DO UPDATE SET used_mask = $3, iou = $4, extra_share = $5, missing_share = $6, flags = $7, ms = $8, created_at = now()`,
    [photoId, name, rel(abs(used.path)), c.iou, c.extraShare, c.missingShare, c.flags, ms]);
  await db.query("INSERT INTO masks (photo_id, provider, path, sandbox) VALUES ($1, $3, $2, false) ON CONFLICT (photo_id, provider) DO NOTHING", [photoId, rel(out), name === "isnet-general-use" ? "isnet-local" : `${name}-local`]);
  return { ...c, ms };
}
