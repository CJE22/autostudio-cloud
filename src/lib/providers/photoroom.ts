// Photoroom API client (official endpoints). Phase 2 policy: SANDBOX ONLY - a production key is refused here,
// so no paid call can happen even if the spending limit were raised.
import { photoroomIsSandbox, secret } from "@/lib/env";

export const SEGMENT_URL = "https://sdk.photoroom.com/v1/segment";
export const EDIT_URL = "https://image-api.photoroom.com/v2/edit";

/** End-to-end tests only: a local stand-in server. Accepted only on 127.0.0.1, so photos can never be redirected
 *  anywhere else through this setting. */
function testBase(): string | null {
  const b = process.env.AUTOSTUDIO_TEST_PHOTOROOM_URL?.trim();
  return b && /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : null;
}
const segmentUrl = () => (testBase() ? `${testBase()}/v1/segment` : SEGMENT_URL);
const editUrl = () => (testBase() ? `${testBase()}/v2/edit` : EDIT_URL);

export class PhotoroomError extends Error {
  constructor(message: string, public status?: number, public retryable = false) { super(message); this.name = "PhotoroomError"; }
}

function key(): string {
  const k = secret("PHOTOROOM_API_KEY");
  if (!k) throw new PhotoroomError("PHOTOROOM_API_KEY is not set.");
  if (!photoroomIsSandbox()) throw new PhotoroomError("Only a Photoroom SANDBOX key (sandbox_…) is allowed in this phase. Paid usage is not activated.");
  return k;
}

async function post(f: typeof fetch, url: string, form: FormData, headers: Record<string, string> = {}): Promise<Response> {
  let res: Response;
  try {
    res = await f(url, { method: "POST", headers: { "x-api-key": key(), ...headers }, body: form, signal: AbortSignal.timeout(180_000) });
  } catch (e) {
    throw new PhotoroomError(`Could not reach Photoroom: ${e instanceof Error ? e.message : String(e)}`, undefined, true);
  }
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.text()).slice(0, 300); } catch { /* ignore */ }
    // 429 and 5xx are worth retrying later; 4xx (bad key, bad image, quota) are not
    throw new PhotoroomError(`Photoroom answered HTTP ${res.status}${detail ? `: ${detail}` : ""}`, res.status, res.status === 429 || res.status >= 500);
  }
  return res;
}

/** Vehicle mask only (grayscale PNG). Photoroom's own docs: the mask skips the edge matting applied to cutouts. */
export async function segmentMask(f: typeof fetch, image: Buffer, filename: string): Promise<{ png: Buffer; uncertainty: number | null }> {
  const form = new FormData();
  form.append("image_file", new Blob([new Uint8Array(image)]), filename);
  form.append("channels", "alpha");
  form.append("format", "png");
  form.append("size", "full");
  const res = await post(f, segmentUrl(), form);
  const u = res.headers.get("x-uncertainty-score");
  return { png: Buffer.from(await res.arrayBuffer()), uncertainty: u === null ? null : Number(u) };
}

/** Photoroom's own compositing for comparison: our studio as a static background + Photoroom AI soft shadow.
 *  No relight, no beautify, no upscale, no expand, no AI background - only the shadow is generated, on the floor. */
export async function editWithAiShadow(f: typeof fetch, image: Buffer, filename: string, background: Buffer): Promise<Buffer> {
  const form = new FormData();
  form.append("imageFile", new Blob([new Uint8Array(image)]), filename);
  form.append("background.imageFile", new Blob([new Uint8Array(background)]), "studio.jpg");
  form.append("removeBackground", "true");
  form.append("outputSize", "originalImage");
  form.append("referenceBox", "originalImage");
  form.append("padding", "0");
  form.append("shadow.mode", "ai.soft");
  form.append("export.format", "png");
  const res = await post(f, editUrl(), form);
  return Buffer.from(await res.arrayBuffer());
}

