// Discover and Prospects read models. Measured facts, research estimates and unknowns are kept apart so the
// pages can label them; nothing here invents a value.
import type { Db } from "@/lib/db";

export const PAGE = 50;

export interface DiscoverFilters {
  q?: string; state?: string; inv?: string; photo?: string; res?: string; access?: string; status?: string; sort?: string; page?: string;
}

export const INVENTORY_BUCKETS: Record<string, [number, number]> = {
  "<20": [0, 19], "20-39": [20, 39], "40-100": [40, 100], "101-150": [101, 150], ">150": [151, 1e9],
};
export const ACCESS_LABELS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "" }> = {
  allowed: { label: "Website allows automated checks", tone: "ok" },
  access_restricted: { label: "Website restricts automated access: review by hand", tone: "warn" },
  blocked_terms: { label: "Terms of use forbid automated access", tone: "bad" },
  blocked_robots: { label: "robots.txt blocks automated access", tone: "bad" },
  unreachable: { label: "Website did not respond", tone: "warn" },
  inactive_website: { label: "Website appears inactive", tone: "bad" },
  unknown: { label: "Website access not checked", tone: "" },
};
export const TAG_LABELS: Record<string, string> = {
  cluttered_background: "Busy or distracting backgrounds", inconsistent_backgrounds: "Inconsistent backgrounds across vehicles",
  low_resolution: "Small images on the listings", low_photo_count: "Few photos per vehicle", missing_photos: "Vehicles without photos",
  poor_framing: "Poor framing", distracting_items: "Distracting items in shot",
};
export const PIPELINE: Array<[string, string]> = [
  ["new", "New prospect"], ["ready", "Ready to contact"], ["contacted", "Contacted"], ["interested", "Interested"],
  ["proposal_sent", "Proposal sent"], ["follow_up", "Follow-up needed"], ["converted", "Converted to client"], ["not_interested", "Not interested"],
];

/** Learned preferences: +1 for every feature of a dealership or photo you liked or saved, -1 for dislikes and rejections. */
export async function preferenceWeights(db: Db): Promise<Map<string, number>> {
  const rows = await db.query<{ action: string; features: string[] }>("SELECT action, features FROM dealer_feedback");
  const dec = await db.query<{ decision: string; tags: string[] | null; inv: number | null }>(
    `SELECT d.decision, ARRAY(SELECT jsonb_array_elements_text(COALESCE(x.photo_assessment->'measured_tags', '[]'))) tags, x.inventory_size inv
     FROM dealership_decisions d JOIN dealerships x ON x.id = d.dealership_id WHERE d.reason IS NULL OR d.reason NOT LIKE 'original AutoStudio%'`);
  const w = new Map<string, number>();
  const add = (f: string, v: number) => w.set(f, (w.get(f) ?? 0) + v);
  const sign = (a: string) => (/^(photo_)?(like|more_like|save)$/.test(a) ? 1 : /^(photo_)?(dislike|not_interested|unsave)$/.test(a) ? -1 : 0);
  for (const r of rows) { const v = sign(r.action); if (v) for (const f of r.features ?? []) add(f, v); }
  for (const r of dec) {
    const v = r.decision === "saved" ? 1 : r.decision === "rejected" ? -1 : 0;
    if (!v) continue;
    for (const t of r.tags ?? []) add(`tag:${t}`, v);
    if (r.inv != null) for (const [k, [a, b]] of Object.entries(INVENTORY_BUCKETS)) if (r.inv >= a && r.inv <= b) add(`inv:${k}`, v);
  }
  return w;
}

/** SQL expression scoring how well each dealership matches the learned preferences (shown separately from the evidence score). */
function matchSql(w: Map<string, number>, params: unknown[]): string {
  const parts: string[] = [];
  for (const [f, v] of w) {
    if (!v) continue;
    const [kind, val] = [f.slice(0, f.indexOf(":")), f.slice(f.indexOf(":") + 1)];
    if (kind === "tag") { params.push(val); parts.push(`CASE WHEN COALESCE(x.photo_assessment->'measured_tags', '[]') ? $${params.length} THEN ${Math.sign(v) * Math.min(3, Math.abs(v))} ELSE 0 END`); }
    else if (kind === "inv" && INVENTORY_BUCKETS[val]) { const [a, b] = INVENTORY_BUCKETS[val]; parts.push(`CASE WHEN x.inventory_size BETWEEN ${a} AND ${b} THEN ${Math.sign(v) * Math.min(3, Math.abs(v))} ELSE 0 END`); }
    else if (f === "contact:verified") parts.push(`CASE WHEN x.phone_verified THEN ${Math.sign(v)} ELSE 0 END`);
  }
  return parts.length ? `(${parts.join(" + ")})` : "0";
}

