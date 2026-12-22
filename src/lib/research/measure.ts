// Measures a dealer's listing photos locally ($0): original size, and - with the RF-DETR-Seg model already on this
// PC - how busy the background behind the car is and whether other vehicles are in the shot. Images are analysed
// in a temporary folder and deleted straight away; nothing from the dealer's site is kept.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

export interface PhotoMeasure { url: string; width: number; height: number; busy: number | null; uniform: boolean | null; otherVehicles: number | null; vehicleShare: number | null }

/** Background statistics outside the vehicle mask at 400 px: share of strong edges and brightness spread. */
export async function backgroundStats(img: Buffer, mask: Buffer | null) {
  const W = 400;
  const { data, info } = await sharp(img, { failOn: "none" }).rotate().resize(W).greyscale().raw().toBuffer({ resolveWithObject: true });
  const H = info.height;
  const m = mask ? (await sharp(mask).resize(W, H, { fit: "fill" }).greyscale().raw().toBuffer()) : null;
  let n = 0, edges = 0, sum = 0, sq = 0, veh = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (m && m[i] > 127) { veh++; continue; }
    const gx = data[i + 1] - data[i - 1], gy = data[i + W] - data[i - W];
    if (Math.abs(gx) + Math.abs(gy) > 40) edges++;
    sum += data[i]; sq += data[i] * data[i]; n++;
  }
  const mean = sum / Math.max(1, n), std = Math.sqrt(Math.max(0, sq / Math.max(1, n) - mean * mean));
  return { edgeShare: edges / Math.max(1, n), lumaStd: std, vehicleShare: veh / ((W - 2) * (H - 2)) };
}

export async function measurePhoto(url: string, bytes: Buffer, modelPath: string | null): Promise<PhotoMeasure | null> {
  const meta = await sharp(bytes, { failOn: "none" }).metadata().catch(() => null);
  if (!meta?.width || !meta.height || meta.width < 200) return null;
  if (!modelPath) return { url, width: meta.width, height: meta.height, busy: null, uniform: null, otherVehicles: null, vehicleShare: null };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "as-research-"));
  try {
    const src = path.join(dir, "p.jpg"), out = path.join(dir, "m.png");
    await sharp(bytes, { failOn: "none" }).rotate().resize({ width: 1024, withoutEnlargement: true }).jpeg({ quality: 90 }).toFile(src);
    // @ts-expect-error - plain .mjs module
    const { independentOutline } = await import("../../photo-engine/independent.mjs");
    const r = await independentOutline({ originalPath: src, modelPath, outPath: out, model: "rfdetr-seg-medium" });
    const st = await backgroundStats(bytes, fs.readFileSync(out));
    if (st.vehicleShare < 0.04) return { url, width: meta.width, height: meta.height, busy: null, uniform: null, otherVehicles: null, vehicleShare: st.vehicleShare }; // not a vehicle photo (interior/detail)
    return { url, width: meta.width, height: meta.height, busy: st.edgeShare, uniform: st.lumaStd < 18 && st.edgeShare < 0.03,
      otherVehicles: Math.max(0, Number(r.vehicles ?? 1) - 1), vehicleShare: st.vehicleShare };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export const BUSY = 0.08;

/** Dealer-level summary in the same shape the Discover page already reads (measured_tags, evidence, photo_source). */
export function summarize(vehicles: Array<{ url: string; photos: PhotoMeasure[] }>, photoCounts: number[]) {
  const all = vehicles.flatMap((v) => v.photos);
  const ext = vehicles.map((v) => v.photos.filter((p) => p.busy != null)).filter((p) => p.length);
  const busyV = ext.filter((ps) => ps.some((p) => (p.busy ?? 0) > BUSY || (p.otherVehicles ?? 0) > 0)).length;
  const uniformV = ext.filter((ps) => ps.every((p) => p.uniform)).length;
  const othersV = ext.filter((ps) => ps.some((p) => (p.otherVehicles ?? 0) > 0)).length;
  const widths = all.map((p) => p.width).sort((a, b) => a - b);
  const best = widths.length ? widths[widths.length - 1] : null, median = widths.length ? widths[Math.floor(widths.length / 2)] : null;
  const avgPhotos = photoCounts.length ? photoCounts.reduce((a, b) => a + b, 0) / photoCounts.length : null;
  const tags: string[] = []; const evidence: string[] = [];
  if (ext.length && busyV / ext.length >= 0.5) { tags.push("cluttered_background"); evidence.push(`${busyV} of ${ext.length} checked vehicles have busy backgrounds or other cars behind them`); }
  if (othersV) evidence.push(`${othersV} of ${ext.length} checked vehicles have other vehicles in the shot`);
  if (ext.length >= 3 && uniformV > 0 && uniformV < ext.length) { tags.push("inconsistent_backgrounds"); evidence.push(`${uniformV} of ${ext.length} vehicles on a plain background, the rest not: inconsistent`); }
  if (median != null && median < 700) { tags.push("low_resolution"); evidence.push(`Listing photos are small (median ${median} px wide)`); }
  if (avgPhotos != null && avgPhotos < 8) { tags.push("low_photo_count"); evidence.push(`Only about ${Math.round(avgPhotos)} photos per vehicle`); }
  return {
    vehicles_analyzed: ext.length, cluttered_fraction: ext.length ? busyV / ext.length : null, studio_fraction: ext.length ? uniformV / ext.length : null,
    avg_photos: avgPhotos, measured_tags: tags, evidence, examples: vehicles.map((v) => v.url).slice(0, 5), clutter_method: "rfdetr-bg-v1",
    photo_source: { measured_at: new Date().toISOString(), best_width: best, median_width: median, photos: all.length },
  };
}
