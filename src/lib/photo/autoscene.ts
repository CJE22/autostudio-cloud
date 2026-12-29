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
  const img = sharp(resultFile); const { width: W = 0, height: H = 0 } = await img.metadata();
  const k = Math.min(1, 2048 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k);
  const base = await sharp(resultFile).resize(w, h).removeAlpha().png().toBuffer();
  const blurred = await sharp(base).blur(Math.max(20, Math.round(w / 25))).png().toBuffer();
  const mask = await sharp(vehicleMaskFile).resize(w, h, { fit: "fill" }).greyscale().blur(12).threshold(10).blur(8).extractChannel(0).png().toBuffer();
  const fill = await sharp(blurred).joinChannel(mask).png().toBuffer();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp(base).composite([{ input: fill }]).png().toFile(out);
  return out;
}

export const SCENE_PROVIDER = "autoscene";
export function sceneResultPath(photoId: string, expId: string) { return path.join(DIRS.results(), photoId, `scene-${expId.replace(/[^a-z0-9-]/gi, "")}`); }
export { abs };
