// Adding photos to the library (uploads and the read-only copy of test photos from the original AutoStudio).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { Db } from "@/lib/db";
import { saveOriginal, sha256 } from "@/lib/photo/storage";

export const BASES = ["own_photos", "dealer_written_permission", "dealer_provided_folder", "test_image"] as const;
export type Basis = (typeof BASES)[number];
const MAX_BYTES = 50 * 1024 * 1024;

export async function addPhoto(db: Db, p: { buf: Buffer; name: string; basis: Basis; tags?: string[]; attribution?: string | null;
  legacyId?: number | null; clientId?: string | null; source?: Record<string, unknown> | null; shotType?: string }): Promise<{ id: string; created: boolean }> {
  if (!BASES.includes(p.basis)) throw new Error("Choose how this photo is authorized.");
  if (p.buf.length > MAX_BYTES) throw new Error(`${p.name}: larger than 50 MB.`);
  let meta;
  try { meta = await sharp(p.buf).metadata(); } catch { throw new Error(`${p.name}: not a readable image.`); }
  if (!meta.format || !["jpeg", "png", "webp", "heif", "tiff"].includes(meta.format)) throw new Error(`${p.name}: unsupported format ${meta.format}.`);
  const sha = sha256(p.buf);
  const dup = await db.query<{ id: string }>("SELECT id FROM photos WHERE sha256 = $1 AND client_id IS NOT DISTINCT FROM $2", [sha, p.clientId ?? null]);
  if (dup.length) {
    if (p.source) await db.query("UPDATE photos SET source = COALESCE(source, $2), tags = (SELECT array(SELECT DISTINCT unnest(tags || $3::text[]))) WHERE id = $1",
      [dup[0].id, JSON.stringify(p.source), p.tags ?? []]);
    return { id: dup[0].id, created: false };
  }
  const ext = meta.format === "jpeg" ? "jpg" : meta.format === "heif" ? "heic" : meta.format;
  const stored = saveOriginal(p.buf, ext);
  const rotated = (meta.orientation ?? 1) >= 5;
  const w = rotated ? meta.height : meta.width, h = rotated ? meta.width : meta.height;
  const r = await db.query<{ id: string }>(
    `INSERT INTO photos (client_id, original_path, original_name, sha256, width, height, authorization_basis, tags, attribution, legacy_id, file_bytes, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [p.clientId ?? null, stored.rel, p.name.slice(0, 200), sha, w ?? null, h ?? null, p.basis, p.tags ?? [], p.attribution ?? null,
      p.legacyId ?? null, p.buf.length, p.source ? JSON.stringify(p.source) : null]);
  if (p.shotType) { // type given by you when adding (e.g. "these are exterior photos")
    await db.query("UPDATE photos SET shot_type = $2, shot_type_source = 'manual', shot_type_confidence = 1, shot_type_reason = 'set when added' WHERE id = $1", [r[0].id, p.shotType]);
    return { id: r[0].id, created: true };
  }
  // automatic photo-type suggestion (local, $0): exterior or which interior view
  const { enqueue } = await import("@/lib/jobs/queue");
  await enqueue(db, "photo.classify", { photoId: r[0].id }, { key: `classify:${r[0].id}`, maxAttempts: 2, priority: 5 });
  return { id: r[0].id, created: true };
}

export function legacyDataDir(): string {
  return process.env.LEGACY_AUTOSTUDIO_DATA?.trim() || path.join(os.homedir(), "Documents", "AutoStudio", "data");
}

interface Fixture { legacy_id: number; path: string; sha256: string; license: string; author: string; source: string; tags: string[] }

/** Copies the curated test photos from the original AutoStudio. Read-only there: files are only read, and each one
 *  is checked against its recorded fingerprint so the right, unmodified file is used. */
export async function importTestSet(db: Db, fixtureFile = path.join(/*turbopackIgnore: true*/ process.cwd(), "fixtures", "test-set.json")) {
  const fx = JSON.parse(fs.readFileSync(fixtureFile, "utf8")) as { photos: Fixture[] };
  const root = legacyDataDir();
  const out = { added: 0, existing: 0, missing: [] as string[], mismatched: [] as string[] };
  for (const f of fx.photos) {
    const file = path.join(root, ...f.path.split("/"));
    if (!fs.existsSync(file)) { out.missing.push(path.basename(file)); continue; }
    const buf = fs.readFileSync(file);
    if (sha256(buf) !== f.sha256) { out.mismatched.push(path.basename(file)); continue; }
    const r = await addPhoto(db, { buf, name: path.basename(file).replace(/^\d+_/, ""), basis: "test_image", tags: f.tags,
      attribution: `${f.license}, ${f.author}, Wikimedia Commons: ${f.source}`, legacyId: f.legacy_id });
    if (r.created) out.added++; else out.existing++;
  }
  return out;
}

interface LotPhoto { title: string; url: string; source: string; sha1: string; license: string; licenseUrl?: string; author: string; tags: string[]; width: number; height: number }
/** Openly licensed dealer-lot photos from Wikimedia Commons (fixtures/dealer-lot-set.json). Each download must match the
 *  SHA-1 that Commons publishes for the file; attribution is stored with the photo. */
export async function importDealerLotSet(db: Db, f: typeof fetch, fixtureFile = path.join(/*turbopackIgnore: true*/ process.cwd(), "fixtures", "dealer-lot-set.json")) {
  const fx = JSON.parse(fs.readFileSync(fixtureFile, "utf8")) as { photos: LotPhoto[] };
  const out = { added: 0, existing: 0, failed: [] as string[] };
  const crypto = await import("node:crypto");
  const have = new Set((await db.query<{ sha1: string }>("SELECT source->>'sha1' sha1 FROM photos WHERE source ? 'sha1'")).map((r) => r.sha1));
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let first = true;
  for (const ph of fx.photos) {
    if (!/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(ph.url)) { out.failed.push(`${ph.title}: not a Commons URL`); continue; }
    if (have.has(ph.sha1)) { out.existing++; continue; } // already imported: not downloaded again
    try {
      // Wikimedia asks automated clients to go slowly and identify themselves; on "too many requests" wait and retry
      let res: Response | null = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (!first) await sleep(attempt ? Math.min(60_000, 5_000 * 2 ** attempt) : 2_500);
        first = false;
        res = await f(ph.url, { headers: { "user-agent": "AutoStudioCloud/1.0 (one-time import of a small validation library; contact via github.com/CJE22)" },
          signal: AbortSignal.timeout(120_000) });
        if (res.status !== 429 && res.status < 500) break;
        const ra = Number(res.headers.get("retry-after"));
        if (ra > 0) await sleep(Math.min(120, ra) * 1000);
      }
      if (!res || !res.ok) { out.failed.push(`${ph.title}: HTTP ${res?.status}`); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      if (crypto.createHash("sha1").update(buf).digest("hex") !== ph.sha1) { out.failed.push(`${ph.title}: fingerprint mismatch`); continue; }
      const r = await addPhoto(db, { buf, name: ph.title, basis: "test_image", tags: ["dealer lot", ...ph.tags],
        attribution: `${ph.license}, ${ph.author}, Wikimedia Commons: ${ph.source}`,
        source: { site: "Wikimedia Commons", page: ph.source, fileUrl: ph.url, author: ph.author, license: ph.license, licenseUrl: ph.licenseUrl ?? null,
          sha1: ph.sha1, title: ph.title, importedAt: new Date().toISOString() } });
      if (r.created) out.added++; else out.existing++;
    } catch (e) { out.failed.push(`${ph.title}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return out;
}

/** One dealer-lot photo, bytes supplied by the caller (e.g. downloaded by the browser): must be in the fixture and match its SHA-1. */
export async function addLotPhoto(db: Db, title: string, buf: Buffer, fixtureFiles = ["dealer-lot-set.json", "gallery-sets.json", "interior-sets.json", "holdout-sets.json", "validation-sets.json", "exterior-validation.json", "outdoor-validation.json"].map((f) => path.join(/*turbopackIgnore: true*/ process.cwd(), "fixtures", f))) {
  const all = fixtureFiles.filter((f) => fs.existsSync(f)).flatMap((f) => (JSON.parse(fs.readFileSync(f, "utf8")) as { photos: LotPhoto[] }).photos);
  const ph = all.find((p) => p.title === title);
  if (!ph) throw new Error("Not a photo of the test library.");
  const crypto = await import("node:crypto");
  if (crypto.createHash("sha1").update(buf).digest("hex") !== ph.sha1) throw new Error(`${title}: fingerprint mismatch`);
  // older library sets are all exterior photos; hold-out sets get NO type (recognised automatically, then reviewed)
  const curatedExterior = !ph.tags.some((t) => t.startsWith("class:") || t === "holdout");
  return addPhoto(db, { buf, name: ph.title, basis: "test_image", tags: ["dealer lot", ...ph.tags], ...(curatedExterior ? { shotType: "exterior" } : {}),
    attribution: `${ph.license}, ${ph.author}, Wikimedia Commons: ${ph.source}`,
    source: { site: "Wikimedia Commons", page: ph.source, fileUrl: ph.url, author: ph.author, license: ph.license, licenseUrl: ph.licenseUrl ?? null,
      sha1: ph.sha1, title: ph.title, importedAt: new Date().toISOString() } });
}
