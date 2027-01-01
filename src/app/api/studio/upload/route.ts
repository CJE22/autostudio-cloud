import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { addPhoto, BASES, type Basis } from "@/lib/photo/library";

export const dynamic = "force-dynamic";

/** Upload authorized photos (multipart form). Originals are stored read-only; duplicates are recognised. */
export async function POST(req: Request) {
  const form = await req.formData();
  const basis = String(form.get("basis")) as Basis;
  if (!BASES.includes(basis)) return NextResponse.json({ error: "Choose how these photos are authorized." }, { status: 400 });
  const tags = String(form.get("tags") ?? "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 10);
  // Simple Production Mode: a gallery name becomes the gallery tag, and you return to that gallery
  const gslug = String(form.get("gallery_name") ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  if (gslug) { tags.push(`gallery:${gslug}`); if (!/^\/(clients|prospects|studio\/new)/.test(String(form.get("return") ?? ""))) form.set("return", `/studio/simple?tag=gallery%3A${gslug}`); }
  let clientId = String(form.get("client_id") ?? "");
  const dealerId = String(form.get("dealer_id") ?? "");
  const attribution = String(form.get("attribution") ?? "").slice(0, 500) || null;
  const d = await db();
  // guided demonstration: a prospect's photos belong to its demonstration record (created here if needed)
  if (!clientId && /^[0-9a-f-]{36}$/.test(dealerId)) { const { ensureDemoRecord } = await import("@/lib/demos"); clientId = await ensureDemoRecord(d, dealerId); }
  let added = 0, existing = 0;
  const errors: string[] = [];
  const items: { name: string; buf: Buffer }[] = [];
  for (const f of form.getAll("files")) {
    if (!(f instanceof File) || !f.size) continue;
    const buf = Buffer.from(await f.arrayBuffer());
    if (/\.zip$/i.test(f.name)) { try { const { unzip } = await import("@/lib/zip"); for (const e of unzip(buf)) if (/\.(jpe?g|png|tiff?|heic|webp)$/i.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name)) items.push({ name: e.name.split("/").pop()!, buf: e.data }); }
      catch (e) { errors.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`); } }
    else items.push({ name: f.name.split("/").pop()!, buf });
  }
  for (const it of items) {
    try {
      const r = await addPhoto(d, { buf: it.buf, name: it.name, basis, tags, attribution, clientId: /^[0-9a-f-]{36}$/.test(clientId) ? clientId : null });
      if (r.created) added++; else existing++;
    } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  }
  await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('casey', 'photos.upload', 'library', $1)",
    [JSON.stringify({ added, existing, errors: errors.length, basis })]);
  if (errors.length) await d.query("INSERT INTO notifications (level, title, body, link) VALUES ('attention', $1, $2, '/studio')",
    [`${errors.length} file(s) were not added`, errors.slice(0, 5).join("; ")]);
  let back = String(form.get("return") ?? "");
  if (gslug && /^\/prospects\/[0-9a-f-]{36}\/demo$/.test(back)) back += `?tag=gallery%3A${gslug}${added + existing ? "" : "&err=No%20photos%20were%20added"}`;
  return NextResponse.redirect(new URL((/^\/studio(\/[a-z]+)?(\?[a-z0-9=:%&-]*)?$/i.test(back) || /^\/clients\/[0-9a-f-]{36}$/.test(back) || /^\/prospects\/[0-9a-f-]{36}\/demo(\?[a-z0-9=:%&-]*)?$/i.test(back)) ? back : "/studio", req.url), 303);
}
