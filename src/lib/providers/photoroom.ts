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

async function post(f: typeof fetch, url: string, form: FormData): Promise<Response> {
  let res: Response;
  try {
    res = await f(url, { method: "POST", headers: { "x-api-key": key() }, body: form, signal: AbortSignal.timeout(180_000) });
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
