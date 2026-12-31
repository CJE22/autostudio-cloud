// Review queue: every vehicle gallery with full-resolution results that still need your decision, grouped by
// dealership, with progress. Watermarked sandbox tests are not counted (they can never be delivered).
import type { Db } from "@/lib/db";

export type QueueRow = { tag: string; vehicle: string; dealer: string | null; clientId: string | null; photos: number; processed: number; approved: number; correction: number; rejected: number; pending: number };
const PROVIDERS = ["photoroom-native", "hybrid-photoroom-shadow", "simulated", "interior-background", "environment", "autoscene"];

export async function reviewQueue(db: Db, { includeTests = false } = {}): Promise<QueueRow[]> {
  const rows = await db.query<{ tag: string; dealer: string | null; client_id: string | null; photos: number; processed: number; approved: number; correction: number; rejected: number }>(`
    WITH cur AS (
      SELECT p.id, t.tag, p.client_id, v.id vid FROM photos p CROSS JOIN LATERAL unnest(p.tags) t(tag)
      LEFT JOIN LATERAL (SELECT id FROM photo_versions WHERE photo_id = p.id AND provider = ANY($1::text[]) AND NOT sandbox ORDER BY created_at DESC LIMIT 1) v ON true
      WHERE t.tag LIKE 'gallery:%' AND ($2 OR p.client_id IS NOT NULL OR p.authorization_basis <> 'test_image' OR v.id IS NOT NULL)),
    rv AS (SELECT DISTINCT ON (version_id) version_id, verdict FROM version_reviews ORDER BY version_id, created_at DESC)
    SELECT cur.tag, max(x.name) dealer, (array_agg(cur.client_id) FILTER (WHERE cur.client_id IS NOT NULL))[1]::text client_id, count(*)::int photos, count(cur.vid)::int processed,
      count(*) FILTER (WHERE rv.verdict = 'acceptable')::int approved, count(*) FILTER (WHERE rv.verdict = 'needs_correction')::int correction,
      count(*) FILTER (WHERE rv.verdict = 'unacceptable')::int rejected
    FROM cur LEFT JOIN rv ON rv.version_id = cur.vid LEFT JOIN clients c ON c.id = cur.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id
    GROUP BY cur.tag HAVING count(cur.vid) > 0 ORDER BY count(cur.vid) - count(rv.verdict) DESC, cur.tag`, [PROVIDERS, includeTests]);
  return rows.map((r) => ({ tag: r.tag, vehicle: r.tag.slice(8).replace(/-/g, " "), dealer: r.dealer, clientId: r.client_id, photos: r.photos, processed: r.processed,
    approved: r.approved, correction: r.correction, rejected: r.rejected, pending: r.processed - r.approved - r.correction - r.rejected }));
}

/** The next gallery after `tag` that still has something to review. */
export async function nextPendingGallery(db: Db, tag: string): Promise<string | null> {
  const q = (await reviewQueue(db)).filter((r) => r.pending > 0 && r.tag !== tag);
  return q[0]?.tag ?? null;
}
