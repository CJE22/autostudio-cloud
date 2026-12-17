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
  const attribution = String(form.get("attribution") ?? "").slice(0, 500) || null;
  const d = await db();
  let added = 0, existing = 0;
  const errors: string[] = [];
  for (const f of form.getAll("files")) {
    if (!(f instanceof File) || !f.size) continue;
    try {
      const r = await addPhoto(d, { buf: Buffer.from(await f.arrayBuffer()), name: f.name, basis, tags, attribution });
      if (r.created) added++; else existing++;
    } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  }
  await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('casey', 'photos.upload', 'library', $1)",
    [JSON.stringify({ added, existing, errors: errors.length, basis })]);
  if (errors.length) await d.query("INSERT INTO notifications (level, title, body, link) VALUES ('attention', $1, $2, '/studio')",
    [`${errors.length} file(s) were not added`, errors.slice(0, 5).join("; ")]);
  return NextResponse.redirect(new URL("/studio", req.url), 303);
}
