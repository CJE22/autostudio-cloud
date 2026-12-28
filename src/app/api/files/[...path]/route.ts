// Serves stored images (originals, results, crops, masks) to this computer's browser, with cached thumbnails.
// Performance: thumbnails are made once and kept on disk (data/cache/thumbs); the browser keeps them too and re-checks
// cheaply with an ETag (304, no body). Thumbnail making is limited to two at a time and never duplicated, so opening a
// large gallery cannot saturate the processor while you work. Files are read asynchronously (the server stays responsive).
// Full-size files are only sent when a URL without ?w= is requested (the Full resolution link or a download).
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { abs, DIRS, sha256 } from "@/lib/photo/storage";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".json": "application/json" };

// at most two thumbnails are made at once; identical requests share one job
type ThumbQueue = { active: number; waiting: Array<() => void>; inflight: Map<string, Promise<void>> };
const g = globalThis as unknown as { __asThumbs?: ThumbQueue };
const T: ThumbQueue = g.__asThumbs ?? (g.__asThumbs = { active: 0, waiting: [], inflight: new Map() });
async function limited<R>(fn: () => Promise<R>): Promise<R> {
  if (T.active >= 2) await new Promise<void>((r) => { T.waiting.push(() => r()); });
  T.active++;
  try { return await fn(); } finally { T.active--; T.waiting.shift()?.(); }
}
function makeThumb(file: string, thumb: string, width: number): Promise<void> {
  let p = T.inflight.get(thumb);
  if (!p) {
    p = limited(async () => {
      if (fs.existsSync(thumb)) return;
      await fs.promises.mkdir(path.dirname(thumb), { recursive: true });
      const tmp = `${thumb}.${process.pid}.${Date.now()}.tmp`;
      await sharp(file).rotate().resize({ width, withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 84 }).toFile(tmp);
      await fs.promises.rename(tmp, thumb);   // never leave a half-written thumbnail in the cache
    }).finally(() => T.inflight.delete(thumb));
    T.inflight.set(thumb, p);
  }
  return p;
}

export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const parts = (await ctx.params).path;
  let file: string;
  try { file = abs(parts.join("/")); } catch { return new Response("Not found", { status: 404 }); }
  const st = await fs.promises.stat(file).catch(() => null);
  if (!st || !st.isFile()) return new Response("Not found", { status: 404 });
  const ext = path.extname(file).toLowerCase();
  const url = new URL(req.url);
  const w = Number(url.searchParams.get("w") ?? 0);
  const download = url.searchParams.get("download") === "1";
  const isImage = !!TYPES[ext]?.startsWith("image/");
  const width = w > 0 && isImage ? Math.min(2000, Math.max(64, Math.round(w))) : 0;
  // the ETag changes whenever the file changes, so a re-check is always correct and usually answered with "304 unchanged"
  const etag = `"${Math.round(st.mtimeMs).toString(36)}-${st.size.toString(36)}-${width}"`;
  const headers: Record<string, string> = { "Cache-Control": "private, max-age=86400, must-revalidate", ETag: etag, "X-Content-Type-Options": "nosniff" };
  if (download) headers["Content-Disposition"] = `attachment; filename="${path.basename(file)}"`;
  if (!download && req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  if (width) {
    const key = sha256(Buffer.from(`${file}|${st.mtimeMs}|${st.size}|${width}`));
    const thumb = path.join(DIRS.thumbs(), key.slice(0, 2), `${key}.jpg`);
    if (!fs.existsSync(thumb)) await makeThumb(file, thumb, width);
    return new Response(new Uint8Array(await fs.promises.readFile(thumb)), { headers: { ...headers, "Content-Type": "image/jpeg" } });
  }
  return new Response(new Uint8Array(await fs.promises.readFile(file)), { headers: { ...headers, "Content-Type": TYPES[ext] ?? "application/octet-stream" } });
}
