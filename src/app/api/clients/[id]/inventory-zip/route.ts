// The client's whole finished inventory in one ZIP: one folder per vehicle with every approved, deliverable result
// (never a sandbox/test result). which=unbranded (photos only), branded (branded copies) or both (default when the
// client has branding and permission: "unbranded/" and "branded/" side by side). Branding is applied locally here,
// at download time, so it always uses the saved settings and covers new vehicles automatically. No Photoroom call.
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { clientWorkspace } from "@/lib/clients";
import { abs } from "@/lib/photo/storage";
import { simpleGallery } from "@/lib/photo/simple";
import { brandedCopy } from "@/lib/photo/brand";
import { clientBranding, flatBackground } from "@/lib/branding";
import { zip } from "@/lib/zip";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const which = new URL(req.url).searchParams.get("which") ?? "both";
  const d = await db();
  const w = await clientWorkspace(d, id);
  const cb = await clientBranding(d, id);
  if (!w || !cb) return NextResponse.json({ error: "Unknown client." }, { status: 404 });
  const brand = cb.b.style !== "none" && cb.authorized;
  if (which === "branded" && !brand) return NextResponse.json({ error: cb.authorized ? "No branding style chosen for this client." : "No recorded permission to use this dealer's branding." }, { status: 400 });
  const files: { name: string; data: Buffer }[] = []; const notes: string[] = [];
  for (const g of w.galleries) {
    const rows = (await simpleGallery(d, g.tag, w.c.preferences?.background || "light_gray")).filter((r) => r.path && r.verdict === "acceptable" && !r.sandbox && r.provider !== "simulated");
    const folder = g.tag.slice(8);
    for (const r of rows) {
      const data = fs.readFileSync(abs(r.path!)), base = path.parse(r.name).name;
      if (which !== "branded") files.push({ name: `${brand && which === "both" ? "unbranded/" : ""}${folder}/${base}.jpg`, data });
      if (brand && which !== "unbranded") {
        const out = await brandedCopy(data, cb.b, cb.logo, flatBackground(r.provider, r.background, r.shot_type, r.checks as never));
        files.push({ name: `${which === "both" ? "branded/" : ""}${folder}/${base}.jpg`, data: out.buf });
        if (!out.applied && out.note) notes.push(`${folder}/${base}: ${out.note}`);
      }
    }
  }
  if (!files.length) return NextResponse.json({ error: "No approved, deliverable photos for this client yet (sandbox tests are never delivered)." }, { status: 404 });
  if (notes.length) files.push({ name: "branding-notes.txt", data: Buffer.from(`Photos delivered without the logo (the vehicle is never covered):\n${notes.join("\n")}\n`) });
  return new NextResponse(new Uint8Array(zip(files)), { headers: { "content-type": "application/zip",
    "content-disposition": `attachment; filename="${w.c.name.replace(/[^A-Za-z0-9 _-]/g, "").trim() || "inventory"} - finished inventory${which === "both" ? "" : ` (${which})`}.zip"` } });
}
