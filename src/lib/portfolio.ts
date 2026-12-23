// Portfolio: genuine, approved, non-sandbox before-and-after results only. A dealer's own photos appear only when
// that dealer's "publishing" permission is recorded with evidence. Watermarked tests and generated images never do.
import type { Db } from "@/lib/db";

export const VEHICLE_TYPES = ["sedan", "suv", "truck", "coupe", "van", "other"] as const;
export const VIEWS = ["exterior", "interior", "detail"] as const;
const BLOCKED_PROVIDERS = ["original-unchanged", "simulated"];

export interface Candidate { version_id: string; photo_id: string; name: string; before: string; after: string; provider: string; basis: string; attribution: string | null;
  gallery: string | null; shot_type: string | null; client: string | null; publishable: boolean; why: string }

const ELIGIBLE = `v.review = 'approved' AND NOT v.sandbox AND v.provider <> ALL($1::text[]) AND v.provider NOT LIKE '%generat%' AND v.path NOT LIKE '%watermark%'`;

/** Open licences that allow commercial use AND edited versions (attribution shown; CC BY-SA edits stay CC BY-SA). */
export function openLicence(attribution: string | null): string | null {
  const a = attribution ?? "";
  if (/\bNC\b|non-?commercial|\bND\b|no ?deriv/i.test(a)) return null;
  const m = a.match(/CC BY-SA [0-9.]+|CC BY [0-9.]+|CC0|public domain/i);
  return m ? m[0] : null;
}

function publishable(basis: string, perm: boolean | null, attribution: string | null = null): [boolean, string] {
  if (basis === "own_photos") return [true, "your own photo"];
  if (basis === "test_image") { const l = openLicence(attribution); return l ? [true, `openly licensed (${l}); attribution shown`] : [false, "licence does not clearly allow commercial use of edited versions"]; }
  if (perm) return [true, "dealer's publishing permission recorded"];
  return [false, "dealer photo: record the dealer's publishing permission first"];
}

export async function portfolioCandidates(db: Db): Promise<Candidate[]> {
  const rows = await db.query<Omit<Candidate, "publishable" | "why"> & { perm: boolean | null }>(
    `SELECT DISTINCT ON (v.photo_id, v.params->>'background') v.id version_id, p.id photo_id, p.original_name name, p.original_path before, v.path after, v.provider, p.authorization_basis basis,
       p.attribution, (SELECT t FROM unnest(p.tags) t WHERE t LIKE 'gallery:%' LIMIT 1) gallery, p.shot_type, x.name client,
       (SELECT q.granted FROM permissions q WHERE q.dealership_id = c.dealership_id AND q.scope = 'publishing' ORDER BY q.recorded_at DESC LIMIT 1) perm
     FROM photo_versions v JOIN photos p ON p.id = v.photo_id LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id
     WHERE ${ELIGIBLE} AND NOT EXISTS (SELECT 1 FROM portfolio_items i WHERE i.after_version_id = v.id)
     ORDER BY v.photo_id, v.params->>'background', v.created_at DESC LIMIT 400`, [BLOCKED_PROVIDERS]);
  return rows.map((r) => { const [ok, why] = publishable(r.basis, r.perm, r.attribution); return { ...r, publishable: ok, why }; });
}

export async function portfolioItems(db: Db, f: { type?: string; view?: string; bg?: string } = {}) {
  const where = ["TRUE"]; const params: unknown[] = [];
  if (f.type) { params.push(f.type); where.push(`i.vehicle_type = $${params.length}`); }
  if (f.view) { params.push(f.view); where.push(`i.view = $${params.length}`); }
  if (f.bg) { params.push(f.bg); where.push(`i.background = $${params.length}`); }
  return db.query<{ id: string; caption: string | null; vehicle_type: string | null; view: string | null; background: string | null; before: string; after: string;
    attribution: string | null; basis: string; gallery_tag: string | null; photo_id: string; name: string }>(
    `SELECT i.id, i.caption, i.vehicle_type, i.view, i.background, p.original_path before, v.path after, p.attribution, i.permission_basis basis, i.gallery_tag, p.id photo_id, p.original_name name
     FROM portfolio_items i JOIN photo_versions v ON v.id = i.after_version_id JOIN photos p ON p.id = i.before_photo_id
     WHERE ${where.join(" AND ")} AND v.review = 'approved' AND NOT v.sandbox ORDER BY i.position, i.created_at`, params);
}

export async function addToPortfolio(db: Db, versionId: string, o: { vehicle_type: string; view: string; caption: string | null }) {
  const c = (await portfolioCandidates(db)).find((x) => x.version_id === versionId);
  if (!c) throw new Error("Only approved, non-sandbox results that are not already in the portfolio can be added.");
  if (!c.publishable) throw new Error(c.why);
  const bg = (await db.query<{ bg: string | null }>("SELECT params->>'background' bg FROM photo_versions WHERE id = $1", [versionId]))[0]?.bg ?? null;
  await db.query(`INSERT INTO portfolio_items (before_photo_id, after_version_id, caption, vehicle_type, view, background, gallery_tag, permission_basis, published)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true) ON CONFLICT (after_version_id) DO NOTHING`,
    [c.photo_id, versionId, o.caption, VEHICLE_TYPES.includes(o.vehicle_type as never) ? o.vehicle_type : "other", VIEWS.includes(o.view as never) ? o.view : (c.shot_type === "exterior" ? "exterior" : "interior"),
     bg, c.gallery, c.basis]);
}

/** Adds every approved, publishable result of one vehicle gallery (all backgrounds) in one step. */
export async function addGalleryToPortfolio(db: Db, tag: string, vehicleType: string) {
  const cands = (await portfolioCandidates(db)).filter((c) => c.gallery === tag && c.publishable);
  for (const c of cands) await addToPortfolio(db, c.version_id, { vehicle_type: vehicleType, view: c.shot_type === "exterior" ? "exterior" : "interior", caption: null });
  return cands.length;
}
