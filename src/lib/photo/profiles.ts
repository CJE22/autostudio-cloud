// Versioned photography settings (AutoLearn). One profile is active and used for every new result. A draft is tried
// side by side on photos; it can only be activated after it was validated on photos that were NOT used to design it,
// and on every regression case (mistakes you rejected before). The previous profile stays available for undo.
import type { Db } from "@/lib/db";

export type Framing = { fill?: number; minVehicleShare?: number; groundAt?: number; minMargin?: number };
export interface Profile { version: number; name: string; status: "draft" | "active" | "retired"; based_on: number | null; reason: string | null;
  design_photo_ids: string[]; validation: Validation | null; created_at: string; activated_at: string | null;
  params: { framing?: Framing; backgrounds?: string[]; shadowStyle?: string; shadow?: { default?: string; byBackground?: Record<string, string> } } }
/** Anti-overfitting: about 30% of the library is a fixed HOLDOUT (decided by the photo id, never by results).
 *  AutoLearn never learns from holdout reviews, and a version must also pass on holdout photos. */
export function isHoldout(photoId: string): boolean {
  let h = 2166136261; for (const c of photoId) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100) < 30;
}

export interface Validation { photoIds: string[]; approved: number; rejected: number; regressionChecked: number; regressionFailed: number; by: string; at: string; note?: string; types?: string[]; completeSets?: string[]; holdoutApproved?: number }

export async function activeProfile(db: Db): Promise<Profile> {
  const r = await db.query<Profile>("SELECT * FROM photo_profiles WHERE status = 'active'");
  if (!r[0]) return { version: 4, name: "v4", status: "active", based_on: null, reason: null, design_photo_ids: [], validation: null, created_at: "", activated_at: null,
    params: { framing: { fill: 0.78, minVehicleShare: 0.62, groundAt: 0.84 }, backgrounds: ["showroom-gray", "white-cove", "dark-showroom"] } };
  return r[0];
}
export async function profile(db: Db, version: number): Promise<Profile | null> {
  return (await db.query<Profile>("SELECT * FROM photo_profiles WHERE version = $1", [version]))[0] ?? null;
}
export async function profiles(db: Db): Promise<Profile[]> {
  return db.query<Profile>("SELECT * FROM photo_profiles ORDER BY version DESC");
}

/** Validation rule: at least 4 photos that were not used to design the draft, all of which you approved, and no
 *  regression case that fails again. Returns the reasons it is not yet allowed. */
export function validationProblems(p: Profile, v: Validation | null): string[] {
  const out: string[] = [];
  if (!v) return ["Not validated yet."];
  const fresh = v.photoIds.filter((id) => !p.design_photo_ids.includes(id));
  // four good photos prove little: the library grows, and a version must hold across vehicle types and whole sets
  if (fresh.length < 8) out.push(`Needs at least 8 approved validation photos that were not used to design it (has ${fresh.length}).`);
  const types = v.types ?? [];
  if (types.length < 3) out.push(`Approved validation must cover sedan, SUV and pickup (has ${types.length ? types.join(", ") : "none"}).`);
  if (!(v.completeSets ?? []).length) out.push("Needs one complete vehicle set (every angle) approved.");
  if ((v.holdoutApproved ?? 0) < 3) out.push(`Needs at least 3 approved HOLDOUT photos (never used for learning) (has ${v.holdoutApproved ?? 0}).`);
  if (v.rejected > 0) out.push(`${v.rejected} validation result(s) were rejected.`);
  if (v.regressionFailed > 0) out.push(`${v.regressionFailed} previously fixed mistake(s) came back.`);
  return out;
}

/** Validation from YOUR reviews of this profile's results: photos (not used to design it) with an approved result,
 *  photos with a rejected one, and the regression cases. */
export async function computeValidation(db: Db, p: Profile): Promise<Validation> {
  const rows = await db.query<{ photo_id: string; verdict: string }>(
    `SELECT v.photo_id, r.verdict FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id
     WHERE (v.params->>'profileVersion')::int = $1`, [p.version]);
  const fresh = rows.filter((r) => !p.design_photo_ids.includes(r.photo_id));
  const approvedIds = [...new Set(fresh.filter((r) => r.verdict === "acceptable").map((r) => r.photo_id))];
  const rejected = new Set(fresh.filter((r) => r.verdict === "unacceptable").map((r) => r.photo_id)).size;
  const cases = await db.query<{ photo_id: string }>("SELECT DISTINCT photo_id FROM regression_cases");
  let checked = 0, failed = 0;
  for (const c of cases) {
    const v = rows.filter((r) => r.photo_id === c.photo_id);
    if (!v.length) continue;
    checked++;
    if (!v.some((r) => r.verdict === "acceptable")) failed++;
  }
  const missing = cases.length - checked;
  const tagRows = approvedIds.length ? await db.query<{ id: string; tags: string[] }>("SELECT id, tags FROM photos WHERE id = ANY($1::uuid[])", [approvedIds]) : [];
  const typeOf = (t: string) => ({ sedan: "sedan", suv: "suv", SUV: "suv", pickup: "pickup", truck: "pickup" } as Record<string, string>)[t];
  const types = [...new Set(tagRows.flatMap((r) => r.tags.map(typeOf).filter(Boolean) as string[]))];
  const sets = [...new Set(tagRows.flatMap((r) => r.tags.filter((t) => t.startsWith("gallery:"))))];
  const completeSets: string[] = [];
  for (const g of sets) {
    const all = await db.query<{ id: string }>("SELECT id FROM photos WHERE $1 = ANY(tags)", [g]);
    if (all.every((x) => approvedIds.includes(x.id))) completeSets.push(g);
  }
  return { types, completeSets, holdoutApproved: approvedIds.filter(isHoldout).length, photoIds: approvedIds, approved: approvedIds.length, rejected, regressionChecked: checked, regressionFailed: failed + missing, by: "casey", at: new Date().toISOString(),
    note: missing ? `${missing} regression case(s) not yet reviewed with this profile` : undefined };
}

export async function activate(db: Db, version: number): Promise<void> {
  const p = await profile(db, version);
  if (!p) throw new Error("Profile not found.");
  if (p.status === "active") return;
  const v = p.activated_at ? null : await computeValidation(db, p);
  if (v) await db.query("UPDATE photo_profiles SET validation = $2 WHERE version = $1", [version, JSON.stringify(v)]);
  const problems = p.activated_at ? [] : validationProblems(p, v);
  // undo (going back to a profile that was active before) needs no new validation
  if (problems.length) throw new Error(problems.join(" "));
  await db.query("UPDATE photo_profiles SET status = 'retired' WHERE status = 'active'");
  await db.query("UPDATE photo_profiles SET status = 'active', activated_at = COALESCE(activated_at, now()) WHERE version = $1", [version]);
}
