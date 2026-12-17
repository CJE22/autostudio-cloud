// Manual correction: upload a corrected mask (white = vehicle, black = background), made in Photoshop or any editor.
// The studio photo is then rebuilt from the ORIGINAL pixels with that mask. Nothing is sent anywhere.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { queueComposites } from "@/lib/jobs/photo-handlers";
import { DIRS, rel } from "@/lib/photo/storage";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const form = await req.formData();
  const photoId = String(form.get("photo"));
  const f = form.get("mask");
  const d = await db();
  const p = (await d.query<{ width: number; height: number }>("SELECT width, height FROM photos WHERE id = $1", [photoId]))[0];
  if (!p || !(f instanceof File) || !f.size) return NextResponse.json({ error: "Photo or mask missing" }, { status: 400 });
  const buf = Buffer.from(await f.arrayBuffer());
  const meta = await sharp(buf).metadata().catch(() => null);
  if (!meta?.width) return NextResponse.json({ error: "The mask is not a readable image" }, { status: 400 });
  if (meta.width !== p.width || meta.height !== p.height)
    return NextResponse.json({ error: `The mask must be exactly ${p.width}×${p.height} pixels (it is ${meta.width}×${meta.height}).` }, { status: 400 });
  const file = path.join(DIRS.masks(), photoId, `manual-${Date.now()}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // keep the alpha if the editor saved a cutout; otherwise use the gray level
  const png = meta.hasAlpha ? await sharp(buf).ensureAlpha().extractChannel(3).png().toBuffer() : await sharp(buf).toColorspace("b-w").extractChannel(0).png().toBuffer();
  fs.writeFileSync(file, png);
  await d.query("DELETE FROM masks WHERE photo_id = $1 AND provider = 'manual'", [photoId]);
  const r = await d.query<{ id: string }>("INSERT INTO masks (photo_id, provider, path, sandbox) VALUES ($1, 'manual', $2, false) RETURNING id", [photoId, rel(file)]);
  await queueComposites(d, photoId, r[0].id);
  await d.query("INSERT INTO audit_log (actor, action, target) VALUES ('casey', 'mask.manual_upload', $1)", [photoId]);
  return NextResponse.redirect(new URL(`/studio/photos/${photoId}`, req.url), 303);
}
