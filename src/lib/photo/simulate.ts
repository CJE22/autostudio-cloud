// Workflow tests only: a SIMULATED result (no background removal, no API call). The original is framed on the chosen
// background and stamped "SIMULATED TEST" so it can never be mistaken for real work. Only for test clients.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Db } from "@/lib/db";
import { abs, rel, resultDir } from "@/lib/photo/storage";

export async function simulateResult(db: Db, photoId: string, color: string, background: string) {
  const [p] = await db.query<{ original_path: string; is_test: boolean }>(
    "SELECT p.original_path, COALESCE(x.is_test, false) is_test FROM photos p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id WHERE p.id = $1", [photoId]);
  if (!p?.is_test) throw new Error("Simulated processing is only for clearly marked test clients.");
  const W = 1600, H = 1200;
  const img = await sharp(abs(p.original_path)).rotate().resize(Math.round(W * 0.8), Math.round(H * 0.8), { fit: "inside" }).toBuffer();
  const stamp = Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><text x="50%" y="52%" text-anchor="middle" font-family="Arial" font-size="110" font-weight="700" fill="#d00000" fill-opacity="0.55" transform="rotate(-20 ${W / 2} ${H / 2})">SIMULATED TEST</text></svg>`);
  const id = crypto.randomUUID(), dir = resultDir(photoId, id); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "result.jpg");
  await sharp({ create: { width: W, height: H, channels: 3, background: color } }).composite([{ input: img, gravity: "center" }, { input: stamp }]).jpeg({ quality: 88 }).toFile(file);
  await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
     VALUES ($1, $2, 'composite', $3, 'simulated', false, $4, $5, 'pending')`,
    [id, photoId, rel(file), JSON.stringify({ background, simulated: true }), JSON.stringify({ flags: [{ code: "simulated", severity: "warning", label: "Simulated workflow test: nothing was processed" }], verdict: "unreviewed" })]);
  return id;
}
