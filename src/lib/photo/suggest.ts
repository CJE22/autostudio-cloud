// AutoLearn suggestions: from the flaws you tick in reviews, propose the ONE next change most likely to fix them.
// Suggestions are only proposals: a draft is made from one only when you click it, and it still has to be validated
// on photos it was not designed on before it can be used.
import type { Db } from "@/lib/db";

export interface Suggestion { flaw: string; count: number; share: number; change: string; why: string; part?: "shadow" | "framing" | "backgrounds"; params?: Record<string, unknown> }

const NEXT_STRONGER: Record<string, string> = { soft_light: "soft_studio", soft_studio: "medium_studio", medium_studio: "contact" };
const NEXT_SOFTER: Record<string, string> = { contact: "medium_studio", medium_studio: "soft_studio", soft_studio: "soft_light" };

/** Pure rule set (tested): flaw counts over N reviewed results of one profile -> suggestions, strongest first. */
export function suggestFrom(counts: Record<string, number>, reviewed: number, p: { shadow?: { default?: string }; framing?: { fill?: number } }): Suggestion[] {
  const out: Suggestion[] = [];
  if (reviewed < 3) return out; // too few reviews to learn from
  const share = (k: string) => (counts[k] ?? 0) / reviewed;
  const style = p.shadow?.default ?? "auto", fill = p.framing?.fill ?? 0.86;
  const add = (flaw: string, s: Omit<Suggestion, "flaw" | "count" | "share">) => { if (share(flaw) >= 0.25) out.push({ flaw, count: counts[flaw], share: +share(flaw).toFixed(2), ...s }); };
  if (NEXT_STRONGER[style]) add("floating", { change: `Shadow: ${style} → ${NEXT_STRONGER[style]}`, why: "Vehicles were marked as floating: a firmer Photoroom contact shadow grounds them.", part: "shadow", params: { shadow: { ...p.shadow, default: NEXT_STRONGER[style] } } });
  if (NEXT_SOFTER[style]) add("shadow_wrong", { change: `Shadow: ${style} → ${NEXT_SOFTER[style]}`, why: "Shadows were marked wrong; with an already firm style the usual cause is too dark/heavy.", part: "shadow", params: { shadow: { ...p.shadow, default: NEXT_SOFTER[style] } } });
  add("cut_off", { change: `Vehicle width: ${Math.round(fill * 100)}% → ${Math.round((fill - 0.03) * 100)}%`, why: "Results were marked cut off: a little more margin.", part: "framing", params: { framing: { fill: +(fill - 0.03).toFixed(2) } } });
  add("halo", { change: "Look at edge decontamination on dark studios", why: "Halo is an edge problem, not a setting: needs an engine change and a regression case.", });
  add("background_on_vehicle", { change: "Check the ground correction on these photos (red overlay)", why: "Old ground left on the vehicle: each case should become a regression case.", });
  add("perspective", { change: "Review horizon height for these camera angles", why: "Floor/horizon marked wrong: the studio's horizon setting needs adjusting for low/high cameras." });
  return out.sort((a, b) => b.share - a.share);
}

export async function suggestionsFor(db: Db, version: number, params: Record<string, unknown>): Promise<{ reviewed: number; suggestions: Suggestion[] }> {
  const { isHoldout } = await import("@/lib/photo/profiles");
  const all = await db.query<{ flaws: string[]; photo_id: string }>(
    `SELECT r.flaws, v.photo_id FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id WHERE (v.params->>'profileVersion')::int = $1`, [version]);
  const rows = all.filter((r) => !isHoldout(r.photo_id)); // learn only from the training part of the library
  const counts: Record<string, number> = {};
  for (const r of rows) for (const f of r.flaws ?? []) counts[f] = (counts[f] ?? 0) + 1;
  return { reviewed: rows.length, suggestions: suggestFrom(counts, rows.length, params as { shadow?: { default?: string }; framing?: { fill?: number } }) };
}

type Flag = { code: string; severity?: string };
const codesOf = (checks: { flags?: Flag[]; analysis?: { flags?: Flag[] } } | null) =>
  new Set([...(checks?.flags ?? []), ...(checks?.analysis?.flags ?? [])].filter((f) => f.severity !== "info" && f.code !== "sandbox_watermark").map((f) => f.code));

/** Pure (tested): per-photo finding sets of a draft vs its base -> findings that appear only with the draft (new
 *  problems) and those that disappear (fixed), counted over photos rendered with both. */
export function compareFindings(draft: Map<string, Set<string>>, base: Map<string, Set<string>>) {
  const added: Record<string, number> = {}, fixed: Record<string, number> = {};
  let photos = 0;
  for (const [photo, d] of draft) {
    const b = base.get(photo); if (!b) continue; photos++;
    for (const c of d) if (!b.has(c)) added[c] = (added[c] ?? 0) + 1;
    for (const c of b) if (!d.has(c)) fixed[c] = (fixed[c] ?? 0) + 1;
  }
  return { photos, added, fixed };
}

/** Automatic findings of one profile's results (recurring = on at least 25% of them), per photo for comparisons. */
export async function autoFindings(db: Db, version: number) {
  const rows = await db.query<{ photo_id: string; checks: { flags?: Flag[]; analysis?: { flags?: Flag[] } } }>(
    `SELECT photo_id, jsonb_build_object('flags', checks->'flags', 'analysis', jsonb_build_object('flags', checks->'analysis'->'flags')) checks
     FROM photo_versions WHERE provider = 'hybrid-photoroom-shadow' AND COALESCE((params->>'profileVersion')::int, 4) = $1`, [version]);
  const perPhoto = new Map<string, Set<string>>(), counts: Record<string, number> = {};
  for (const r of rows) {
    const c = codesOf(r.checks);
    perPhoto.set(r.photo_id, new Set([...(perPhoto.get(r.photo_id) ?? []), ...c]));
    for (const k of c) counts[k] = (counts[k] ?? 0) + 1;
  }
  const recurring = Object.entries(counts).filter(([, n]) => n / Math.max(1, rows.length) >= 0.25).sort((a, b) => b[1] - a[1]);
  return { results: rows.length, recurring, perPhoto };
}
