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
import { findConcept, TAIL2 } from "@/lib/photo/concepts";

export type SceneCard = { floor: string; walls: string; ceiling: string; lighting: string; architecture: string; palette: string;
  /** preview collections: the tested room description, used word for word, and its tested seed */
  room?: string; seed?: number };

/** Preview collections (Casey, 1 Jan 2027): the three showroom concepts that passed free sandbox rounds 2-4, offered in
 *  Create for free watermarked previews. Not approved for paid or customer delivery until Casey validates them. */
export const PREVIEW_COLLECTIONS = [
  { key: "daylight", name: "Daylight Showroom", collection: "showroom", variant: "daylight-bay", concept: "t1v2" },
  { key: "graphite", name: "Graphite Studio", collection: "charcoal", variant: "graphite-studio", concept: "c1v4" },
  { key: "loft", name: "Charcoal Loft", collection: "charcoal", variant: "charcoal-loft", concept: "c3v3" },
] as const;
export type PreviewKey = (typeof PREVIEW_COLLECTIONS)[number]["key"];
export const previewFor = (collection: string, variant: string) => PREVIEW_COLLECTIONS.find((p) => p.collection === collection && p.variant === variant) ?? null;

/** How the light already on the car is described, so the room's light agrees with it (tested wordings, rounds 2-4). */
export const LIGHT = {
  bright: "bright, even daylight from large windows and the ceiling, soft natural shadows, matching the bright light already on the car",
  mall: "bright, even indoor light from the ceiling, soft shadows, matching the light already on the car",
  outdoor: "bright natural daylight, soft directional shadows, matching the daylight already on the car",
  dim: "a calm, lower light level from soft ceiling lights, gentle contrast, matching the soft overhead light already on the car",
} as const;
export type LightKey = keyof typeof LIGHT;

