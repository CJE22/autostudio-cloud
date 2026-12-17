// Serves stored images (originals, results, crops, masks) to this computer's browser, with cached thumbnails.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { abs, DIRS, sha256 } from "@/lib/photo/storage";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".json": "application/json" };

export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const parts = (await ctx.params).path;
  let file: string;
  try { file = abs(parts.join("/")); } catch { return new Response("Not found", { status: 404 }); }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response("Not found", { status: 404 });
  const ext = path.extname(file).toLowerCase();
  const w = Number(new URL(req.url).searchParams.get("w") ?? 0);
  const download = new URL(req.url).searchParams.get("download") === "1";
  const headers: Record<string, string> = { "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" };
  if (download) headers["Content-Disposition"] = `attachment; filename="${path.basename(file)}"`;
  if (w > 0 && TYPES[ext]?.startsWith("image/")) {
    const width = Math.min(2000, Math.max(64, Math.round(w)));
    const st = fs.statSync(file);
    const key = sha256(Buffer.from(`${file}|${st.mtimeMs}|${st.size}|${width}`));
    const thumb = path.join(DIRS.thumbs(), key.slice(0, 2), `${key}.jpg`);
    if (!fs.existsSync(thumb)) {
      fs.mkdirSync(path.dirname(thumb), { recursive: true });
      await sharp(file).rotate().resize({ width, withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 84 }).toFile(thumb);
    }
    return new Response(new Uint8Array(fs.readFileSync(thumb)), { headers: { ...headers, "Content-Type": "image/jpeg" } });
  }
  return new Response(new Uint8Array(fs.readFileSync(file)), { headers: { ...headers, "Content-Type": TYPES[ext] ?? "application/octet-stream" } });
}
