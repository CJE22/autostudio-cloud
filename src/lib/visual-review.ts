// Visual Review queue: dealerships ready for your judgement, best researched first. Only listing photos from
// websites that allow automated checks are shown; nothing here is a measurement.
import type { Db } from "@/lib/db";
import { TIER_SQL } from "@/lib/discover";
import { fitScorer, type Dealer } from "@/lib/autolearn";

export const PHOTO_CLASSES: Array<[string, string]> = [["busy", "Busy or distracting backgrounds"], ["mixed", "Mixed photography"], ["professional", "Already professional"], ["unsuitable", "Unsuitable original photos"]];

// A dealership you passed on comes back only with meaningful new information: a later website check found a large
// inventory change, and you had not passed because the photos were already professional or unusable.
const LAST = "(SELECT v FROM visual_reviews v WHERE v.dealership_id = x.id ORDER BY v.created_at DESC LIMIT 1)";
const RETURNING = `(x.stage = 'rejected' AND (${LAST}).decision = 'pass' AND COALESCE((${LAST}).photo_class, '') NOT IN ('professional', 'unsuitable')
  AND (x.inventory_flag->>'at')::timestamptz > (${LAST}).created_at)`;
const READY = `NOT x.is_test AND (x.stage IN ('discovered', 'qualified') OR ${RETURNING}) AND x.access_status = 'allowed'
  AND EXISTS (SELECT 1 FROM dealer_listings l WHERE l.dealership_id = x.id AND jsonb_array_length(l.photo_urls) > 0)
  AND x.name !~* '(motorcycle|powersport|harley|camper|\\mrv\\M|marine|boat|trailer|golf cart|leasing|auction)'`;

export async function reviewQueue(db: Db, o: { tier?: string; maybe?: boolean } = {}) {
  const params: unknown[] = [];
  const where = [READY, o.maybe
    ? "(SELECT v.decision FROM visual_reviews v WHERE v.dealership_id = x.id ORDER BY v.created_at DESC LIMIT 1) = 'maybe'"
    : `(NOT EXISTS (SELECT 1 FROM visual_reviews v WHERE v.dealership_id = x.id) OR ${RETURNING})`];
  if (o.tier && ["strong", "potential", "awaiting", "low"].includes(o.tier)) { params.push(o.tier); where.push(`${TIER_SQL} = $${params.length}`); }
  // factual tier first; within a tier, closest fit to what you look for (AutoLearn), then verified contact and size
  const [cands, count, waiting, fit] = await Promise.all([
    db.query<Dealer & { tier: string }>(
      `SELECT x.id, x.inventory_size, x.state, x.phone_verified, x.photo_assessment pa, x.research->'previous_assessment' prev, x.score, ${TIER_SQL} tier
       FROM dealerships x WHERE ${where.join(" AND ")}`, params),
    db.query<{ n: number }>(`SELECT count(*)::int n FROM dealerships x WHERE ${where.join(" AND ")}`, params),
    db.query<{ n: number }>(`SELECT count(*)::int n FROM dealerships x WHERE NOT x.is_test AND x.stage IN ('discovered', 'qualified')
       AND NOT EXISTS (SELECT 1 FROM visual_reviews v WHERE v.dealership_id = x.id) AND NOT (${READY})
       AND COALESCE(x.access_status, '') NOT IN ('blocked_terms', 'blocked_robots', 'inactive_website')
       AND x.name !~* '(motorcycle|powersport|harley|camper|\\mrv\\M|marine|boat|trailer|golf cart|leasing|auction)'`),
    fitScorer(db),
  ]);
  const rank = { strong: 0, potential: 1, awaiting: 2, low: 3 } as Record<string, number>;
  const best = cands.map((c) => ({ c, f: fit(c) })).sort((a, b) => (rank[a.c.tier] ?? 3) - (rank[b.c.tier] ?? 3) || b.f - a.f
    || Number(b.c.phone_verified) - Number(a.c.phone_verified) || (b.c.score ?? 0) - (a.c.score ?? 0))[0];
  const next = best ? await db.query<Record<string, unknown> & { id: string; name: string }>(
    `SELECT x.*, ${TIER_SQL} tier, (SELECT max(started_at) FROM research_checks c WHERE c.dealership_id = x.id AND c.error IS NULL) verified_at,
       CASE WHEN x.stage = 'rejected' THEN (${LAST}).created_at END passed_at
     FROM dealerships x WHERE x.id = $1`, [best.c.id]) : [];
  const d = next[0];
  const photos = d ? (await db.query<{ url: string; listing_url: string | null; title: string | null }>(
    `SELECT photo_urls->>0 url, listing_url, title FROM dealer_listings WHERE dealership_id = $1 AND jsonb_array_length(photo_urls) > 0 ORDER BY found_at DESC LIMIT 6`, [d.id])) : [];
  const timing = await db.query<{ n: number; med: number | null }>(
    "SELECT (SELECT count(*)::int FROM visual_reviews) n, (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)::int FROM (SELECT ms FROM visual_reviews WHERE ms IS NOT NULL ORDER BY created_at DESC LIMIT 50) t) med");
  return { d, photos, remaining: Number(count[0].n), waiting: Number(waiting[0].n), reviewed: Number(timing[0].n), medianMs: timing[0].med };
}
