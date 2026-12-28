import { INTERIOR_KEEP_PROMPT, INTERIOR_NEGATIVE_PROMPT } from "@/lib/providers/photoroom";
// Photoroom LIVE key, free-trial testing only. Separate from the sandbox client on purpose:
//  - the key lives in its own setting (PHOTOROOM_LIVE_TRIAL_KEY) and is used by nothing else;
//  - every request is sent exactly once (no retry, ever): a failure stops the batch;
//  - only a fixed list of request fields can be sent, so relighting, beautify, AI backgrounds, expansion, upscaling
//    or any other generative change to the vehicle cannot be requested by mistake.
import { secret } from "@/lib/env";
import { paddedGeometry, shadowFields, shadowFieldValid } from "@/lib/providers/photoroom";

export const LIVE_EDIT_URL = "https://image-api.photoroom.com/v2/edit";
export const LIVE_ACCOUNT_URL = "https://image-api.photoroom.com/v2/account";

function testBase(): string | null {
  const b = process.env.AUTOSTUDIO_TEST_PHOTOROOM_URL?.trim();
  return b && /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : null;
}
const editUrl = () => (testBase() ? `${testBase()}/v2/edit` : LIVE_EDIT_URL);
const accountUrl = () => (testBase() ? `${testBase()}/v2/account` : LIVE_ACCOUNT_URL);
export const LIVE_SEGMENT_URL = "https://sdk.photoroom.com/v1/segment";
const segmentUrl = () => (testBase() ? `${testBase()}/v1/segment` : LIVE_SEGMENT_URL);

export class LiveTrialError extends Error {
  constructor(message: string, public status?: number) { super(message); this.name = "LiveTrialError"; }
}

export type LiveMode = "trial" | "production";
function liveKey(mode: LiveMode = "trial"): string {
  const k = secret(mode === "production" ? "PHOTOROOM_PRODUCTION_KEY" : "PHOTOROOM_LIVE_TRIAL_KEY");
  if (!k) throw new LiveTrialError(mode === "production" ? "No paid production key is saved." : "No live-trial key is saved.");
  if (k.startsWith("sandbox_")) throw new LiveTrialError(`The ${mode === "production" ? "production" : "live-trial"} setting holds a sandbox key.`);
  return k;
}

export interface TrialAccount { plan: string | null; available: number | null; subscription: number | null; raw: Record<string, unknown>; unexpected?: string[] }

