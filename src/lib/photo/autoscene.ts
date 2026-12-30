// AutoScene: gallery-level scene management. Before any render it analyses every original of one vehicle, picks ONE
// environment that suits them all (or flags the gallery when none does), and locks a scene card: floor, walls,
// ceiling, lighting, colours and architecture written out exactly, one seed, and optionally the hero photo's result
// as a guidance image for the other angles. After the renders it checks the gallery for differences.
//
// What Photoroom offers (official docs, 29 Dec 2026): a fixed seed gives "similar-looking" backgrounds, not the same
// room; a guidance image (background.guidance.imageFile, scale 0..1, default 0.6) can be combined with the text prompt
// and makes backgrounds "similar, but not identical"; a static background image keeps one fixed picture but has no
// perspective control. So consistency is never assumed: it is measured and a person judges it.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Db } from "@/lib/db";
import { COLLECTION, type CollectionKey, WEATHER } from "@/lib/photo/collections";
import { abs, DIRS } from "@/lib/photo/storage";

export type SceneCard = { floor: string; walls: string; ceiling: string; lighting: string; architecture: string; palette: string };

/** Exact scene descriptions: everything that must stay the same from one angle to the next is named, including colours. */
export const SCENE_CARDS: Partial<Record<`${CollectionKey}/${string}`, SceneCard>> = {
  "showroom/spotlight-grid": { floor: "large cool light-gray polished marble floor tiles with soft white veining and gentle reflections",
    walls: "plain matte white walls", ceiling: "flat white ceiling with a dense regular grid of small round warm spotlights",
    lighting: "bright, even warm-white light from the ceiling spotlights", architecture: "large rectangular empty dealership showroom with tall frosted glass panels in slim dark frames along one wall, nothing visible through the glass",
    palette: "white, cool light gray and warm white light" },
  "showroom/tube-ceiling": { floor: "large cool light-gray polished concrete floor with soft reflections", walls: "plain matte white walls",
    ceiling: "flat white ceiling with long parallel linear light tubes", lighting: "bright neutral-white light from the light tubes",
    architecture: "large rectangular empty dealership showroom with tall frosted glass panels along one wall, nothing visible through the glass", palette: "white, cool gray and neutral white light" },
  "showroom/daylight-grid": { floor: "large light-gray satin porcelain floor tiles", walls: "plain matte white walls", ceiling: "luminous white daylight grid ceiling",
    lighting: "soft, even daylight-white light from above", architecture: "large rectangular empty dealership showroom with tall frosted glass panels along one wall, nothing visible through the glass", palette: "white and light gray" },
  "gray-studio/mid": { floor: "seamless matte medium-gray studio floor curving up into the wall (infinity cove)", walls: "seamless matte medium-gray cove wall, the same medium gray as the floor, slightly lighter behind the car",
    ceiling: "not visible", lighting: "one very large soft overhead light, soft even shadows", architecture: "professional photo studio infinity cove, no corners, no seams", palette: "neutral medium gray only, no warm or cool tint" },
  "charcoal/neutral": { floor: "dark charcoal-gray polished concrete floor with soft reflections", walls: "matte charcoal walls",
    ceiling: "dark ceiling with long rectangular soft light panels", lighting: "soft light from the ceiling panels, dark surroundings", architecture: "luxury dark studio hall, empty", palette: "charcoal, black and soft white light" },
  "white-booth/high-key": { floor: "seamless bright white studio floor", walls: "seamless bright white cove wall", ceiling: "not visible",
    lighting: "bright, very soft light from all sides", architecture: "professional white photo booth infinity cove", palette: "white only" },
  "outdoor-lot/modern-dealership": { floor: "clean dark-gray asphalt forecourt", walls: "single-storey dealership building set back behind the car with dark tinted opaque glass in charcoal frames",
    ceiling: "open sky", lighting: "natural daylight", architecture: "closed empty forecourt bordered by low planters with a few young trees, nothing parked anywhere", palette: "charcoal, dark gray and green" },
  "landscape/park-road": { floor: "short stretch of light paved path", walls: "mature green trees in the distance", ceiling: "open sky",
    lighting: "natural daylight", architecture: "quiet park with wide green lawns, no road, no traffic, nothing parked anywhere", palette: "greens and soft gray" },
};

export function sceneKey(collection: string, variant: string) { return `${collection}/${variant}` as `${CollectionKey}/${string}`; }

