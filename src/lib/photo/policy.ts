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
