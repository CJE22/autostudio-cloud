// AutoLearn: orders dealerships by how well they fit what you look for. It is not a model: it is your stated profile
// (fixed weights) plus small adjustments counted from your own decisions (saves, likes, passes, rejections).
// Factual tiers never depend on it. evaluate() measures, with leave-one-out, whether it actually puts the
// dealerships you saved above the ones you rejected; nothing claims it works without that measurement.
import type { Db } from "@/lib/db";

/** Your stated profile (23 Dec 2026): what makes a dealership attractive, using only facts known before you look. */
export const PROFILE: Record<string, number> = {
  "tag:cluttered_background": 2, "tag:inconsistent_backgrounds": 2, "bg:clean_measured": -3,
  "res:large": 2, "res:small": -2, "tag:low_resolution": -1, "tag:low_photo_count": -1,
  "inv:<20": -2, "inv:20-39": 1, "inv:40-100": 2, "inv:101-150": 2, "inv:>150": 1, "contact:verified": 1,
};
export const PROFILE_LABELS: Record<string, string> = {
  "tag:cluttered_background": "busy or distracting backgrounds (measured before your review)", "tag:inconsistent_backgrounds": "inconsistent presentation",
  "bg:clean_measured": "already clean or studio backgrounds", "res:large": "large original photos (1000 px+)", "res:standard": "standard-size photos",
  "res:small": "small original photos", "tag:low_resolution": "small listing images", "tag:low_photo_count": "few photos per vehicle",
  "inv:<20": "fewer than 20 vehicles", "inv:20-39": "20–39 vehicles", "inv:40-100": "40–100 vehicles", "inv:101-150": "101–150 vehicles", "inv:>150": "more than 150 vehicles",
  "contact:verified": "phone confirmed on their website",
};

export interface Dealer { id: string; inventory_size: number | null; state: string | null; phone_verified: boolean; pa: Record<string, unknown> | null; prev: Record<string, unknown> | null; score: number | null }

/** Features known BEFORE your visual review (a review's own judgement is never used to rank, so there is no leakage). */
export function features(x: Dealer): string[] {
  const a = (x.pa?.clutter_method === "visual" ? x.prev : x.pa) ?? {};
  const f = new Set<string>(((a.measured_tags as string[] | undefined) ?? []).map((t) => `tag:${t}`));
  const studio = Number(a.studio_fraction ?? NaN), clut = Number(a.cluttered_fraction ?? NaN);
  if (studio >= 0.8 || clut < 0.25) f.add("bg:clean_measured");
  const w = Number((x.pa?.photo_source as { best_width?: number } | undefined)?.best_width ?? NaN);
  if (w) f.add(w >= 1000 ? "res:large" : w >= 700 ? "res:standard" : "res:small");
  const n = x.inventory_size;
  if (n != null) f.add(n < 20 ? "inv:<20" : n < 40 ? "inv:20-39" : n <= 100 ? "inv:40-100" : n <= 150 ? "inv:101-150" : "inv:>150");
  if (x.phone_verified) f.add("contact:verified");
  if (x.state) f.add(`state:${x.state.toUpperCase()}`);
  return [...f];
}

const POS = /^(photo_|review_)?(like|more_like|save)$/, NEG = /^(photo_|review_)?(dislike|not_interested|unsave|pass)$/;
const DEALER_SQL = `SELECT x.id, x.inventory_size, x.state, x.phone_verified, x.photo_assessment pa, x.research->'previous_assessment' prev, x.score FROM dealerships x`;

/** Your decisions per dealership: +1 per save/like, -1 per pass/rejection/dislike (maybes count 0). */
export async function labels(db: Db): Promise<Map<string, number>> {
  const m = new Map<string, number>(); const add = (id: string | null, v: number) => { if (id && v) m.set(id, (m.get(id) ?? 0) + v); };
  for (const r of await db.query<{ id: string | null; action: string }>("SELECT dealership_id id, action FROM dealer_feedback")) add(r.id, POS.test(r.action) ? 1 : NEG.test(r.action) ? -1 : 0);
  for (const r of await db.query<{ id: string; decision: string }>("SELECT dealership_id id, decision FROM dealership_decisions")) add(r.id, r.decision === "saved" ? 1 : r.decision === "rejected" ? -1 : 0);
  for (const r of await db.query<{ id: string; stage: string }>("SELECT id, stage FROM dealerships WHERE NOT is_test AND stage NOT IN ('discovered', 'qualified')")) add(r.id, r.stage === "rejected" ? -1 : 1);
  const test = new Set((await db.query<{ id: string }>("SELECT id FROM dealerships WHERE is_test")).map((r) => r.id));
  for (const id of test) m.delete(id);
  return new Map([...m].filter(([, v]) => v !== 0).map(([k, v]) => [k, Math.sign(v)]));
}

/** Learned adjustment per feature: how much more often you saved dealerships with it than your overall save rate
 *  (smoothed, so a feature seen once or twice barely moves anything). Range about -2..+2. */