/** The locked prompt for a scene card (identical for every photo of the gallery). */
export function scenePrompt(collection: CollectionKey, variant: string, weather?: string | null): string {
  const card = SCENE_CARDS[sceneKey(collection, variant)];
  if (!card) throw new Error(`No scene card for ${collection}/${variant}`);
  const outdoor = collection === "outdoor-lot" || collection === "landscape";
  const w = outdoor ? WEATHER[weather ?? "overcast"] : "";
  return [card.architecture, `floor: ${card.floor}`, `walls: ${card.walls}`, card.ceiling !== "not visible" ? `ceiling: ${card.ceiling}` : "", `lighting: ${card.lighting}${w ? `, ${w}` : ""}`,
    `colours: ${card.palette}`, "the same room photographed from a natural camera position, no other vehicles, no people, no readable text, no signage, no logos, realistic photograph"].filter(Boolean).join(", ");
}

type Ranked = { collection: string; variant: string; score: number; against: string[] };
export type GalleryChoice = { collection: string; variant: string; weather: string | null; minScore: number; meanScore: number; usable: string[]; excluded: { photoId: string; why: string }[];
  flagged: string[]; considered: { key: string; min: number; mean: number; worst: string | null }[] };

/** Picks one environment for a gallery from each photo's compatibility ranking (pure, tested). A candidate that is a
 *  poor match for ANY usable photo is not chosen; when nothing suits every photo the gallery is flagged. */
export function chooseForGallery(photos: { photoId: string; usable: boolean; why?: string; place: string | null; ranked: Ranked[]; weather: string | null }[]): GalleryChoice {
  const usable = photos.filter((p) => p.usable), excluded = photos.filter((p) => !p.usable).map((p) => ({ photoId: p.photoId, why: p.why ?? "unsuitable" }));
  const flagged: string[] = [];
  const places = new Set(usable.map((p) => p.place));
  if (places.has(null)) flagged.push("indoor/outdoor not measured for every photo");
  if (places.has("indoor") && places.has("outdoor")) flagged.push("the gallery mixes indoor and outdoor originals: no single environment can match both sets of reflections");
  const keys = new Map<string, number[]>(), worst = new Map<string, string | null>();
  for (const p of usable) for (const r of p.ranked) {
    if (!SCENE_CARDS[sceneKey(r.collection, r.variant)]) continue;
    const k = `${r.collection}/${r.variant}`; keys.set(k, [...(keys.get(k) ?? []), r.score]);
    if (r.score <= -2 && !worst.get(k)) worst.set(k, r.against[0] ?? "poor match");
  }
  const considered = [...keys.entries()].filter(([, v]) => v.length === usable.length).map(([key, v]) => ({ key, min: Math.min(...v), mean: v.reduce((a, b) => a + b, 0) / v.length, worst: worst.get(key) ?? null }))
    .sort((a, b) => b.min - a.min || b.mean - a.mean);
  const best = considered.find((c) => c.min > -2) ?? null;
  if (!usable.length) flagged.push("no usable photo in this gallery");
  else if (!best) flagged.push("no environment suits every usable photo");
  else if (best.min < 1) flagged.push(`the best environment is only a weak match for some photos (lowest score ${best.min})`);
  const ws = usable.map((p) => p.weather).filter(Boolean) as string[];
  const outdoor = best && (best.key.startsWith("outdoor-lot") || best.key.startsWith("landscape"));
  let weather: string | null = null;
  if (outdoor) {
    const counts = new Map<string, number>(); for (const w of ws) counts.set(w, (counts.get(w) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!top || top[1] < usable.length) flagged.push("sun or overcast could not be read for every photo: choose the weather by eye");
    weather = top?.[0] ?? null;
  }
  const [collection, variant] = (best?.key ?? "/").split("/");
  return { collection, variant, weather, minScore: best?.min ?? -99, meanScore: best ? +best.mean.toFixed(2) : -99, usable: usable.map((p) => p.photoId), excluded, flagged, considered: considered.slice(0, 6) };
}

/** Analyses a gallery (suitability + compatibility for each original; local, $0) and stores the chosen scene. */
export async function analyseGallery(db: Db, vehicle: string, photoIds: string[]) {
  const { analyseSuitability, analyseCompatibility } = await import("@/lib/photo/qc");
  const rows = [];
  for (const id of photoIds) {
    const s = await analyseSuitability(db, id);
    const d = (s.result as { decision: { verdict: string; reasons: string[]; review: string[] } }).decision;
    const ov = s.override as { decision?: string } | null;
    const c = await analyseCompatibility(db, id);
    const usable = d.verdict === "ok" || (d.verdict === "review" && ov?.decision === "send");
    const light = (c.measures as { outdoorLight?: { light: string } | null }).outdoorLight?.light ?? null;
    rows.push({ photoId: id, usable, why: usable ? undefined : [...d.reasons, ...d.review].join("; "), place: c.place, ranked: c.ranked ?? [], weather: light === "sun" || light === "overcast" ? light : null });
  }
  const choice = chooseForGallery(rows);
  const id = `${vehicle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const ok = choice.collection && SCENE_CARDS[sceneKey(choice.collection, choice.variant)];
  const prompt = ok ? scenePrompt(choice.collection as CollectionKey, choice.variant, choice.weather) : "";
  await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    ON CONFLICT (id) DO UPDATE SET photo_ids = EXCLUDED.photo_ids, collection = EXCLUDED.collection, variant = EXCLUDED.variant, weather = EXCLUDED.weather, seed = EXCLUDED.seed,
      card = EXCLUDED.card, prompt = EXCLUDED.prompt, status = EXCLUDED.status, analysis = EXCLUDED.analysis, updated_at = now()`,
    [id, vehicle, photoIds, choice.collection || "none", choice.variant || "none", choice.weather, ok ? COLLECTION[choice.collection as CollectionKey].seed : 0,
      JSON.stringify(ok ? SCENE_CARDS[sceneKey(choice.collection, choice.variant)] : {}), prompt, ok && !choice.flagged.length ? "selected" : "flagged", JSON.stringify({ choice, photos: rows.map((r) => ({ photoId: r.photoId, usable: r.usable, why: r.why, place: r.place, weather: r.weather })) })]);
  return { id, choice, prompt };
}

