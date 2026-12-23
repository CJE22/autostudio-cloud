// Read-only summary of the photo library by vehicle gallery: photo types, sizes, licences and earlier test results.
// Local only; nothing is sent anywhere. Used to choose representative photos for a production batch.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const d = await db();
  const rows = await d.query<Record<string, unknown>>(
    `SELECT p.id, p.original_name name, (SELECT t FROM unnest(p.tags) t WHERE t LIKE 'gallery:%' LIMIT 1) gallery, p.shot_type, p.shot_type_source src, p.shot_type_confidence conf,
       p.width, p.height, p.authorization_basis basis, p.attribution, p.screening->>'verdict' screening, p.triage->>'decision' triage, p.category,
       (SELECT m.uncertainty FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom' LIMIT 1) uncertainty,
       EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND v.provider = 'photoroom-sandbox-hd-shadow-padded') sandbox_tested,
       (SELECT array_agg(DISTINCT r.verdict) FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id WHERE v.photo_id = p.id) reviews,
       (SELECT array_agg(c.component) FROM missing_components c WHERE c.photo_id = p.id AND c.resolved_at IS NULL) missing,
       EXISTS (SELECT 1 FROM production_calls pc WHERE pc.photo_id = p.id AND pc.error IS NULL) produced
     FROM photos p WHERE p.client_id IS NULL ORDER BY gallery NULLS LAST, p.original_name`);
  return NextResponse.json(rows);
}
