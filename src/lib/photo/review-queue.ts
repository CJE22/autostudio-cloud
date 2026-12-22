// Review queue: newest studio result of each photo that has no decision yet, genuine-problem signals first.
// Order: independent outline disagreement (RF-DETR-Seg) > critical findings > warnings > clean. Ties: oldest first.
import type { Db } from "@/lib/db";

export async function reviewQueue(d: Db, limit = 500) {
  return d.query<{ photo_id: string; version_id: string; rank: number }>(`
    WITH latest AS (
      SELECT DISTINCT ON (photo_id) id, photo_id, checks, created_at FROM photo_versions
      WHERE provider = 'hybrid-photoroom-shadow' ORDER BY photo_id, created_at DESC)
    SELECT l.photo_id, l.id version_id,
      (CASE WHEN EXISTS (SELECT 1 FROM outline_checks c WHERE c.photo_id = l.photo_id AND c.model = 'rfdetr-seg-medium' AND cardinality(c.flags) > 0) THEN 3 ELSE 0 END
       + CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(l.checks->'flags', '[]')) f WHERE f->>'severity' = 'critical' AND f->>'code' <> 'sandbox_watermark') THEN 2
              WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(l.checks->'flags', '[]')) f WHERE f->>'severity' = 'warning') THEN 1 ELSE 0 END)::int rank
    FROM latest l WHERE NOT EXISTS (SELECT 1 FROM version_reviews r WHERE r.version_id = l.id)
    ORDER BY rank DESC, l.created_at LIMIT $1`, [limit]);
}

export async function nextForReview(d: Db, after?: string): Promise<string | null> {
  const q = await reviewQueue(d, 50);
  return q.find((x) => x.photo_id !== after)?.photo_id ?? null;
}
