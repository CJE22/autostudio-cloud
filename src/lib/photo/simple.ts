// Simple Production Mode data: per photo of a gallery, its original and newest finished result (Photoroom-native or
// AutoStudio), with the latest decision.
import type { Db } from "@/lib/db";

export type SimpleRow = { id: string; name: string; original_path: string; shot_type: string | null; width: number; height: number;
  shot_type_source: string | null; shot_type_confidence: number | null; version_id: string | null; path: string | null; provider: string | null; sandbox: boolean | null; checks: { frame?: { ox: number; oy: number; W: number; H: number }; flags?: { code: string; severity: string; label?: string }[] } | null;
  verdict: string | null; uncertainty: string | null; rf_flags: string[] | null; background: string | null };

/** preferred: the background the dealer chose; a result on it is shown before results on other backgrounds of the same
 *  photo (a portfolio test makes all four from one paid call). Interiors use the matching studio. Paid results come
 *  before sandbox tests. */
export async function simpleGallery(d: Db, tag: string, preferred = "light_gray"): Promise<SimpleRow[]> {
  const { INTERIOR_STUDIO } = await import("@/lib/photo/production");
  const { ENV } = await import("@/lib/photo/environments");
  return d.query<SimpleRow>(`
    SELECT p.id, p.original_name name, p.original_path, p.shot_type, p.shot_type_source, p.shot_type_confidence, p.width, p.height, v.id version_id, v.path, v.provider, v.sandbox, v.checks, v.background,
      (SELECT r.verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY r.created_at DESC LIMIT 1) verdict,
      COALESCE((SELECT m.uncertainty::text FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom'),
        (SELECT pv.params->>'uncertainty' FROM photo_versions pv WHERE pv.photo_id = p.id AND pv.provider LIKE 'photoroom-%-hd-shadow-padded' AND pv.params ? 'uncertainty' ORDER BY pv.created_at DESC LIMIT 1)) uncertainty,
      (SELECT c.flags FROM outline_checks c WHERE c.photo_id = p.id AND c.model = 'rfdetr-seg-medium') rf_flags
    FROM photos p LEFT JOIN LATERAL (SELECT id, path, provider, sandbox, checks, params->>'background' background FROM photo_versions
      WHERE photo_id = p.id AND provider IN ('photoroom-native', 'hybrid-photoroom-shadow', 'original-unchanged', 'simulated', 'interior-background', 'environment', 'autoscene')
      ORDER BY sandbox, (COALESCE(params->>'background', '') IN ($2, $3)) DESC, created_at DESC LIMIT 1) v ON true
    WHERE $1 = ANY(p.tags) ORDER BY p.original_name`, [tag, preferred, ENV[preferred] ? preferred : INTERIOR_STUDIO[preferred] ?? "soft-gray-booth"]);
}
