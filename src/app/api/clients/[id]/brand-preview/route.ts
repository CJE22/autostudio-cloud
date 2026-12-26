// Preview of the client's saved branding on one of their photos (an approved result if there is one, otherwise the
// newest result or, failing that, an original). Nothing is saved; no Photoroom call.
import fs from "node:fs";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { db } from "@/lib/db";
import { abs } from "@/lib/photo/storage";
import { brandedCopy } from "@/lib/photo/brand";
import { clientBranding, flatBackground } from "@/lib/branding";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const kind = new URL(req.url).searchParams.get("kind") === "interior" ? "interior" : "exterior";
  const d = await db();
  const cb = await clientBranding(d, id);
  if (!cb) return NextResponse.json({ error: "Unknown client." }, { status: 404 });
  const r = (await d.query<{ path: string; provider: string | null; background: string | null; shot_type: string | null; checks: never }>(
    `SELECT COALESCE(v.path, p.original_path) path, v.provider, v.params->>'background' background, p.shot_type, v.checks FROM photos p
     LEFT JOIN LATERAL (SELECT path, provider, params, checks FROM photo_versions WHERE photo_id = p.id AND provider IN ('photoroom-native', 'environment', 'interior-background', 'original-unchanged', 'simulated')
       ORDER BY (review = 'approved') DESC, sandbox, created_at DESC LIMIT 1) v ON true
     WHERE p.client_id = $1 AND ${kind === "exterior" ? "p.shot_type IN ('exterior', 'mixed')" : "p.shot_type NOT IN ('exterior', 'mixed')"}
     ORDER BY (v.path IS NOT NULL) DESC, p.created_at DESC LIMIT 1`, [id]))[0];
  if (!r) return NextResponse.json({ error: `No ${kind} photo for this client yet.` }, { status: 404 });
  const small = await sharp(fs.readFileSync(abs(r.path))).rotate().resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
  const out = await brandedCopy(small, cb.b, cb.logo, flatBackground(r.provider === "simulated" ? null : r.provider, r.background, r.shot_type, r.checks));
  return new NextResponse(new Uint8Array(out.buf), { headers: { "content-type": "image/jpeg", "cache-control": "no-store", "x-branding-note": encodeURIComponent(out.note ?? (out.applied ? "applied" : "")) } });
}
