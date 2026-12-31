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

/** AutoScene production figures (30 Dec 2026): confirmations and corrections, paid renders and credits, processing
 *  time and your review time, all measured from the records. */
export async function autosceneMetrics(db: Db) {
  const conf = await db.query<{ c: { corrected: boolean; seconds: number | null; included: string[]; notIncluded: string[]; by: string } }>(
    "SELECT analysis->'confirmation' c FROM scenes WHERE analysis ? 'confirmation'");
  const secs = conf.map((x) => x.c.seconds).filter((x): x is number => x != null).sort((a, b) => a - b);
  const v = await db.query<{ sandbox: boolean; ms: number | null; credits: number | null; created_at: string; auto: string | null; verdict: string | null; review_ms: number | null }>(
    `SELECT v.sandbox, (v.params->>'ms')::numeric ms, (v.params->>'credits')::numeric credits, v.created_at, v.checks->>'autoVerdict' auto, r.verdict, r.review_ms FROM photo_versions v
     LEFT JOIN LATERAL (SELECT verdict, review_ms FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true WHERE v.provider = 'autoscene'`);
  const paid = v.filter((x) => !x.sandbox), med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
  const reviewed = paid.filter((x) => x.verdict), rms = reviewed.map((x) => Number(x.review_ms)).filter((x) => x > 0);
  return {
    galleriesConfirmed: conf.length, corrected: conf.filter((x) => x.c.corrected).length, medianConfirmSeconds: med(secs),
    uncertainIncluded: conf.reduce((n, x) => n + (x.c.included?.length ?? 0), 0), uncertainLeftOut: conf.reduce((n, x) => n + (x.c.notIncluded?.length ?? 0), 0),
    paidRenders: paid.length, paidCredits: paid.reduce((n, x) => n + Number(x.credits ?? 1), 0), medianRenderSeconds: med(paid.map((x) => Number(x.ms ?? 0) / 1000)),
    autoRejected: paid.filter((x) => x.auto === "auto_rejected").length,
    reviewed: reviewed.length, approved: reviewed.filter((x) => x.verdict === "acceptable").length, needsCorrection: reviewed.filter((x) => x.verdict === "needs_correction").length,
    rejected: reviewed.filter((x) => x.verdict === "unacceptable").length, medianReviewSeconds: rms.length ? Math.round(med(rms)! / 1000) : null,
  };
}
