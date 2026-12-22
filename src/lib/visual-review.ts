// Visual Review queue: dealerships ready for your judgement, best researched first. Only listing photos from
// websites that allow automated checks are shown; nothing here is a measurement.
import type { Db } from "@/lib/db";
import { TIER_SQL } from "@/lib/discover";

export const PHOTO_CLASSES: Array<[string, string]> = [["busy", "Busy or distracting backgrounds"], ["mixed", "Mixed photography"], ["professional", "Already professional"], ["unsuitable", "Unsuitable original photos"]];

const READY = `NOT x.is_test AND x.stage IN ('discovered', 'qualified') AND x.access_status = 'allowed'
  AND EXISTS (SELECT 1 FROM dealer_listings l WHERE l.dealership_id = x.id AND jsonb_array_length(l.photo_urls) > 0)
  AND x.name !~* '(motorcycle|powersport|harley|camper|\\mrv\\M|marine|boat|trailer|golf cart|leasing|auction)'`;

export async function reviewQueue(db: Db, o: { tier?: string; maybe?: boolean } = {}) {
  const params: unknown[] = [];
  const where = [READY, o.maybe
    ? "(SELECT v.decision FROM visual_reviews v WHERE v.dealership_id = x.id ORDER BY v.created_at DESC LIMIT 1) = 'maybe'"
    : "NOT EXISTS (SELECT 1 FROM visual_reviews v WHERE v.dealership_id = x.id)"];
  if (o.tier && ["strong", "potential", "awaiting", "low"].includes(o.tier)) { params.push(o.tier); where.push(`${TIER_SQL} = $${params.length}`); }
  const order = `CASE ${TIER_SQL} WHEN 'strong' THEN 0 WHEN 'potential' THEN 1 WHEN 'awaiting' THEN 2 ELSE 3 END,
    (x.phone_verified) DESC, (x.inventory_size BETWEEN 15 AND 300) DESC, (x.photo_assessment->'photo_source'->>'best_width')::int DESC NULLS LAST, x.score DESC NULLS LAST`;
  const [next, count, waiting] = await Promise.all([
    db.query<Record<string, unknown> & { id: string; name: string }>(
      `SELECT x.*, ${TIER_SQL} tier, (SELECT max(started_at) FROM research_checks c WHERE c.dealership_id = x.id AND c.error IS NULL) verified_at
       FROM dealerships x WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 1`, params),
    db.query<{ n: number }>(`SELECT count(*)::int n FROM dealerships x WHERE ${where.join(" AND ")}`, params),
    db.query<{ n: number }>(`SELECT count(*)::int n FROM dealerships x WHERE NOT x.is_test AND x.stage IN ('discovered', 'qualified')
       AND NOT EXISTS (SELECT 1 FROM visual_reviews v WHERE v.dealership_id = x.id) AND NOT (${READY})
       AND COALESCE(x.access_status, '') NOT IN ('blocked_terms', 'blocked_robots', 'inactive_website')
       AND x.name !~* '(motorcycle|powersport|harley|camper|\\mrv\\M|marine|boat|trailer|golf cart|leasing|auction)'`),
  ]);
  const d = next[0];
  const photos = d ? (await db.query<{ url: string; listing_url: string | null; title: string | null }>(
    `SELECT photo_urls->>0 url, listing_url, title FROM dealer_listings WHERE dealership_id = $1 AND jsonb_array_length(photo_urls) > 0 ORDER BY found_at DESC LIMIT 6`, [d.id])) : [];
  const timing = await db.query<{ n: number; med: number | null }>(
    "SELECT count(*)::int n, percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)::int med FROM (SELECT ms FROM visual_reviews WHERE ms IS NOT NULL ORDER BY created_at DESC LIMIT 50) t");
  return { d, photos, remaining: Number(count[0].n), waiting: Number(waiting[0].n), reviewed: Number(timing[0].n), medianMs: timing[0].med };
}