const previewCard = (concept: string, c: Omit<SceneCard, "room" | "seed">): SceneCard => {
  const k = findConcept(concept); if (!k) throw new Error(`unknown concept ${concept}`);
  return { ...c, room: k.room, seed: k.seed };
};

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
  "showroom/daylight-bay": previewCard("t1v2", { floor: "large pale-grey matte porcelain tiles with a soft satin sheen", walls: "plain warm white plaster side walls",
    ceiling: "white ceiling with long daylight panels", lighting: "soft daylight", architecture: "bright single-storey showroom with a far wall of opaque milky white glass panels in slim charcoal frames", palette: "warm white, pale grey, charcoal frames" }),
  "charcoal/graphite-studio": previewCard("c1v4", { floor: "smooth dark grey honed concrete, satin", walls: "very dark graphite wall panels with fine vertical seams, no doors or windows",
    ceiling: "plain matte black ceiling, no visible fittings", lighting: "soft light from a hidden cove along the top of the walls", architecture: "closed automotive photography hall", palette: "graphite, black and soft white light" }),
  "charcoal/charcoal-loft": previewCard("c3v3", { floor: "smooth mid-grey polished concrete, satin", walls: "bare dark grey plaster walls",
    ceiling: "dark ceiling with two slim linear pendant lights", lighting: "soft daylight through opaque frosted windows on the left", architecture: "converted-loft studio with tall steel-framed frosted windows", palette: "dark grey, milky white glass, steel" }),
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
export function scenePrompt(collection: CollectionKey, variant: string, weather?: string | null, light?: LightKey | null): string {
  const card = SCENE_CARDS[sceneKey(collection, variant)];
  if (!card) throw new Error(`No scene card for ${collection}/${variant}`);
  if (card.room) return `${card.room}, ${LIGHT[light ?? "mall"]}, ${TAIL2}`;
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

/** Splits AutoScene's reasons for leaving a photo out (Stage 3a, 30 Dec 2026: 8 of 14 exclusions were wrong; the wrong
 *  ones were all mild framing, a car overlapping behind, or small joined objects). "hard": objects fused to the car
 *  (15 % or more), another vehicle overlapping by half or more, or something in front hiding 2 % or more; these stay
 *  out. Everything else is "review": a person decides, and nothing is dropped silently. Pure (tested). */
export function classifyExclusion(why: string): "hard" | "review" {
  const parts = why.split(/;\s*/).filter(Boolean);
  for (const p of parts) {
    const pct = Number((p.match(/(\d+(?:\.\d+)?)%/) ?? [])[1] ?? NaN);
    if (/objects joined|possible objects joined/.test(p)) { if (pct >= 15) return "hard"; continue; }
    if (/another vehicle/.test(p)) { if (pct >= 50) return "hard"; continue; }
    if (/cut off/.test(p)) continue;
    if (/in front of the vehicle|standing in front/.test(p)) { if (!(pct < 2)) return "hard"; continue; }
    return "hard";   // anything not understood stays out and is shown with its reason
  }
  return "review";
}

export type Surroundings = { bgLuma: number | null; darkShare: number; tubes: number; spots: number; panels: number; brightShare: number };
/** Suggests one indoor environment from the ORIGINAL photos' light (rules written 30 Dec 2026 from Stage 3a; on 9
 *  independent indoor photos they matched a by-eye choice 7 times, but those photos were seen while writing them):
 *  a dark place -> Luxury Charcoal Studio; point-light reflections in the paint -> showroom spotlights; visible tube
 *  lights -> showroom tube ceiling; otherwise -> showroom daylight grid. Majority over the gallery. Pure (tested). */
export function suggestIndoor(photos: { surroundings: Surroundings | null; pattern: string | null }[]): { collection: CollectionKey; variant: string; reasons: string[] } {
  const votes = new Map<string, number>(), why = new Map<string, string>();
  for (const p of photos) {
    const s = p.surroundings; let k = "showroom/daylight-grid", r = "bright, even light (windows or a luminous ceiling)";
    if (s?.bgLuma != null && s.bgLuma < 0.17) { k = "charcoal/neutral"; r = "a dark place: the paint reflects dark surroundings"; }
    else if (p.pattern?.startsWith("many small point")) { k = "showroom/spotlight-grid"; r = "many small point-light reflections in the paint"; }
    else if ((s?.tubes ?? 0) >= 3) { k = "showroom/tube-ceiling"; r = "long tube lights visible above the vehicle"; }
    else if ((s?.panels ?? 0) >= 2) { r = "large windows or light panels in the surroundings"; }
    votes.set(k, (votes.get(k) ?? 0) + 1); if (!why.has(k)) why.set(k, r);
  }
  const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["showroom/daylight-grid", 0];
  const [collection, variant] = top[0].split("/") as [CollectionKey, string];
  return { collection, variant, reasons: [`${why.get(top[0]) ?? "default"} (${top[1]} of ${photos.length} photos)`] };
}

export const sceneSeed = (collection: string, variant: string) => SCENE_CARDS[sceneKey(collection, variant)]?.seed ?? COLLECTION[collection as CollectionKey].seed;

/** Recommends one preview collection and the light wording from the ORIGINAL photos (rules from rounds 2-4, 2 Jan 2027,
 *  written on 4 vehicles, so a starting point that is re-scored as more galleries are tested): a dark place ->
 *  Graphite Studio (dim); daylight outdoors -> Charcoal Loft (its window light explains daylight on the car); otherwise
 *  -> Daylight Showroom (bright windows/panels -> "bright", point lights -> "mall"; shiny mall-lit cars picked up their
 *  surroundings' reflections in the dark rooms). Majority over the gallery. You can always choose another. Pure (tested). */
export function recommendPreview(photos: { place: string | null; surroundings: Surroundings | null; pattern: string | null; weather?: string | null }[]): { key: PreviewKey; light: LightKey; reasons: string[] } {
  const votes = new Map<string, number>(), why = new Map<string, string>();
  for (const p of photos) {
    const s = p.surroundings; let k = "daylight/mall", r = "even indoor light";
    if (s && (s.bgLuma != null && s.bgLuma < 0.25 || s.darkShare >= 0.4)) { k = "graphite/dim"; r = "a dim place: dark surroundings around the car"; }
    else if (p.place === "outdoor") { k = "loft/outdoor"; r = "photographed outdoors in daylight"; }
    else if (s && (s.panels >= 2 || s.brightShare >= 0.02)) { k = "daylight/bright"; r = "bright windows or light panels around the car"; }
    else if (p.pattern?.startsWith("many small point")) { k = "daylight/mall"; r = "ceiling spotlights reflected in the paint"; }
    votes.set(k, (votes.get(k) ?? 0) + 1); if (!why.has(k)) why.set(k, r);
  }
  // any outdoor photo in an otherwise bright gallery: the daylight on the car decides (one light for the whole gallery)
  const top = [...votes.entries()].sort((a, b) => b[1] - a[1] || (a[0].startsWith("loft") ? -1 : 1))[0] ?? ["daylight/mall", 0];
  const [key, light] = top[0].split("/") as [PreviewKey, LightKey];
  return { key, light, reasons: [`${why.get(top[0]) ?? "default"} (${top[1]} of ${photos.length} photos)`] };
}

/** Hero-photo guidance: on for indoor collections (Stage 3a: wall colour spread fell from dE 7.7 to 2.5 and 3.3),
 *  off outdoors (it copied distant parked cars into every guided angle). */
export const GUIDANCE_SCALE = 0.6;
export const defaultGuidance = (collection: string) => (collection === "outdoor-lot" || collection === "landscape" ? null : { scale: GUIDANCE_SCALE });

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
    const ms = c.measures as { outdoorLight?: { light: string } | null; surroundings?: Surroundings; highlights?: { pattern: string } };
    const light = ms.outdoorLight?.light ?? null;
    const why = usable ? undefined : [...d.reasons, ...d.review].join("; ");
    rows.push({ photoId: id, usable, why, kind: usable ? "ok" : classifyExclusion(why ?? ""), place: c.place, ranked: c.ranked ?? [], weather: light === "sun" || light === "overcast" ? light : null,
      surroundings: ms.surroundings ?? null, pattern: ms.highlights?.pattern ?? null });
  }
  const choice = chooseForGallery(rows) as GalleryChoice & { suggestion?: { collection: string; variant: string; reasons: string[] }; review: { photoId: string; why: string }[] };
  choice.review = rows.filter((r) => r.kind === "review").map((r) => ({ photoId: r.photoId, why: r.why ?? "" }));
  choice.excluded = rows.filter((r) => r.kind === "hard").map((r) => ({ photoId: r.photoId, why: r.why ?? "" }));
  // indoor galleries: the environment comes from the originals' light, limited to the collections offered for sale
  const places = new Set(rows.map((r) => r.place));
  if (places.size === 1 && places.has("indoor")) {
    const sg = suggestIndoor(rows.filter((r) => r.kind !== "hard"));
    choice.suggestion = sg; choice.collection = sg.collection; choice.variant = sg.variant; choice.weather = null;
    choice.flagged = choice.flagged.filter((f) => !/no environment suits|weak match/.test(f));
  } else if ([...places].includes("outdoor")) choice.flagged.push("outdoor collections are still in development: not offered for sale (choose an indoor environment or leave the gallery out)");
  (choice as GalleryChoice & { preview?: ReturnType<typeof recommendPreview> }).preview = recommendPreview(rows.filter((r) => r.kind !== "hard"));
  const id = `${vehicle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const ok = choice.collection && SCENE_CARDS[sceneKey(choice.collection, choice.variant)];
  const prompt = ok ? scenePrompt(choice.collection as CollectionKey, choice.variant, choice.weather) : "";
  await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    ON CONFLICT (id) DO UPDATE SET photo_ids = EXCLUDED.photo_ids, collection = EXCLUDED.collection, variant = EXCLUDED.variant, weather = EXCLUDED.weather, seed = EXCLUDED.seed,
      card = EXCLUDED.card, prompt = EXCLUDED.prompt, status = EXCLUDED.status, analysis = EXCLUDED.analysis, updated_at = now()`,
    [id, vehicle, photoIds, choice.collection || "none", choice.variant || "none", choice.weather, ok ? COLLECTION[choice.collection as CollectionKey].seed : 0,
      JSON.stringify(ok ? SCENE_CARDS[sceneKey(choice.collection, choice.variant)] : {}), prompt, ok && !choice.flagged.length ? "selected" : "flagged", JSON.stringify({ choice, photos: rows.map((r) => ({ photoId: r.photoId, usable: r.usable, kind: r.kind, why: r.why, place: r.place, weather: r.weather, surroundings: r.surroundings, pattern: r.pattern })) })]);
  return { id, choice, prompt };
}