export async function discoverList(db: Db, f: DiscoverFilters) {
  const params: unknown[] = []; const where: string[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const status = f.status || "open";
  if (status === "open") where.push("x.stage IN ('discovered', 'qualified')");
  else if (status === "qualified") where.push("x.stage = 'qualified'");
  else if (status === "saved") where.push("x.stage NOT IN ('discovered', 'qualified', 'rejected')");
  else if (status === "rejected") where.push("x.stage = 'rejected'");
  if (f.q) where.push(`(x.name ILIKE ${p(`%${f.q}%`)} OR x.city ILIKE ${p(`%${f.q}%`)} OR x.domain ILIKE ${p(`%${f.q}%`)})`);
  if (f.state) where.push(`upper(x.state) = ${p(f.state.toUpperCase())}`);
  if (f.inv === "unknown") where.push("x.inventory_size IS NULL");
  else if (f.inv && INVENTORY_BUCKETS[f.inv]) where.push(`x.inventory_size BETWEEN ${INVENTORY_BUCKETS[f.inv][0]} AND ${INVENTORY_BUCKETS[f.inv][1]}`);
  if (f.photo === "poor") where.push("((x.photo_assessment->>'cluttered_fraction')::float >= 0.5 OR COALESCE(x.photo_assessment->'measured_tags', '[]') ?| ARRAY['inconsistent_backgrounds', 'distracting_items', 'poor_framing'])");
  else if (f.photo === "measured") where.push("x.photo_assessment ? 'cluttered_fraction'");
  else if (f.photo === "unmeasured") where.push("NOT COALESCE(x.photo_assessment ? 'cluttered_fraction', false)");
  const width = "(x.photo_assessment->'photo_source'->>'best_width')::int";
  if (f.res === "large") where.push(`${width} >= 1000`);
  else if (f.res === "standard") where.push(`${width} BETWEEN 700 AND 999`);
  else if (f.res === "small") where.push(`${width} < 700`);
  else if (f.res === "unknown") where.push(`${width} IS NULL`);
  if (f.access === "allowed") where.push("x.access_status = 'allowed'");
  else if (f.access === "manual") where.push("x.access_status IN ('access_restricted', 'unknown') OR x.access_status IS NULL");
  else if (f.access === "blocked") where.push("x.access_status IN ('blocked_terms', 'blocked_robots', 'inactive_website', 'unreachable')");
  const weights = await preferenceWeights(db);
  const filterParams = [...params];
  const match = matchSql(weights, params);
  const notCar = "(CASE WHEN x.name ~* '(motorcycle|powersport|harley|camper|\\mrv\\M|marine|boat|trailer|golf cart)' THEN 1 ELSE 0 END)";
  const order = f.sort === "match" ? `${notCar}, (${match}) * 8 + COALESCE(x.score, 0) DESC, x.score DESC NULLS LAST` : f.sort === "newest" ? "x.created_at DESC" : f.sort === "inventory" ? "x.inventory_size DESC NULLS LAST" : "x.score DESC NULLS LAST, x.updated_at DESC";
  const page = Math.max(1, Number(f.page) || 1);
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [rows, total, states] = await Promise.all([
    db.query<DiscoverRow>(
      `SELECT x.id, x.name, x.website, x.city, x.state, x.phone, x.phone_verified, x.email, x.inventory_size, x.inventory_source, x.score, x.stage,
         x.recommendation, x.access_status, x.researched_at, x.created_at, jsonb_array_length(x.sources) n_sources,
         x.photo_assessment->'measured_tags' tags, (x.photo_assessment->>'cluttered_fraction')::float cluttered,
         (x.photo_assessment->>'vehicles_analyzed')::int analyzed, ${width} best_width,
         x.research->'photo_problem_tags' research_tags, ${match} match, x.name ~* '(motorcycle|powersport|harley|camper|\\mrv\\M|marine|boat|trailer|golf cart)' not_car
       FROM dealerships x ${w} ORDER BY ${order} LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, params),
    db.query<{ n: number }>(`SELECT count(*)::int n FROM dealerships x ${w}`, filterParams),
    db.query<{ state: string; n: number }>("SELECT upper(state) state, count(*)::int n FROM dealerships WHERE state IS NOT NULL GROUP BY 1 ORDER BY 1"),
  ]);
  const liked = [...weights].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k);
  return { rows, total: Number(total[0]?.n ?? 0), page, pages: Math.max(1, Math.ceil(Number(total[0]?.n ?? 0) / PAGE)), states, liked };
}

export interface DiscoverRow {
  id: string; name: string; website: string | null; city: string | null; state: string | null; phone: string | null; phone_verified: boolean;
  email: string | null; inventory_size: number | null; inventory_source: string | null; score: number | null; stage: string;
  recommendation: { reasons?: string[] }; access_status: string | null; researched_at: string | null; created_at: string; n_sources: number;
  tags: string[] | null; cluttered: number | null; analyzed: number | null; best_width: number | null; research_tags: string[] | null; match: number; not_car: boolean;
}

/** "counted" when AutoStudio counted the listings itself, "estimate" when it came from research, null when unknown. */
export function inventoryKind(size: number | null, source: string | null): "counted" | "estimate" | null {
  if (size == null) return null;
  return source && /counted by AutoStudio/i.test(source) ? "counted" : "estimate";
}

export async function prospectProfile(db: Db, id: string) {
  const [x] = await db.query<Record<string, unknown> & { id: string; name: string }>("SELECT * FROM dealerships WHERE id = $1", [id]);
  if (!x) return null;
  const [log, tasks, listings, perms, decisions, portfolio] = await Promise.all([
    db.query<{ id: number; channel: string; outcome: string | null; notes: string | null; created_at: string }>(
      "SELECT id, channel, outcome, notes, created_at FROM contact_log WHERE dealership_id = $1 ORDER BY created_at DESC LIMIT 50", [id]),
    db.query<{ id: string; title: string; due_at: string | null; done_at: string | null }>(
      "SELECT id, title, due_at, done_at FROM tasks WHERE dealership_id = $1 ORDER BY done_at NULLS FIRST, due_at NULLS LAST LIMIT 20", [id]),
    db.query<{ id: string; title: string | null; listing_url: string | null; photo_count: number | null; price: number | null; photo_urls: string[] }>(
      "SELECT id, title, listing_url, photo_count, price, photo_urls FROM dealer_listings WHERE dealership_id = $1 ORDER BY demo_score DESC NULLS LAST, found_at DESC LIMIT 6", [id]),
    db.query<{ scope: string; granted: boolean; evidence: string; recorded_at: string }>(
      "SELECT DISTINCT ON (scope) scope, granted, evidence, recorded_at FROM permissions WHERE dealership_id = $1 ORDER BY scope, recorded_at DESC", [id]),
    db.query<{ decision: string; reason: string | null; created_at: string }>(
      "SELECT decision, reason, created_at FROM dealership_decisions WHERE dealership_id = $1 ORDER BY created_at DESC LIMIT 10", [id]),
    db.query<{ n: number }>("SELECT count(*)::int n FROM portfolio_items"),
  ]);
  const listingCount = Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM dealer_listings WHERE dealership_id = $1", [id]))[0].n);
  return { x, log, tasks, listings, listingCount, perms, decisions, portfolioCount: Number(portfolio[0]?.n ?? 0) };
}

export async function pipelineCounts(db: Db) {
  const r = await db.query<{ pipeline: string; n: number }>(
    "SELECT pipeline, count(*)::int n FROM dealerships WHERE pipeline IS NOT NULL GROUP BY 1");
  return Object.fromEntries(r.map((x) => [x.pipeline, Number(x.n)])) as Record<string, number>;
}

export async function prospectList(db: Db, step?: string, q?: string) {
  const params: unknown[] = []; const where = ["x.pipeline IS NOT NULL"];
  if (step) { params.push(step); where.push(`x.pipeline = $${params.length}`); }
  else where.push("x.pipeline NOT IN ('converted', 'not_interested')");
  if (q) { params.push(`%${q}%`); where.push(`(x.name ILIKE $${params.length} OR x.city ILIKE $${params.length})`); }
  return db.query<{ id: string; name: string; city: string | null; state: string | null; phone: string | null; phone_verified: boolean; pipeline: string;
    next_follow_up: string | null; last_contact: string | null; score: number | null }>(
    `SELECT x.id, x.name, x.city, x.state, x.phone, x.phone_verified, x.pipeline, x.next_follow_up, x.score,
       (SELECT max(created_at) FROM contact_log c WHERE c.dealership_id = x.id) last_contact
     FROM dealerships x WHERE ${where.join(" AND ")} ORDER BY x.next_follow_up NULLS LAST, x.score DESC NULLS LAST LIMIT 200`, params);
}
