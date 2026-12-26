// The client's whole finished inventory in one ZIP: one folder per vehicle with every approved, deliverable result
// (never a sandbox/test result). With the client's branding text set, a "branded" copy of each photo is added
// alongside (separate layer; the unbranded photo is always included).
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { clientWorkspace } from "@/lib/clients";
import { abs } from "@/lib/photo/storage";
import { simpleGallery } from "@/lib/photo/simple";
import { brandedCopy } from "@/lib/photo/brand";
import { zip } from "@/lib/zip";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await db();
  const w = await clientWorkspace(d, id);
  if (!w) return NextResponse.json({ error: "Unknown client." }, { status: 404 });
  const brand = (w.c.branding?.text ?? "").trim();
  const files: { name: string; data: Buffer }[] = [];
  for (const g of w.galleries) {
    const rows = (await simpleGallery(d, g.tag, w.c.preferences?.background || "light_gray")).filter((r) => r.path && r.verdict === "acceptable" && !r.sandbox && r.provider !== "simulated");
    const folder = g.tag.slice(8);
    for (const r of rows) {
      const data = fs.readFileSync(abs(r.path!)), base = path.parse(r.name).name;
      files.push({ name: `${folder}/${base}.jpg`, data });
      if (brand) files.push({ name: `${folder}/branded/${base}.jpg`, data: await brandedCopy(data, brand) });
    }
  }
  if (!files.length) return NextResponse.json({ error: "No approved, deliverable photos for this client yet (sandbox tests are never delivered)." }, { status: 404 });
  return new NextResponse(new Uint8Array(zip(files)), { headers: { "content-type": "application/zip",
    "content-disposition": `attachment; filename="${w.c.name.replace(/[^A-Za-z0-9 _-]/g, "").trim() || "inventory"} - finished inventory.zip"` } });
}
