// AutoQuality figures (shared by the quality-metrics endpoint and the report page). Ground truth = photo_evaluations.
import type { Db } from "@/lib/db";
import { routeFor } from "@/lib/photo/routes";

const PRICE_PER_CALL_USD = { segment: 0.02, edit: 0.10 }; // Photoroom list prices (Basic / Plus), for estimates only
const LEAST_SEVERE = new Set(["needs_review", "no_automatic_findings"]);
const DEFECT = new Set(["needs_correction", "manual", "unsuitable"]);

type Row = { id: string; name: string; tags: string[]; shot_type: string | null; shot_type_source: string | null; triage: { decision?: string } | null;
  status: string; altered: boolean; verdict: string | null; changed: number | null; codes: string[] | null; oc: string[] | null; calls: number };

export async function qualityMetrics(d: Db, tag: string | null = null, photoSet: "tuning" | "validation" | null = null) {
  const rows = await d.query<Row>(`
    SELECT p.id, p.original_name name, p.tags, p.shot_type, p.shot_type_source, p.triage, e.status, e.altered,
      v.checks->>'verdict' verdict, (v.checks->'preservation'->>'changed')::int changed,
      (SELECT array_agg(f->>'code') FROM jsonb_array_elements(COALESCE(v.checks->'flags', '[]'::jsonb)) f) codes,
      (SELECT flags FROM outline_checks c WHERE c.photo_id = p.id LIMIT 1) oc,
      (SELECT COALESCE(sum((SELECT count(*) FROM usage_events u WHERE u.job_id = j.id AND u.provider = 'photoroom' AND u.units > 0)), 0)::int FROM jobs j WHERE j.payload->>'photoId' = p.id::text) calls
    FROM photos p
    JOIN LATERAL (SELECT status, altered FROM photo_evaluations WHERE photo_id = p.id AND ($2::text IS NULL OR photo_set = $2) ORDER BY created_at DESC LIMIT 1) e ON true
    LEFT JOIN LATERAL (SELECT checks FROM photo_versions WHERE photo_id = p.id AND provider IN ('hybrid-photoroom-shadow', 'interior-background')
      ORDER BY created_at DESC LIMIT 1) v ON true
    WHERE $1::text IS NULL OR $1 = ANY(p.tags)`, [tag, photoSet]);
  const group = (key: (r: Row) => string) => {
    const g = new Map<string, Row[]>(); for (const r of rows) { const k = key(r); g.set(k, [...(g.get(k) ?? []), r]); }
    return [...g.entries()].map(([k, rs]) => ({ key: k, ...measure(rs) })).sort((a, b) => b.photos - a.photos);
  };
  const timing = await d.query<{ kind: string; n: number; median_s: number | null }>(
    `SELECT kind, count(*)::int n, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at))::float median_s
     FROM jobs WHERE status = 'succeeded' AND started_at IS NOT NULL AND finished_at IS NOT NULL GROUP BY kind ORDER BY kind`);
  const all = measure(rows);
  return {
    ground_truth: "photo_evaluations (newest per photo); unchanged photos are never counted as successful edits",
    overall: all,
    byGallery: group((r) => r.tags.find((t) => t.startsWith("gallery:")) ?? "no gallery"),
    byCategory: group((r) => r.shot_type ?? "unconfirmed"),
    byRoute: group((r) => routeFor({ shotType: r.shot_type, typeSource: r.shot_type_source, triage: r.triage?.decision ?? null,
      flags: r.codes ?? [], outlineCheck: r.oc }).id),
    processingSecondsMedianByJob: timing,
    reviewTimes: await reviewTimes(d),
    estimatedCostPer1000Photos: {
      callsPerPhoto: all.callsPerPhoto,
      usd_low: Math.round(1000 * all.callsPerPhoto / 2 * (PRICE_PER_CALL_USD.segment + PRICE_PER_CALL_USD.edit)),
      usd_high: Math.round(1000 * all.callsPerPhoto * PRICE_PER_CALL_USD.edit),
      note: "usage cost at list prices (2 calls per edited photo); the plan's monthly minimum ($100 for Plus) may exceed it",
    },
  };
}

function measure(rs: Row[]) {
  const c = (s: string) => rs.filter((r) => r.status === s).length;
  const processed = rs.filter((r) => r.verdict !== null);
  const editedOk = c("edited_ok"), needsCorr = c("needs_correction");
  const falseApprovals = processed.filter((r) => LEAST_SEVERE.has(r.verdict!) && DEFECT.has(r.status)).length;
  const leastSevere = processed.filter((r) => LEAST_SEVERE.has(r.verdict!)).length;
  const falseRejections = processed.filter((r) => r.verdict === "flagged_critical" && r.status === "edited_ok").length;
  return {
    photos: rs.length, editedOk, needsCorrection: needsCorr, correctlyUnchanged: c("unchanged_ok"), notProcessed: c("not_processed"),
    manual: c("manual"), unsuitable: c("unsuitable"),
    editingSuccessRate: editedOk + needsCorr ? +(editedOk / (editedOk + needsCorr)).toFixed(3) : null,
    vehiclePreservation: { resultsWithZeroChangedPixels: processed.filter((r) => r.changed === 0).length, results: processed.length,
      visualAlterations: rs.filter((r) => r.altered).length },
    falseApprovals: { count: falseApprovals, ofLeastSevere: leastSevere },
    falseRejections: { count: falseRejections, ofCritical: processed.filter((r) => r.verdict === "flagged_critical").length },
    manualInterventionRate: rs.length ? +((needsCorr + c("manual") + c("unsuitable")) / rs.length).toFixed(3) : null,
    callsPerPhoto: rs.length ? +(rs.reduce((s, r) => s + r.calls, 0) / rs.length).toFixed(2) : 0,
  };
}

/** Measured review effort (from opening a photo page to the decision). */
export async function reviewTimes(d: Db) {
  const r = await d.query<{ flagged: boolean | null; verdict: string; review_ms: number }>("SELECT flagged, verdict, review_ms FROM version_reviews WHERE review_ms IS NOT NULL");
  const med = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[s.length >> 1] / 100) / 10; };
  const normal = r.filter((x) => !x.flagged), flagged = r.filter((x) => x.flagged), corr = r.filter((x) => x.verdict !== "acceptable");
  const perPhotoS = r.length ? r.reduce((s, x) => s + x.review_ms, 0) / r.length / 1000 : null;
  return { reviews: r.length, medianSecondsNormal: med(normal.map((x) => x.review_ms)), medianSecondsFlagged: med(flagged.map((x) => x.review_ms)),
    medianSecondsWhenCorrectionNeeded: med(corr.map((x) => x.review_ms)), flaggedShare: r.length ? +(flagged.length / r.length).toFixed(3) : null,
    projectedHours: perPhotoS === null ? null : Object.fromEntries([100, 500, 1000, 5000].map((n) => [n, +(n * perPhotoS / 3600).toFixed(1)])) };
}
