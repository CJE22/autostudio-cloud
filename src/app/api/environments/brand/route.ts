// Branding preview on an environment result: the client's own logo and settings (client=…), or the clearly
// fictional sample logo. Local; no Photoroom call.
import fs from "node:fs";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { db } from "@/lib/db";
import { abs } from "@/lib/photo/storage";
import { brandedCopy, sampleLogo, type BrandStyle, type Branding } from "@/lib/photo/brand";
import { clientBranding, flatBackground } from "@/lib/branding";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const u = new URL(req.url), id = u.searchParams.get("version") ?? "", client = u.searchParams.get("client") ?? "";
  const style = (["wall", "corner", "banner", "frame"].includes(u.searchParams.get("style") ?? "") ? u.searchParams.get("style") : "wall") as BrandStyle;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new NextResponse(null, { status: 400 });
  const d = await db();
  const r = (await d.query<{ path: string; provider: string; background: string | null; shot_type: string | null; checks: never }>(
    "SELECT v.path, v.provider, v.params->>'background' background, p.shot_type, v.checks FROM photo_versions v JOIN photos p ON p.id = v.photo_id WHERE v.id = $1", [id]))[0];
  if (!r) return new NextResponse(null, { status: 404 });
  const small = await sharp(fs.readFileSync(abs(r.path))).rotate().resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
  let b: Branding = { style, primary: "#1d4ed8", position: style === "corner" ? "tr" : "center", size: 22, opacity: 90, phone: "(555) 555-0123", website: "yourdealership.com", location: "Your City" };
  let logo = await sampleLogo();
  if (/^[0-9a-f-]{36}$/.test(client)) { const cb = await clientBranding(d, client); if (cb?.logo && cb.authorized) { b = { ...cb.b, style }; logo = cb.logo; } }
  const out = await brandedCopy(small, b, logo, flatBackground(r.provider, r.background, r.shot_type, r.checks));
  return new NextResponse(new Uint8Array(out.buf), { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
}
