// Branding EXAMPLE on a portfolio photo: a clearly fictional sample logo ("Your Dealership") in one of the styles.
// Made locally; no Photoroom call. Used only in the presentation, labelled as an example.
import fs from "node:fs";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { db } from "@/lib/db";
import { abs } from "@/lib/photo/storage";
import { brandedCopy, sampleLogo, type BrandStyle } from "@/lib/photo/brand";
import { flatBackground } from "@/lib/branding";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url), id = u.searchParams.get("item") ?? "";
  const style = (["wall", "corner", "banner", "frame"].includes(u.searchParams.get("style") ?? "") ? u.searchParams.get("style") : "banner") as BrandStyle;
  if (!/^[0-9a-f-]{36}$/.test(id)) return NextResponse.json({ error: "Unknown item." }, { status: 400 });
  const r = (await (await db()).query<{ path: string; provider: string; background: string | null; shot_type: string | null; checks: never }>(
    `SELECT v.path, v.provider, v.params->>'background' background, p.shot_type, v.checks FROM portfolio_items i JOIN photo_versions v ON v.id = i.after_version_id
     JOIN photos p ON p.id = v.photo_id WHERE i.id = $1 AND NOT v.sandbox`, [id]))[0];
  if (!r) return NextResponse.json({ error: "Not a portfolio photo." }, { status: 404 });
  const small = await sharp(fs.readFileSync(abs(r.path))).rotate().resize({ width: 1200, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
  const out = await brandedCopy(small, { style, primary: "#1d4ed8", position: style === "corner" ? "tr" : "center", size: 22, opacity: 90,
    phone: "(555) 555-0123", website: "yourdealership.com", location: "Your City" }, await sampleLogo(), flatBackground(r.provider, r.background, r.shot_type, r.checks));
  return new NextResponse(new Uint8Array(out.buf), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=600" } });
}
