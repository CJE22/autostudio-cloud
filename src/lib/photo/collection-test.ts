// One render of the representative collection test: Photoroom's FREE sandbox (watermarked) generates the collection's
// room around the photo's own vehicle. The result is stored as a test version (never deliverable, never approved for
// delivery) with its exact settings, the processing time and local technical indicators. Technical indicators only
// help you review; they never decide that a photo is acceptable.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Db } from "@/lib/db";
import { PermanentError } from "@/lib/jobs/errors";
import { abs, DIRS, rel } from "@/lib/photo/storage";
import { COLLECTION, collectionPrompt, PROMPT_REVISION, TEST_PLAN, type TestItem } from "@/lib/photo/collections";

export const TEST_PROVIDER = "collection-test";

/** How much of the vehicle changed between the original and the result, inside the locally computed vehicle outline
 *  (shrunk 1% so edges do not count), excluding the floor strip under the car. */
export async function preservation(originalPath: string, resultPng: Buffer, photoId: string): Promise<{ changedShare: number; meanDiff: number; outline: string } | null> {
  const outlines = ["rfdetr-seg-medium", "birefnet-general-lite", "isnet-general-use"].map((m) => [m, path.join(DIRS.masks(), photoId, `${m}.png`)] as const).filter(([, f]) => fs.existsSync(f));
  if (!outlines.length) return null;
  const [name, file] = outlines[0];
  const res = sharp(resultPng).removeAlpha(); const meta = await res.metadata();
  const W = Math.min(1600, meta.width ?? 0), H = Math.round(((meta.height ?? 0) * W) / Math.max(1, meta.width ?? 1));
  if (!W || !H) return null;
  const [a, b, m] = await Promise.all([
    res.resize(W, H, { fit: "fill" }).raw().toBuffer(),
    sharp(originalPath, { failOn: "none" }).rotate().removeAlpha().resize(W, H, { fit: "fill" }).raw().toBuffer(),
    sharp(file).greyscale().resize(W, H, { fit: "fill" }).blur(Math.max(1, W / 200)).raw().toBuffer(),
  ]);
  let top = H, bottom = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x += 4) if (m[y * W + x] > 250) { if (y < top) top = y; if (y > bottom) bottom = y; }
  if (bottom <= top) return null;
  const cut = bottom - 0.1 * (bottom - top);
  let n = 0, changed = 0, sum = 0;
  for (let y = top; y < cut; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (m[i] <= 250) continue;
    const d = Math.max(Math.abs(a[i * 3] - b[i * 3]), Math.abs(a[i * 3 + 1] - b[i * 3 + 1]), Math.abs(a[i * 3 + 2] - b[i * 3 + 2]));
    n++; sum += d; if (d > 40) changed++;
  }
  if (!n) return null;
  return { changedShare: changed / n, meanDiff: sum / n, outline: name };
}

/** Photos with more than one vehicle are stopped before any render: your "two vehicles" tag, or a second vehicle found
 *  in the photo's outline checks. Returns the reason, or null when the photo may be rendered. */
export async function vehicleGuard(db: Db, photoId: string): Promise<string | null> {
  const p = (await db.query<{ tags: string[] }>("SELECT tags FROM photos WHERE id = $1", [photoId]))[0];
  if (!p) return "photo not found";
  if (p.tags.some((t) => /^(two|multiple) vehicles$/i.test(t))) return "more than one vehicle (tagged)";
  const v = await db.query<{ checks: { flags?: { code?: string }[] } }>(
    "SELECT checks FROM photo_versions WHERE photo_id = $1 AND checks->'flags' @> '[{\"code\":\"second_vehicle\"}]'::jsonb LIMIT 1", [photoId]);
  if (v.length) return "a second vehicle was found in the photo's outline";
  return null;
}

export function testItem(id: string): TestItem {
  const t = TEST_PLAN.find((x) => x.id === id); if (!t) throw new PermanentError(`Unknown test ${id}.`); return t;
}

type Render = (image: Buffer, filename: string, dims: { width: number; height: number }, o: { prompt: string; seed: number }) => Promise<Buffer>;