/** One-click confirmation by a person (Casey, 30 Dec 2026): the environment AutoScene suggested, or another one, and
 *  which photos needing a check go in. Nothing renders before this. Records whether the suggestion was corrected and
 *  how long the decision took, for the readiness figures. */
export async function confirmScene(db: Db, o: { sceneId: string; collection: string; variant: string; weather?: string | null; light?: LightKey | null; include?: string[]; by: string; seconds?: number | null; note?: string }) {
  const sc = (await db.query<{ collection: string; variant: string; weather: string | null; status: string; photo_ids: string[]; analysis: { choice?: { usable: string[]; review?: { photoId: string }[]; excluded?: { photoId: string }[] } } }>(
    "SELECT collection, variant, weather, status, photo_ids, analysis FROM scenes WHERE id = $1", [o.sceneId]))[0];
  if (!sc) throw new Error("scene not found");
  const card = SCENE_CARDS[sceneKey(o.collection, o.variant)];
  if (!card) throw new Error("unknown environment");
  const outdoor = o.collection === "outdoor-lot" || o.collection === "landscape";
  const weather = outdoor ? (o.weather ?? sc.weather ?? null) : null;
  if (outdoor && !weather) throw new Error("choose sun or overcast for an outdoor environment");
  const reviewIds = new Set((sc.analysis.choice?.review ?? []).map((r) => r.photoId)), hard = new Set((sc.analysis.choice?.excluded ?? []).map((r) => r.photoId));
  const include = (o.include ?? []).filter((p) => reviewIds.has(p) && !hard.has(p));
  const photos = sc.photo_ids.filter((p) => (sc.analysis.choice?.usable ?? []).includes(p) || include.includes(p));
  if (!photos.length) throw new Error("no photo left to render in this gallery");
  const corrected = sc.collection !== o.collection || sc.variant !== o.variant || (outdoor && sc.weather !== weather);
  const light = card.room ? (o.light ?? (sc.analysis.choice as { preview?: { light: LightKey } } | undefined)?.preview?.light ?? "mall") : null;
  const confirmation = { suggested: { collection: sc.collection, variant: sc.variant, weather: sc.weather, wasFlagged: sc.status === "flagged" }, confirmed: { collection: o.collection, variant: o.variant, weather, light },
    corrected, included: include, notIncluded: [...reviewIds].filter((p) => !include.includes(p)), photos, by: o.by, seconds: o.seconds ?? null, note: o.note ?? null, at: new Date().toISOString() };
  await db.query(`UPDATE scenes SET collection = $2, variant = $3, weather = $4, card = $5, prompt = $6, seed = $7, status = 'locked', analysis = analysis || jsonb_build_object('confirmation', $8::jsonb), updated_at = now() WHERE id = $1`,
    [o.sceneId, o.collection, o.variant, weather, JSON.stringify(card), scenePrompt(o.collection as CollectionKey, o.variant, weather, light), sceneSeed(o.collection, o.variant), JSON.stringify(confirmation)]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'scene.confirmed', $2, $3)", [o.by, o.sceneId, JSON.stringify(confirmation)]);
  return confirmation;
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
    // the verdict uses the walls only: the floor measurement was dominated by each car's own shadow (Stage 3a)
    const worst = r.wallDE ?? 0;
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