/** A guidance image from the hero photo's result: the vehicle area is replaced by the blurred surroundings so the
 *  guidance carries the room, not the car. */
export async function guidancePlate(resultFile: string, vehicleMaskFile: string, out: string): Promise<string> {
  // push-pull fill: the vehicle area is filled only from the pixels AROUND it (an image pyramid of the kept pixels,
  // then back up), so the guidance shows the room continuing behind where the car stood, smoothly; the hero's own
  // room stays sharp everywhere else
  const { width: W0 = 0, height: H0 = 0 } = await sharp(resultFile).metadata();
  const k = Math.min(1, 1600 / Math.max(W0, H0)), W = Math.round(W0 * k), H = Math.round(H0 * k);
  const img = await sharp(resultFile).resize(W, H).removeAlpha().raw().toBuffer();
  // widened generously: the model's outline is coarse, and car-coloured edge pixels would otherwise bleed into the fill
  const g = await sharp(vehicleMaskFile).resize(W, H, { fit: "fill" }).greyscale().extractChannel(0).raw().toBuffer();
  for (let i = 0; i < g.length; i++) g[i] = g[i] > 127 ? 255 : 0;
  // @ts-expect-error plain JS module
  const { growMask } = await import("@/photo-engine/detect.mjs");
  const mask: Buffer = await growMask(g, W, H, Math.max(12, W / 70), 4);
  type L = { w: number; h: number; c: Float32Array; wt: Float32Array };
  const base: L = { w: W, h: H, c: new Float32Array(W * H * 3), wt: new Float32Array(W * H) };
  for (let i = 0; i < W * H; i++) if (mask[i] <= 127) { base.wt[i] = 1; for (let c = 0; c < 3; c++) base.c[i * 3 + c] = img[i * 3 + c]; }
  const levels: L[] = [base];
  while (levels[levels.length - 1].w > 4 && levels[levels.length - 1].h > 4) {
    const p = levels[levels.length - 1], w = Math.ceil(p.w / 2), h = Math.ceil(p.h / 2);
    const q: L = { w, h, c: new Float32Array(w * h * 3), wt: new Float32Array(w * h) };
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const a = y * p.w + x, b = (y >> 1) * w + (x >> 1); const t = p.wt[a]; if (!t) continue; q.wt[b] += t; for (let c = 0; c < 3; c++) q.c[b * 3 + c] += p.c[a * 3 + c]; }
    for (let b = 0; b < w * h; b++) if (q.wt[b]) { for (let c = 0; c < 3; c++) q.c[b * 3 + c] /= q.wt[b]; q.wt[b] = Math.min(1, q.wt[b]); }
    levels.push(q);
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const p = levels[l], q = levels[l + 1];
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const a = y * p.w + x; if (p.wt[a] >= 1) continue;
      // bilinear sample of the coarser level
      const fx = Math.min(q.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), fy = Math.min(q.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(q.w - 1, x0 + 1), y1 = Math.min(q.h - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
      const t = p.wt[a];
      for (let c = 0; c < 3; c++) {
        const v = (q.c[(y0 * q.w + x0) * 3 + c] * (1 - tx) + q.c[(y0 * q.w + x1) * 3 + c] * tx) * (1 - ty) + (q.c[(y1 * q.w + x0) * 3 + c] * (1 - tx) + q.c[(y1 * q.w + x1) * 3 + c] * tx) * ty;
        p.c[a * 3 + c] = t * (p.c[a * 3 + c] / Math.max(t, 1e-6)) + (1 - t) * v;
      }
      p.wt[a] = 1;
    }
  }
  const outBuf = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H * 3; i++) outBuf[i] = Math.max(0, Math.min(255, Math.round(base.c[i])));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp(outBuf, { raw: { width: W, height: H, channels: 3 } }).png().toFile(out);
  return out;
}