/** Runs one test render (the caller has already checked the sandbox allowance and records usage). */
export async function runCollectionTest(db: Db, testId: string, render: Render, billing: "sandbox" | "paid" = "sandbox") {
  const t = testItem(testId);
  const done = await db.query("SELECT id FROM photo_versions WHERE photo_id = $1 AND provider = $2 AND params->>'testId' = $3", [t.photoId, TEST_PROVIDER, t.id]);
  if (done.length) return { reused: true, versionId: done[0] };
  const p = (await db.query<{ original_path: string; original_name: string; width: number; height: number }>(
    "SELECT original_path, original_name, width, height FROM photos WHERE id = $1", [t.photoId]))[0];
  if (!p) throw new PermanentError("Photo not found.");
  const stop = await vehicleGuard(db, t.photoId);
  if (stop) throw new PermanentError(`Not rendered: ${stop}. Nothing was sent.`);
  const c = COLLECTION[t.collection];
  const prompt = collectionPrompt(t.collection, t.variant, t.wording, t.weather);
  // the same photo with the same prompt and seed was already rendered by another test: reuse it (no new call)
  const same = (await db.query<{ id: string; path: string; params: Record<string, unknown>; checks: Record<string, unknown> }>(
    "SELECT id, path, params, checks FROM photo_versions WHERE photo_id = $1 AND provider = $2 AND params->>'prompt' = $3 AND (params->>'seed')::bigint = $4 ORDER BY created_at LIMIT 1",
    [t.photoId, TEST_PROVIDER, prompt, c.seed]))[0];
  if (same) {
    const params = { ...same.params, testId: t.id, stage: t.stage, purpose: t.purpose, expect: t.expect ?? null, reusedFrom: same.params.testId, billing: "reused", credits: 0, ms: same.params.ms };
    const v = await db.query<{ id: string }>("INSERT INTO photo_versions (photo_id, kind, provider, path, sandbox, params, checks) VALUES ($1, 'composite', $2, $3, true, $4, $5) RETURNING id",
      [t.photoId, TEST_PROVIDER, same.path, JSON.stringify(params), JSON.stringify(same.checks)]);
    await postChecks(db, v[0].id);
    return { versionId: v[0].id, reusedFrom: same.params.testId, ms: 0 };
  }
  const t0 = Date.now();
  const png = await render(fs.readFileSync(abs(p.original_path)), p.original_name, { width: Number(p.width), height: Number(p.height) }, { prompt, seed: c.seed });
  const ms = Date.now() - t0;
  const dir = path.join(DIRS.results(), t.photoId, `collection-${t.id}`);
  fs.mkdirSync(dir, { recursive: true });
  const pngFile = path.join(dir, "result.png"), jpgFile = path.join(dir, "result.jpg");
  fs.writeFileSync(pngFile, png);
  await sharp(png).flatten({ background: "#ffffff" }).jpeg({ quality: 93, chromaSubsampling: "4:4:4" }).toFile(jpgFile);
  const pres = await preservation(abs(p.original_path), png, t.photoId).catch(() => null);
  const flags = [billing === "paid"
    ? { code: "paid_test", severity: "info", label: "Paid test render (no watermark): test only, never deliverable" }
    : { code: "sandbox_watermark", severity: "info", label: "Free sandbox test (watermarked): never deliverable" }];
  if (pres && (pres.meanDiff > 3 || pres.changedShare > 0.01)) flags.push({ code: "vehicle_changed_indicator", severity: "warning", label: `Vehicle pixels differ from the original (${(pres.changedShare * 100).toFixed(1)}% changed, mean ${pres.meanDiff.toFixed(1)}/255): check by eye` });
  const checks = { verdict: "test", flags, preservation: pres, ms, note: "Technical indicators only; visual quality is approved by a person." };
  const params = { testId: t.id, stage: t.stage, collection: t.collection, collectionName: c.name, variant: t.variant, wording: t.wording, weather: t.weather ?? null,
    prompt, promptRevision: PROMPT_REVISION, seed: c.seed, purpose: t.purpose, expect: t.expect ?? null, ms, billing };
  // sandbox = true marks every collection test as test-only (never approved for delivery), including paid test renders;
  // how it was billed is in params.billing and usage_events
  const v = await db.query<{ id: string }>(
    "INSERT INTO photo_versions (photo_id, kind, provider, path, sandbox, params, checks) VALUES ($1, 'composite', $2, $3, true, $4, $5) RETURNING id",
    [t.photoId, TEST_PROVIDER, rel(jpgFile), JSON.stringify(params), JSON.stringify(checks)]);
  await postChecks(db, v[0].id);
  return { versionId: v[0].id, ms, preservation: pres };
}

/** Automatic checks after a render (vehicles or people in the background, objects kept from the original). A failure
 *  of the checks themselves never loses the render: it is noted and the result goes to a person as usual. */
async function postChecks(db: Db, versionId: string) {
  try { const { postRenderChecks } = await import("@/lib/photo/qc"); await postRenderChecks(db, versionId); }
  catch (e) { await db.query("UPDATE photo_versions SET checks = checks || $2::jsonb WHERE id = $1", [versionId, JSON.stringify({ qcError: String(e).slice(0, 300) })]); }
}
