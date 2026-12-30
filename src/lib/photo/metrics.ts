// Commercial readiness measures for environment photography tests (collection tests and AutoScene experiments).
// Everything is counted from what actually happened: your reviews, the automatic checks and the spending record.
// With few reviews these are indications, not proof.
import type { Db } from "@/lib/db";

const AUTO_DETECTABLE = new Set(["extra_object", "background_vehicle", "kept_foreground"]);

export async function readinessMetrics(db: Db) {
  const rows = await db.query<{ id: string; photo_id: string; provider: string; billing: string | null; auto: string | null; collection: string | null; verdict: string | null; flaws: string[] | null; review_ms: number | null }>(
    `SELECT v.id, v.photo_id, v.provider, v.params->>'billing' billing, v.checks->>'autoVerdict' auto, v.params->>'collection' collection, r.verdict, r.flaws, r.review_ms
     FROM photo_versions v LEFT JOIN LATERAL (SELECT verdict, flaws, review_ms FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
     WHERE v.provider IN ('collection-test', 'autoscene') AND COALESCE(v.params->>'billing', 'sandbox') <> 'reused'`);
  const reviewed = rows.filter((r) => r.verdict);
  const accepted = reviewed.filter((r) => r.verdict === "acceptable");
  const autoRej = reviewed.filter((r) => r.auto === "auto_rejected");
  const correctRej = autoRej.filter((r) => r.verdict !== "acceptable");
  const falseRej = autoRej.filter((r) => r.verdict === "acceptable");
  const passed = reviewed.filter((r) => r.auto !== "auto_rejected");
  const missed = passed.filter((r) => r.verdict !== "acceptable" && (r.flaws ?? []).some((f) => AUTO_DETECTABLE.has(f)));
  const rejectedByYou = passed.filter((r) => r.verdict !== "acceptable");
  // regeneration: more than one render of the same photo in the same collection
  const per = new Map<string, number>(); for (const r of rows) { const k = `${r.photo_id}|${r.collection}`; per.set(k, (per.get(k) ?? 0) + 1); }
  const regenerated = [...per.values()].filter((n) => n > 1).length;
  const spend = (await db.query<{ credits: string; usd: string }>("SELECT COALESCE(sum(units), 0) credits, COALESCE(sum(cost_usd), 0) usd FROM usage_events WHERE operation = 'production.collection_test' AND ok"))[0];
  const times = reviewed.map((r) => Number(r.review_ms ?? 0)).filter((t) => t > 0 && t < 30 * 60_000).sort((a, b) => a - b);
  const byCollection = new Map<string, { reviewed: number; accepted: number }>();
  for (const r of reviewed) { const c = r.collection ?? "?"; const x = byCollection.get(c) ?? { reviewed: 0, accepted: 0 }; x.reviewed++; if (r.verdict === "acceptable") x.accepted++; byCollection.set(c, x); }
  return {
    renders: rows.length, reviewed: reviewed.length, accepted: accepted.length,
    acceptanceRate: reviewed.length ? accepted.length / reviewed.length : null,
    autoRejected: autoRej.length, correctRejections: correctRej.length, falseRejections: falseRej.length,
    rejectionAccuracy: autoRej.length ? correctRej.length / autoRej.length : null,
    missedDefects: missed.length, rejectedByYouAfterPassing: rejectedByYou.length,
    regenerationRate: per.size ? regenerated / per.size : null,
    paidCredits: Number(spend.credits), paidUsd: Number(spend.usd), costPerAccepted: accepted.length ? Number(spend.usd) / accepted.length : null,
    medianReviewSeconds: times.length ? Math.round(times[Math.floor(times.length / 2)] / 1000) : null,
    byCollection: [...byCollection.entries()].map(([collection, x]) => ({ collection, ...x })),
  };
}
