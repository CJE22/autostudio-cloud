// Example of the optional dealer-branding layer on a portfolio photo (sample text, clearly a layout example).
import fs from "node:fs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { abs } from "@/lib/photo/storage";
import { brandedCopy } from "@/lib/photo/brand";
import sharp from "sharp";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("item") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return NextResponse.json({ error: "Unknown item." }, { status: 400 });
  const r = (await (await db()).query<{ path: string }>("SELECT v.path FROM portfolio_items i JOIN photo_versions v ON v.id = i.after_version_id WHERE i.id = $1 AND NOT v.sandbox", [id]))[0];
  if (!r) return NextResponse.json({ error: "Not a portfolio photo." }, { status: 404 });
  const small = await sharp(fs.readFileSync(abs(r.path))).rotate().resize({ width: 1200, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
  const out = await brandedCopy(small, "Your Dealership  ·  (555) 555-0123  ·  yourdealership.com");
  return new NextResponse(new Uint8Array(out), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=600" } });
}
