import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { abs } from "@/lib/photo/storage";
import { simpleGallery } from "@/lib/photo/simple";
import { zip } from "@/lib/zip";

export const dynamic = "force-dynamic";

/** Gallery download. which=approved (default): only results you approved; which=latest: the newest result of every
 *  photo (test results included, named TEST); photos without an approved result are left out, never replaced. */
export async function GET(req: Request) {
  const u = new URL(req.url), tag = u.searchParams.get("tag") ?? "", which = u.searchParams.get("which") === "latest" ? "latest" : "approved";
  if (!/^gallery:[a-z0-9-]+$/.test(tag)) return NextResponse.json({ error: "Choose a gallery." }, { status: 400 });
  const rows = (await simpleGallery(await db(), tag)).filter((r) => r.path && (which === "latest" || r.verdict === "acceptable") && (which === "latest" || !r.sandbox));
  if (!rows.length) return NextResponse.json({ error: which === "approved" ? "No approved (deliverable) result in this gallery yet." : "No result yet." }, { status: 404 });
  const files = rows.map((r) => ({ name: `${r.sandbox || r.provider === "simulated" ? "TEST-" : ""}${path.parse(r.name).name}.jpg`, data: fs.readFileSync(abs(r.path!)) }));
  const body = zip(files);
  return new NextResponse(new Uint8Array(body), { headers: { "content-type": "application/zip",
    "content-disposition": `attachment; filename="${tag.slice(8)}-${which}.zip"` } });
}