/** Reads the account's image balance and plan. Processes no image and uses no credit. */
export async function getAccount(f: typeof fetch, mode: LiveMode = "trial"): Promise<TrialAccount> {
  let res: Response;
  try {
    res = await f(accountUrl(), { headers: { "x-api-key": liveKey(mode) }, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new LiveTrialError(`Could not reach Photoroom: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) throw new LiveTrialError(`Photoroom account check answered HTTP ${res.status}`, res.status);
  const j = (await res.json()) as Record<string, unknown>;
  const images = (j.images ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  // keep only non-sensitive fields for storage/display
  const raw: Record<string, unknown> = { plan: j.plan ?? null, images: { available: images.available ?? null, subscription: images.subscription ?? null } };
  if (j.balance !== undefined) raw.balance = j.balance;
  // anything else in the answer (billing, payment, credit, invoices...) is unexpected and stops a live batch
  const unexpected = [...Object.keys(j).filter((k) => !["plan", "images"].includes(k)),
    ...Object.keys(images).filter((k) => !["available", "subscription"].includes(k)).map((k) => `images.${k}`)];
  if (unexpected.length) raw.unexpectedFields = unexpected;
  return { unexpected, plan: typeof j.plan === "string" ? j.plan : j.plan == null ? null : JSON.stringify(j.plan), available: num(images.available), subscription: num(images.subscription), raw };
}

/** The free-trial account rules. A batch is allowed only if ALL hold; the reasons are shown to you as they are. */
export const TRIAL_MAX_SUBSCRIPTION = 10;
/** Batches for which you authorized the one-off "unknown" plan-name exception (Dec 17, 2026). Any other batch can
 *  never use it, even if the box is ticked. */
export const PADDED_TEST_BATCH_ID = "88176d8f-9f08-4ee0-8ee5-918056ea1ad4";
/** The one-off exception still needs your tick on the approval page of that batch; it is never applied otherwise. */
export const VALIDATION_BATCH_ID = "a4185723-4ee0-4f2d-8ec5-ffdad506b823";
export const UNKNOWN_PLAN_EXCEPTION_BATCHES = new Set(["41b1bcb8-3461-482a-9d4b-bd1c4ad47379", PADDED_TEST_BATCH_ID, VALIDATION_BATCH_ID]);
export function evaluateTrial(a: TrialAccount, callsNeeded: number, opts: { allowUnknownPlan?: boolean } = {}): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (a.raw.balance !== undefined) reasons.push("The account reports a money balance (usage-based billing). Live trial use is refused.");
  if (a.unexpected?.length) reasons.push(`Photoroom's account answer contains unexpected information (${a.unexpected.join(", ")}). Live trial use is refused.`);
  if (!a.plan) reasons.push("Photoroom did not report a plan, so a free plan cannot be confirmed.");
  else if (a.plan === "unknown" && opts.allowUnknownPlan) {
    if (a.subscription !== 10) reasons.push(`Unknown-plan exception: the account must have exactly 10 trial images allocated (Photoroom reports ${a.subscription}).`);
  } else if (!/free|trial/i.test(a.plan)) reasons.push(`Photoroom reports the plan "${a.plan}", which is not identified as a free trial.`);
  if (a.subscription === null) reasons.push("Photoroom did not report the plan size.");
  else if (a.subscription > TRIAL_MAX_SUBSCRIPTION) reasons.push(`The plan includes ${a.subscription} images, more than a free trial (${TRIAL_MAX_SUBSCRIPTION}); this looks like a paid plan.`);
  if (a.available === null) reasons.push("Photoroom did not report the remaining images.");
  else if (a.available < callsNeeded) reasons.push(`Only ${a.available} free image(s) left; this batch needs ${callsNeeded}.`);
  return { ok: reasons.length === 0, reasons };
}

/** The only fields a live-trial request may contain. */
const ALLOWED_FIELDS = new Set([
  "imageFile", "removeBackground", "outputSize", "referenceBox", "padding", "background.color",
  "shadow.mode", "export.format", "segmentation.prompt", "segmentation.negativePrompt",
  "shadow.softnessOverride", "shadow.intensityOverride", "shadow.spreadOverride", "shadow.directionOverride", "shadow.subjectPoseOverride",
]);
const ALLOWED_HEADERS = new Set(["pr-hd-background-removal", "pr-ai-shadows-model-version"]);

export interface LiveEditRequest {
  fields: Record<string, string>;
  image: Buffer; filename: string;
  headers: Record<string, string>;
}

export function assertAllowedRequest(r: Pick<LiveEditRequest, "fields" | "headers">): void {
  for (const k of Object.keys(r.fields)) {
    if (k === "imageFile" || !ALLOWED_FIELDS.has(k)) throw new LiveTrialError(`Field "${k}" is not allowed in live-trial requests.`);
  }
  for (const k of Object.keys(r.headers)) if (!ALLOWED_HEADERS.has(k.toLowerCase())) throw new LiveTrialError(`Header "${k}" is not allowed.`);
  for (const [k, v] of Object.entries(r.fields)) if (k.startsWith("shadow.") && k !== "shadow.mode" && !shadowFieldValid(k, v)) throw new LiveTrialError(`Invalid shadow setting ${k}=${v}.`);
  if (r.fields.removeBackground !== "true") throw new LiveTrialError("Live-trial requests must remove the background only.");
  // segmentation guidance only says what belongs to the vehicle; it generates nothing. Only our fixed interior wording is allowed.
  if (("segmentation.prompt" in r.fields || "segmentation.negativePrompt" in r.fields)
    && (r.fields["segmentation.prompt"] !== INTERIOR_KEEP_PROMPT || r.fields["segmentation.negativePrompt"] !== INTERIOR_NEGATIVE_PROMPT || "background.color" in r.fields || "shadow.mode" in r.fields))
    throw new LiveTrialError("Only the fixed interior outline request is allowed with segmentation guidance.");
}

/** Interior outline request: background removal guided by the fixed interior wording, on the photo's own frame. */
export function interiorOutlineRequest(dims: { width: number; height: number }): Pick<LiveEditRequest, "fields" | "headers"> {
  const scale = Math.min(1, 4999 / Math.max(dims.width, dims.height));
  return { headers: {}, fields: { removeBackground: "true", referenceBox: "originalImage", padding: "0",
    outputSize: `${Math.floor(dims.width * scale)}x${Math.floor(dims.height * scale)}`, "export.format": "png",
    "segmentation.prompt": INTERIOR_KEEP_PROMPT, "segmentation.negativePrompt": INTERIOR_NEGATIVE_PROMPT } };
}

/** One paid outline (alpha mask) from the remove-background endpoint, sent exactly once. */
export async function liveSegment(f: typeof fetch, image: Buffer, filename: string, mode: LiveMode): Promise<{ png: Buffer; uncertainty: number | null }> {
  const form = new FormData();
  form.append("image_file", new Blob([new Uint8Array(image)]), filename);
  for (const [k, v] of Object.entries({ channels: "alpha", format: "png", size: "full" })) form.append(k, v);
  let res: Response;
  try { res = await f(segmentUrl(), { method: "POST", headers: { "x-api-key": liveKey(mode) }, body: form, signal: AbortSignal.timeout(240_000) }); }
  catch (e) { throw new LiveTrialError(`No answer from Photoroom (${e instanceof Error ? e.message : String(e)}). Not retried: the call may or may not have used a credit.`); }
  if (!res.ok) { let d = ""; try { d = (await res.text()).slice(0, 300); } catch { /* ignore */ } throw new LiveTrialError(`Photoroom answered HTTP ${res.status}${d ? `: ${d}` : ""}. Not retried.`, res.status); }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new LiveTrialError("Unexpected answer from Photoroom (not a PNG). Not retried.");
  const u = res.headers.get("x-uncertainty-score");
  return { png: buf, uncertainty: u === null ? null : Number(u) };
}

/** One live call, sent exactly once. Any failure is final (the caller stops the batch). */
export async function liveEdit(f: typeof fetch, r: LiveEditRequest, mode: LiveMode = "trial"): Promise<{ png: Buffer; headers: Record<string, string> }> {
  assertAllowedRequest(r);
  const form = new FormData();
  form.append("imageFile", new Blob([new Uint8Array(r.image)]), r.filename);
  for (const [k, v] of Object.entries(r.fields)) form.append(k, v);
  let res: Response;
  try {
    res = await f(editUrl(), { method: "POST", headers: { "x-api-key": liveKey(mode), ...r.headers }, body: form, signal: AbortSignal.timeout(240_000) });
  } catch (e) {
    throw new LiveTrialError(`No answer from Photoroom (${e instanceof Error ? e.message : String(e)}). Not retried: the call may or may not have used a credit.`);
  }
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.text()).slice(0, 300); } catch { /* ignore */ }
    throw new LiveTrialError(`Photoroom answered HTTP ${res.status}${detail ? `: ${detail}` : ""}. Not retried.`, res.status);
  }
  const ct = res.headers.get("content-type") ?? "";
  const buf = Buffer.from(await res.arrayBuffer());
  if (!/^image\/png/.test(ct) || buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new LiveTrialError(`Unexpected answer from Photoroom (${ct || "no content type"}, ${buf.length} bytes). Not retried.`);
  const keep: Record<string, string> = {};
  res.headers.forEach((v, k) => { if (k.startsWith("pr-") || k === "x-uncertainty-score") keep[k] = v.slice(0, 200); });
  return { png: buf, headers: keep };
}

/** Live-trial steps. Same geometry as the original (referenceBox=originalImage) so every vehicle pixel can be compared
 *  one to one. Only background removal + AI shadow (+ a flat colour or padding) is ever requested.
 *   hd_shadow_transparent: HD cutout + AI shadow on a transparent background, same size as the photo
 *   native_studio:         the same on a flat light-gray studio (#EEEEEE) - Photoroom's own result, our benchmark
 *   hd_shadow_padded:      HD cutout + AI shadow, transparent, on a LARGER canvas (the photo at 1:1 in the middle,
 *                          Photoroom padding around it) so the shadow is not cut off at the photo's edge */
export const STUDIO_GRAY = "EEEEEE";
export type TrialStep = "hd_shadow_transparent" | "native_studio" | "hd_shadow_padded";
export const TEST_TYPES: Record<string, TrialStep[]> = {
  compare: ["hd_shadow_transparent", "native_studio"],
  padded: ["hd_shadow_padded"],
};
export function stepRequest(step: TrialStep, photo: { width: number; height: number }, shadowStyle = "auto"): { fields: Record<string, string>; headers: Record<string, string> } {
  const common: Record<string, string> = { removeBackground: "true", outputSize: "originalImage", referenceBox: "originalImage", padding: "0",
    "export.format": "png", ...shadowFields(shadowStyle) };
  const headers = { "pr-hd-background-removal": "auto", "pr-ai-shadows-model-version": "2026-04-15" };
  if (step === "native_studio") return { fields: { ...common, "background.color": STUDIO_GRAY }, headers };
  if (step === "hd_shadow_padded") {
    const g = paddedGeometry(photo.width, photo.height);
    return { fields: { ...common, padding: String(g.padding), outputSize: `${g.outW}x${g.outH}` }, headers };
  }
  return { fields: { ...common }, headers };
}

/** PAID: one empty environment image from one of AutoStudio's fixed prompts (no photo is sent). Exactly once. */
export async function liveImageFromPrompt(f: typeof fetch, prompt: string, seed: number, allowed: string[]): Promise<Buffer> {
  if (!allowed.includes(prompt)) throw new LiveTrialError("Only AutoStudio's fixed environment prompts may be sent.");
  const form = new FormData();
  for (const [k, v] of Object.entries({ removeBackground: "false", "imageFromPrompt.prompt": prompt, "imageFromPrompt.seed": String(seed), "imageFromPrompt.size": "LANDSCAPE_4_3", "export.format": "png" })) form.append(k, v);
  let res: Response;
  try { res = await f(editUrl(), { method: "POST", headers: { "x-api-key": liveKey("production") }, body: form, signal: AbortSignal.timeout(240_000) }); }
  catch (e) { throw new LiveTrialError(`No answer from Photoroom (${e instanceof Error ? e.message : String(e)}). Not retried: the call may or may not have used a credit.`); }
  if (!res.ok) { let d = ""; try { d = (await res.text()).slice(0, 300); } catch { /* ignore */ } throw new LiveTrialError(`Photoroom answered HTTP ${res.status}${d ? `: ${d}` : ""}. Not retried.`, res.status); }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new LiveTrialError("Unexpected answer from Photoroom (not a PNG). Not retried.");
  return buf;
}

/** PAID research, only for the experiment you authorized (Dec 27, 2026: five calls): exactly the request the free
 *  sandbox experiment sends (photoroom.ts sandboxGuidedBackground), with your production key, sent once. AI background
 *  around the photo's own vehicle; the vehicle itself is checked and re-pasted from the original before any use. */
export async function liveGuidedBackground(f: typeof fetch, image: Buffer, filename: string, dims: { width: number; height: number },
  guidance: Buffer | null, o: { prompt: string; seed: number; scale: number; expand?: "auto" | "never"; model?: string }): Promise<{ png: Buffer; headers: Record<string, string> }> {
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
  let res: Response;
  try {
    res = await f(editUrl(), { method: "POST", headers: { "x-api-key": liveKey("production"), "pr-ai-background-model-version": o.model ?? "background-studio-beta-2025-03-17", "pr-hd-background-removal": "auto" },
      body: form, signal: AbortSignal.timeout(240_000) });
  } catch (e) {
    throw new LiveTrialError(`No answer from Photoroom (${e instanceof Error ? e.message : String(e)}). Not retried: the call may or may not have used a credit.`);
  }
  if (!res.ok) { let d = ""; try { d = (await res.text()).slice(0, 300); } catch { /* ignore */ } throw new LiveTrialError(`Photoroom answered status ${res.status}${d ? `: ${d}` : ""}. Not retried.`, res.status); }
  const ct = res.headers.get("content-type") ?? "";
  const buf = Buffer.from(await res.arrayBuffer());
  if (!/^image\/png/.test(ct) || buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new LiveTrialError(`Unexpected answer from Photoroom (${ct || "no content type"}, ${buf.length} bytes). Not retried.`);
  const keep: Record<string, string> = {};
  res.headers.forEach((v, k) => { if (k.startsWith("pr-") || k === "x-uncertainty-score") keep[k] = v.slice(0, 200); });
  return { png: buf, headers: keep };
}
