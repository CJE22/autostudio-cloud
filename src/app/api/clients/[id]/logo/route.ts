// Upload of the dealer's own logo (PNG, SVG or JPEG). Stored as supplied, never redrawn; a PNG rendering is used for
// layout. GET returns that rendering for the preview.
import fs from "node:fs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logoPath, saveLogo } from "@/lib/photo/brand";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await db();
  if (!(await d.query("SELECT 1 FROM clients WHERE id = $1", [id])).length) return NextResponse.json({ error: "Unknown client." }, { status: 404 });
  const form = await req.formData();
  const file = form.get("logo");
  let err = "";
  if (!(file instanceof File) || !file.size) err = "Choose a logo file.";
  else try { await saveLogo(id, Buffer.from(await file.arrayBuffer()), file.name); await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'client.logo', $1, $2)", [id, JSON.stringify({ name: file.name, bytes: file.size })]); }
  catch (e) { err = e instanceof Error ? e.message : String(e); }
  return NextResponse.redirect(new URL(`/clients/${id}${err ? `?brand_error=${encodeURIComponent(err)}` : ""}#branding`, req.url), 303);
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const f = logoPath(id);
  if (!/^[0-9a-f-]{36}$/.test(id) || !fs.existsSync(f)) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(fs.readFileSync(f)), { headers: { "content-type": "image/png", "cache-control": "no-store" } });
}