/** Gallery consistency verdict (floor and wall colour per photo vs the rest of the gallery). A photo far from the
 *  others (median dE above REJECT) is automatically rejected; above FLAG it is flagged for you. Calibrated on Stage 2:
 *  the warm-beige-floor outlier measured 24-29, photos that looked like the same room measured 6-21 on the floor
 *  (lighting differs by angle), so the floor limit is deliberately loose; architecture and materials are judged by you. */
export const CONSISTENCY = { FLAG: 18, REJECT: 30 };
export async function checkGallery(db: Db, sceneId: string, versions: { id: string; photo_id: string; checks: { qc?: { stats?: unknown } } }[]) {
  // @ts-expect-error plain JS module
  const { galleryConsistency } = await import("@/photo-engine/detect.mjs");
  const withStats = versions.filter((v) => v.checks.qc?.stats);
  if (withStats.length < 2) return { checked: withStats.length, note: "fewer than two results with measurements" };
  const g = galleryConsistency(withStats.map((v) => ({ id: v.id, ...(v.checks.qc!.stats as object) })), { limit: CONSISTENCY.FLAG });
  const out: { versionId: string; floorDE: number | null; wallDE: number | null; verdict: string }[] = [];
  for (const r of g.rows as { id: string; floorDE: number | null; wallDE: number | null; flags: string[] }[]) {
    const worst = Math.max(r.floorDE ?? 0, r.wallDE ?? 0);
    const verdict = worst > CONSISTENCY.REJECT ? "inconsistent_rejected" : worst > CONSISTENCY.FLAG ? "inconsistent_flagged" : "consistent";
    out.push({ versionId: r.id, floorDE: r.floorDE, wallDE: r.wallDE, verdict });
    const v = (await db.query<{ checks: { flags?: { code: string; severity: string; label: string }[]; autoVerdict?: string } }>("SELECT checks FROM photo_versions WHERE id = $1", [r.id]))[0];
    const flags = (v.checks.flags ?? []).filter((f) => f.code !== "inconsistent_gallery");
    if (verdict !== "consistent") flags.push({ code: "inconsistent_gallery", severity: verdict === "inconsistent_rejected" ? "critical" : "warning", label: `Does not match the rest of the gallery: ${r.flags.join(", ")}` });
    const autoVerdict = verdict === "inconsistent_rejected" ? "auto_rejected" : v.checks.autoVerdict ?? "needs_person";
    await db.query("UPDATE photo_versions SET checks = checks || $2::jsonb WHERE id = $1", [r.id, JSON.stringify({ flags, autoVerdict, gallery: { floorDE: r.floorDE, wallDE: r.wallDE, verdict } })]);
    await db.query("DELETE FROM quality_failures WHERE version_id = $1 AND code = 'inconsistent_gallery' AND source = 'auto'", [r.id]);
    if (verdict !== "consistent") {
      const { recordFailure } = await import("@/lib/photo/qc");
      const vv = versions.find((x) => x.id === r.id)!;
      await recordFailure(db, { source: "auto", photoId: vv.photo_id, versionId: r.id, code: "inconsistent_gallery", cause: `does not match the rest of the gallery (${r.flags.join(", ")})`,
        settings: { sceneId }, correctiveAction: verdict === "inconsistent_rejected" ? "Automatically rejected; re-render with the hero photo as guidance, or leave this angle out" : "Check by eye", ruleId: "gallery.locked_configuration" });
    }
  }
  await db.query("UPDATE scenes SET consistency = $2, updated_at = now() WHERE id = $1", [sceneId, JSON.stringify({ at: new Date().toISOString(), rows: out, consistent: out.every((o) => o.verdict === "consistent") })]);
  return { checked: out.length, rows: out };
}

export const SCENE_PROVIDER = "autoscene";
export function sceneResultPath(photoId: string, expId: string) { return path.join(DIRS.results(), photoId, `scene-${expId.replace(/[^a-z0-9-]/gi, "")}`); }
export { abs };