export function learn(rows: Array<{ label: number; f: string[] }>): Map<string, number> {
  const pos = rows.filter((r) => r.label > 0).length, base = rows.length ? pos / rows.length : 0.5;
  const c = new Map<string, [number, number]>();
  for (const r of rows) for (const f of r.f) { const v = c.get(f) ?? [0, 0]; v[r.label > 0 ? 0 : 1]++; c.set(f, v); }
  const w = new Map<string, number>();
  for (const [f, [p, n]] of c) w.set(f, 4 * ((p + base * 4) / (p + n + 4) - base));
  return w;
}
export const scoreProfile = (f: string[]) => f.reduce((s, k) => s + (PROFILE[k] ?? 0), 0);
export const scoreLearned = (w: Map<string, number>, f: string[]) => f.reduce((s, k) => s + (w.get(k) ?? 0), 0);

/** Area under the curve: the chance that a random saved dealership ranks above a random rejected one (0.5 = no better than chance). */
export function auc(scored: Array<{ label: number; s: number }>) {
  const p = scored.filter((r) => r.label > 0), n = scored.filter((r) => r.label < 0);
  if (!p.length || !n.length) return null;
  let wins = 0; for (const a of p) for (const b of n) wins += a.s > b.s ? 1 : a.s === b.s ? 0.5 : 0;
  const A = wins / (p.length * n.length);
  // Hanley & McNeil standard error
  const q1 = A / (2 - A), q2 = (2 * A * A) / (1 + A);
  const se = Math.sqrt((A * (1 - A) + (p.length - 1) * (q1 - A * A) + (n.length - 1) * (q2 - A * A)) / (p.length * n.length));
  return { auc: A, low: Math.max(0, A - 1.96 * se), high: Math.min(1, A + 1.96 * se) };
}

export interface Evaluation {
  n: number; saved: number; rejected: number;
  profile: ReturnType<typeof auc>; learned: ReturnType<typeof auc>; combined: ReturnType<typeof auc>; evidence: ReturnType<typeof auc>;
  topHalf: number | null; bottomHalf: number | null; mode: "combined" | "profile"; verdict: string; weights: Array<[string, number]>;
}

/** Leave-one-out test on your own decisions: each dealership is scored with what was learned from all the others. */
export async function evaluate(db: Db): Promise<Evaluation> {
  const lab = await labels(db);
  const dealers = lab.size ? await db.query<Dealer>(`${DEALER_SQL} WHERE x.id = ANY($1::uuid[])`, [[...lab.keys()]]) : [];
  const rows = dealers.map((d) => ({ id: d.id, label: lab.get(d.id)!, f: features(d), evidence: Number(d.score ?? 0) }));
  const all = learn(rows);
  const scored = rows.map((r) => {
    const w = learn(rows.filter((o) => o.id !== r.id));
    const l = scoreLearned(w, r.f), p = scoreProfile(r.f);
    return { label: r.label, p, l, c: p + l, e: r.evidence };
  });
  const res = {
    profile: auc(scored.map((r) => ({ label: r.label, s: r.p }))), learned: auc(scored.map((r) => ({ label: r.label, s: r.l }))),
    combined: auc(scored.map((r) => ({ label: r.label, s: r.c }))), evidence: auc(scored.map((r) => ({ label: r.label, s: r.e }))),
  };
  const sorted = [...scored].sort((a, b) => b.c - a.c), half = Math.floor(sorted.length / 2);
  const rate = (xs: typeof scored) => (xs.length ? xs.filter((r) => r.label > 0).length / xs.length : null);
  const saved = rows.filter((r) => r.label > 0).length, rejected = rows.length - saved;
  // learning is only switched on when it measurably beats your stated profile alone
  const useCombined = !!res.combined && !!res.profile && res.combined.low > 0.5 && res.combined.auc > res.profile.auc + 0.02 && saved >= 10 && rejected >= 10;
  const pct = (a: ReturnType<typeof auc>) => (a ? `${Math.round(a.auc * 100)}%` : "—");
  const verdict = saved < 10 || rejected < 10
    ? `Not enough decisions to tell yet (${saved} saved, ${rejected} rejected; at least 10 of each are needed). Ordering uses your stated profile only.`
    : useCombined ? `Learning helps: with it, a saved dealership ranks above a rejected one ${pct(res.combined)} of the time, against ${pct(res.profile)} for your stated profile alone. Ordering uses both.`
    : `No measurable benefit yet: with learning ${pct(res.combined)}, your stated profile alone ${pct(res.profile)} (50% = chance). Ordering uses your stated profile only.`;
  return { n: rows.length, saved, rejected, ...res, topHalf: rate(sorted.slice(0, half)), bottomHalf: rate(sorted.slice(half)),
    mode: useCombined ? "combined" : "profile", verdict, weights: [...all].sort((a, b) => b[1] - a[1]) };
}

/** Fit score for ordering (higher = closer to what you look for), using the mode the evaluation chose. */
export async function fitScorer(db: Db): Promise<(d: Dealer) => number> {
  const ev = await evaluate(db);
  if (ev.mode === "profile") return (d) => scoreProfile(features(d));
  const lab = await labels(db);
  const dealers = await db.query<Dealer>(`${DEALER_SQL} WHERE x.id = ANY($1::uuid[])`, [[...lab.keys()]]);
  const w = learn(dealers.map((d) => ({ label: lab.get(d.id)!, f: features(d) })));
  return (d) => { const f = features(d); return scoreProfile(f) + scoreLearned(w, f); };
}
export { DEALER_SQL };
