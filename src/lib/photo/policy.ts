// Who may be sent where. A photo leaves this computer only when (1) its authorization allows outside processing and
// (2) it is part of a batch you approved for that service.
import type { Db } from "@/lib/db";

export interface PhotoRow {
  id: string; client_id: string | null; authorization_basis: string; original_path: string; original_name: string;
  sha256: string; tags: string[]; attribution: string | null; width: number | null; height: number | null; status: string; screening?: { verdict?: string; issues?: { label: string; severity: string }[] } | null;
  triage?: { decision?: string; reason?: string } | null;
}

export async function externalAllowed(db: Db, photo: PhotoRow): Promise<{ ok: boolean; reason: string }> {
  if (photo.authorization_basis === "own_photos") return { ok: true, reason: "Your own photo" };
  if (photo.authorization_basis === "test_image") return { ok: true, reason: "Openly licensed test photo (no dealership)" };
  if (!photo.client_id) return { ok: false, reason: "Dealership photo without a client record" };
  const r = await db.query<{ granted: boolean; evidence: string }>(
    `SELECT p.granted, p.evidence FROM permissions p JOIN clients c ON c.dealership_id = p.dealership_id
     WHERE c.id = $1 AND p.scope = 'external_ai' ORDER BY p.recorded_at DESC LIMIT 1`, [photo.client_id]);
  if (!r.length || !r[0].granted) return { ok: false, reason: "The dealership has not given recorded permission for outside AI services" };
  return { ok: true, reason: `Dealership permission: ${r[0].evidence}` };
}

export async function batchCovers(db: Db, batchId: string, photoId: string, op: string): Promise<boolean> {
  const r = await db.query<{ ok: boolean }>(
    `SELECT true ok FROM photo_batches WHERE id = $1 AND status IN ('approved', 'running', 'done') AND $2 = ANY(photo_ids) AND $3 = ANY(operations)`,
    [batchId, photoId, op]);
  return r.length > 0;
}

/** Photos the inventory triage says must stay unchanged are never put in an editing batch (they would only waste
 *  calls and risk changing a photo that is fine). "manual_review" photos are still allowed when you pick them. */
export function skipByTriage(p: PhotoRow): boolean {
  return ["background_ok", "no_external_background", "retake"].includes(p.triage?.decision ?? "");
}

export type BatchKind = "exterior" | "interior" | "reflection";
const CLOSE = ["instrument_cluster", "infotainment", "engine", "detail"];
/** One eligibility rule for every batch type (pure; tested for each kind). A photo goes into a batch only when it is
 *  authorized for outside services, the triage does not say "leave unchanged", it is not an unsuitable original, and
 *  its confirmed type matches the process: exterior batches take confirmed exteriors (and mixed views YOU confirmed),
 *  interior batches take confirmed interiors that are not close-ups. */
export function batchEligible(kind: BatchKind, p: PhotoRow & { shot_type?: string | null; shot_type_source?: string | null; shot_type_confidence?: number | null },
  allowed: { ok: boolean; reason?: string }, settled: boolean): { ok: boolean; reason: string } {
  if (!allowed.ok) return { ok: false, reason: allowed.reason ?? "not authorized for outside services" };
  if (skipByTriage(p)) return { ok: false, reason: `triage: ${p.triage?.decision}` };
  if (p.screening?.verdict === "retake") return { ok: false, reason: "unsuitable original (retake)" };
  const t = p.shot_type ?? null;
  if (!t || !settled) return { ok: false, reason: "photo type not confirmed" };
  if (kind === "exterior") {
    if (t === "exterior") return { ok: true, reason: "exterior" };
    if (t === "mixed" && p.shot_type_source === "manual") return { ok: true, reason: "mixed view confirmed by you" };
    return { ok: false, reason: `${t} photo: never in an exterior batch` };
  }
  if (t === "exterior" || t === "mixed") return { ok: false, reason: `${t} photo: not an interior` };
  if (CLOSE.includes(t)) return { ok: false, reason: "close-up: never edited" };
  return { ok: true, reason: t };
}