/** Padded canvas for a photo: the photo in the middle with 12% room on every side for the shadow, never more than
 *  4999 px (Photoroom's output limit). Large photos are therefore scaled down INSIDE Photoroom's output only; AutoStudio
 *  takes every vehicle pixel from the full-resolution original and only uses Photoroom's outline and shadow. */
export function paddedGeometry(w: number, h: number, p = 0.12): { padding: number; outW: number; outH: number; scale: number } {
  const scale = Math.min(1, 4999 / (Math.max(w, h) / (1 - 2 * p)));
  return { padding: p, scale, outW: Math.floor((w * scale) / (1 - 2 * p)), outH: Math.floor((h * scale) / (1 - 2 * p)) };
}

/** v5.2: when the padded canvas would exceed 4999 px, Photoroom receives a copy scaled down by the same factor (the
 *  photo then sits at 1:1 in the output). Sending the full-size photo with a smaller output let Photoroom place it
 *  differently from the documented geometry (Camry XSE 5258 px: misplaced outline). Only Photoroom's copy is scaled;
 *  the original is never changed and every vehicle pixel still comes from it. */
export async function forPadded(image: Buffer, dims: { width: number; height: number }): Promise<Buffer> {
  const g = paddedGeometry(dims.width, dims.height);
  if (g.scale >= 0.999) return image;
  const sharp = (await import("sharp")).default;
  return sharp(image).rotate().resize(Math.round(dims.width * g.scale), Math.round(dims.height * g.scale), { kernel: "lanczos3" }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
}

// ------------------------------------------------------------------------------------------- shadow styles
/** Photoroom's documented AI-shadow controls (new model, header pr-ai-shadows-model-version: 2026-04-15):
 *  softnessOverride 0-1, intensityOverride 0-1, spreadOverride short|medium|long|0-90, directionOverride
 *  behind|...|0-360, subjectPoseOverride flatlay|upright|0-90. Unset values are chosen by Photoroom.
 *  We use Photoroom's shadow as is; these presets only choose its documented settings. */
export const SHADOW_STYLES: Record<string, { label: string; fields: Record<string, string> }> = {
  auto: { label: "Photoroom automatic (no overrides)", fields: {} },
  soft_studio: { label: "Soft studio: soft edges, medium strength, short, light from above-front", fields: {
    "shadow.softnessOverride": "0.85", "shadow.intensityOverride": "0.45", "shadow.spreadOverride": "short",
    "shadow.directionOverride": "behind", "shadow.subjectPoseOverride": "upright" } },
  soft_light: { label: "Soft light: very soft, faint, short", fields: {
    "shadow.softnessOverride": "0.9", "shadow.intensityOverride": "0.3", "shadow.spreadOverride": "short",
    "shadow.directionOverride": "behind", "shadow.subjectPoseOverride": "upright" } },
  medium_studio: { label: "Medium studio: soft, medium strength, medium length", fields: {
    "shadow.softnessOverride": "0.7", "shadow.intensityOverride": "0.55", "shadow.spreadOverride": "medium",
    "shadow.directionOverride": "behind", "shadow.subjectPoseOverride": "upright" } },
  contact: { label: "Contact: tight, darker shadow under the vehicle only", fields: {
    "shadow.softnessOverride": "0.55", "shadow.intensityOverride": "0.7", "shadow.spreadOverride": "5",
    "shadow.directionOverride": "behind", "shadow.subjectPoseOverride": "upright" } },
};
const SHADOW_FIELD_RULES: Record<string, RegExp> = {
  "shadow.softnessOverride": /^(0(\.\d+)?|1(\.0+)?)$/, "shadow.intensityOverride": /^(0(\.\d+)?|1(\.0+)?)$/,
  "shadow.spreadOverride": /^(short|medium|long|[0-9]|[1-8][0-9]|90)$/,
  "shadow.directionOverride": /^(behind|behindLeft|left|frontLeft|front|frontRight|right|behindRight|[0-9]{1,3})$/,
  "shadow.subjectPoseOverride": /^(flatlay|upright|[0-9]|[1-8][0-9]|90)$/,
};
export function shadowFields(style: string): Record<string, string> {
  const s = SHADOW_STYLES[style];
  if (!s) throw new PhotoroomError(`Unknown shadow style "${style}".`);
  for (const [k, v] of Object.entries(s.fields)) if (!SHADOW_FIELD_RULES[k]?.test(v)) throw new PhotoroomError(`Invalid shadow setting ${k}=${v}.`);
  return { "shadow.mode": "ai.auto-with-overrides", ...s.fields };
}
export function shadowFieldValid(k: string, v: string): boolean { return !!SHADOW_FIELD_RULES[k]?.test(v); }

/** SANDBOX shadow-style test: background removal + Photoroom AI shadow (new model with the style's settings) on a flat
 *  studio gray, the photo at 1:1 on a padded canvas so the shadow is not cut off. Watermarked, free, comparison only. */
export async function editShadowStyle(f: typeof fetch, image: Buffer, filename: string, style: string, dims: { width: number; height: number }): Promise<Buffer> {
  const g = paddedGeometry(dims.width, dims.height);
  const form = new FormData();
  form.append("imageFile", new Blob([new Uint8Array(await forPadded(image, dims))]), filename);
  const fields: Record<string, string> = { removeBackground: "true", referenceBox: "originalImage", padding: g.padding.toFixed(3),
    outputSize: `${g.outW}x${g.outH}`, "background.color": "EEEEEE",
    "export.format": "png", ...shadowFields(style) };
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await post(f, editUrl(), form, { "pr-ai-shadows-model-version": "2026-04-15", "pr-hd-background-removal": "auto" });
  return Buffer.from(await res.arrayBuffer());
}

// ------------------------------------------------------------------------------------------- AI environments
/** Photoroom AI Backgrounds presets (documented: background.prompt, background.seed, header pr-ai-background-model-version).
 *  The vehicle stays where it is in the photo (referenceBox=originalImage, padded canvas); AutoStudio then copies every
 *  vehicle pixel back from the original. A fixed seed keeps a vehicle's photos in the same environment. */
export const ENVIRONMENTS: Record<string, { label: string; prompt: string; seed: number }> = {
  photo_booth: { label: "Dealership photo booth (light gray)", seed: 117879368,
    prompt: "A professional automotive photography booth: seamless curved light gray wall with a subtle plaster texture, smooth light gray concrete floor, soft even studio lighting from above, clean and empty, photorealistic" },
  round_booth_tile: { label: "Round booth, tiled floor", seed: 55994449,
    prompt: "A round car dealership photo booth with curved white walls and a gray and white checkered tile floor, bright even lighting, clean and empty, photorealistic" },
  modern_studio: { label: "Modern white studio", seed: 48672244,
    prompt: "A modern minimalist white photo studio cyclorama with a smooth floor and soft overhead lighting, clean and empty, photorealistic" },
  luxury_showroom: { label: "Luxury showroom", seed: 65080068,
    prompt: "The interior of an upscale luxury car dealership showroom with a polished light stone floor, floor-to-ceiling glass windows and warm architectural lighting, empty, photorealistic" },
  outdoor_lot: { label: "Outdoor dealership, overcast", seed: 117879368,
    prompt: "A clean modern car dealership forecourt on an overcast day, smooth dark asphalt, soft diffuse daylight, a modern glass dealership building softly out of focus in the background, empty, photorealistic" },
  outdoor_scenic: { label: "Scenic outdoor, golden hour", seed: 55994449,
    prompt: "An empty scenic road overlook with smooth asphalt and mountains in the distance at golden hour, soft warm light, photorealistic" },
};

/** SANDBOX padded request: HD background removal + Photoroom AI shadow (chosen style), photo at 1:1 on a larger canvas.
 *  background: none (transparent PNG), a flat colour, or an AI environment preset. Watermarked, free, test only. */
export async function sandboxPadded(f: typeof fetch, image: Buffer, filename: string, dims: { width: number; height: number },
  o: { shadowStyle: string; color?: string; environment?: string }): Promise<{ png: Buffer; padding: number; uncertainty: number | null }> {
  const g = paddedGeometry(dims.width, dims.height), p = g.padding;
  const form = new FormData();
  form.append("imageFile", new Blob([new Uint8Array(await forPadded(image, dims))]), filename);
  // generated environments: a canvas at least 4:3 tall, so the studio framing never runs past the generated image
  // (Photoroom centres the photo in it; the placement maths finds it the same way). Within the 4999 px limit.
  let outW = g.outW, outH = g.outH;
  if (o.environment && outH < Math.round(outW * 0.75)) { outH = Math.min(4999, Math.round(outW * 0.75)); }
  const fields: Record<string, string> = { removeBackground: "true", referenceBox: "originalImage", padding: p.toFixed(3),
    outputSize: `${outW}x${outH}`, "export.format": "png", ...shadowFields(o.shadowStyle) };
  const headers: Record<string, string> = { "pr-ai-shadows-model-version": "2026-04-15", "pr-hd-background-removal": "auto" };
  if (o.color) fields["background.color"] = o.color;
  if (o.environment) {
    const e = ENVIRONMENTS[o.environment];
    if (!e) throw new PhotoroomError(`Unknown environment "${o.environment}".`);
    fields["background.prompt"] = e.prompt; fields["background.seed"] = String(e.seed);
    headers["pr-ai-background-model-version"] = "background-studio-beta-2025-03-17";
  }
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await post(f, editUrl(), form, headers);
  // Photoroom's own cutout confidence (0 confident ... 1 unsure, -1 unavailable), when the edit endpoint sends it
  const u = res.headers.get("x-uncertainty-score");
  return { png: Buffer.from(await res.arrayBuffer()), padding: p, uncertainty: u === null || u === "" ? null : Number(u) };
}

/** Research (SANDBOX, free, watermarked): Photoroom's own AI background for one photo, guided by one of our approved
 *  environment images, on the photo's own frame (no crop, no padding, no relight, no other operation). Used only to
 *  compare Photoroom's native perspective/lighting matching with our local renderer; never delivered. */
export async function sandboxGuidedBackground(f: typeof fetch, image: Buffer, filename: string, dims: { width: number; height: number },
  guidance: Buffer | null, o: { prompt: string; seed: number; scale: number; expand?: "auto" | "never"; model?: string }): Promise<Buffer> {
  const sc = Math.min(1, 4999 / Math.max(dims.width, dims.height));
  const form = new FormData();
  form.append("imageFile", new Blob([new Uint8Array(image)]), filename);
  if (guidance && o.scale > 0) form.append("background.guidance.imageFile", new Blob([new Uint8Array(guidance)]), "guidance.png");
  const fields: Record<string, string> = { removeBackground: "true", referenceBox: "originalImage", padding: "0",
    outputSize: `${Math.floor(dims.width * sc)}x${Math.floor(dims.height * sc)}`, "export.format": "png",
    "background.prompt": o.prompt, "background.seed": String(o.seed) };
  if (guidance && o.scale > 0) fields["background.guidance.scale"] = String(o.scale);
  if (o.expand !== "auto") fields["background.expandPrompt.mode"] = "ai.never";
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await post(f, editUrl(), form, { "pr-ai-background-model-version": o.model ?? "background-studio-beta-2025-03-17", "pr-hd-background-removal": "auto" });
  return Buffer.from(await res.arrayBuffer());
}

// ------------------------------------------------------------------------------------------- interiors
/** What the interior outline keeps (Photoroom text-guided segmentation, documented as a preview feature: singular
 *  forms, comma-separated). Everything belonging to the vehicle is listed; the scenery seen through the glass is the
 *  negative prompt. Used ONLY as one of two outlines: AutoStudio replaces a pixel only where both agree. */
export const INTERIOR_KEEP_PROMPT = "car interior, dashboard, steering wheel, seat, seat belt, door panel, door frame, window frame, pillar, headliner, rearview mirror, sun visor, center console, gear shifter, screen, instrument cluster, air vent, trunk, cargo cover, car body";
export const INTERIOR_NEGATIVE_PROMPT = "outdoor scenery, building, sky, tree, parking lot, street, person, wall, floor, showroom";

/** SANDBOX interior outline: background removal guided by the prompts above, on the photo's own frame (no crop, no
 *  shadow, no background, no relight, no other AI operation). Returns a transparent PNG; its alpha is the vehicle
 *  outline. Large photos are scaled inside Photoroom's output only (max 4999 px); the original is never changed. */
/** Reflection test (research): the same text-guided segmentation, told to keep only reflections and glare on the glass.
 *  The result is a mask of what Photoroom considers a reflection; it says nothing about whether the reflection can be
 *  separated from the scenery behind it (that is tested locally afterwards). */
export const REFLECTION_KEEP_PROMPT = "reflection on the windshield glass, reflection of the dashboard in the window, glare, light reflection on car window";
export const REFLECTION_NEGATIVE_PROMPT = "dashboard, steering wheel, seat, door panel, pillar, headliner, rearview mirror, building, tree, sky, person, parking lot, street, showroom";

/** Crowded-lot research: text-guided segmentation told to keep only the main vehicle (described by its colour and
 *  body type) and to drop neighbouring vehicles, people and poles. Used as evidence to find large foreign regions in
 *  the normal outline; thin parts (antennas, mirrors) are never removed on this evidence alone. */
export function primaryVehicleOutline(f: typeof fetch, image: Buffer, filename: string, dims: { width: number; height: number }, description: string): Promise<Buffer> {
  return interiorOutline(f, image, filename, dims, {
    prompt: `the ${description} in the foreground, including its mirrors, antenna, roof rails, wheels and all its parts`,
    negativePrompt: "other cars, cars behind it, parked vehicles in the background, people, poles, signs, wheel stoppers, cones, buildings",
  });
}

export function reflectionOutline(f: typeof fetch, image: Buffer, filename: string, dims: { width: number; height: number }): Promise<Buffer> {
  return interiorOutline(f, image, filename, dims, { prompt: REFLECTION_KEEP_PROMPT, negativePrompt: REFLECTION_NEGATIVE_PROMPT });
}

export async function interiorOutline(f: typeof fetch, image: Buffer, filename: string, dims: { width: number; height: number },
  prompts: { prompt: string; negativePrompt: string } = { prompt: INTERIOR_KEEP_PROMPT, negativePrompt: INTERIOR_NEGATIVE_PROMPT }): Promise<Buffer> {
  const scale = Math.min(1, 4999 / Math.max(dims.width, dims.height));
  const form = new FormData();
  form.append("imageFile", new Blob([new Uint8Array(image)]), filename);
  const fields: Record<string, string> = { removeBackground: "true", referenceBox: "originalImage", padding: "0",
    outputSize: `${Math.floor(dims.width * scale)}x${Math.floor(dims.height * scale)}`, "export.format": "png",
    "segmentation.prompt": prompts.prompt, "segmentation.negativePrompt": prompts.negativePrompt };
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await post(f, editUrl(), form);
  return Buffer.from(await res.arrayBuffer());
}

/** SANDBOX (free, watermarked) preview of an empty environment image from one of our fixed prompts. No photo is sent. */
export async function sandboxImageFromPrompt(f: typeof fetch, prompt: string, seed: number): Promise<Buffer> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ removeBackground: "false", "imageFromPrompt.prompt": prompt, "imageFromPrompt.seed": String(seed), "imageFromPrompt.size": "LANDSCAPE_4_3", "export.format": "png" })) form.append(k, v);
  const res = await post(f, editUrl(), form);
  return Buffer.from(await res.arrayBuffer());
}
