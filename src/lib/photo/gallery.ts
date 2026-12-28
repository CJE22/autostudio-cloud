// Gallery consistency (AutoQuality for complete vehicle sets): the same vehicle from several angles must look like one
// professional shoot: same studio, same floor and horizon height, same camera-height impression, similar vehicle size,
// similar shadow, nothing cropped. Measured from each result's own report; no new image processing.
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { abs } from "@/lib/photo/storage";

export interface GalleryItem { photoId: string; name: string; angle: string; versionId: string | null; path: string | null; studio: string | null;
  shadowStyle: string | null; sandbox: boolean; m: { width: number; height: number; ground: number; horizon: number; left: number; right: number; top: number; critical?: boolean } | null; flags: string[];
  shadow?: { dx: number; dy: number; spread: number; intensity: number; softness: number } | null }
export interface GalleryCheck { code: string; severity: "warning" | "info"; text: string }

const stats = (xs: number[]) => { const n = xs.length, mean = xs.reduce((a, b) => a + b, 0) / Math.max(1, n);
  return { mean, max: n ? Math.max(...xs) : 0, spread: n ? Math.max(...xs) - Math.min(...xs) : 0 }; };

/** Pure (tested): consistency findings for one set rendered in one studio. */
export function checkGallery(items: Pick<GalleryItem, "m" | "studio" | "shadowStyle" | "angle" | "shadow">[]): GalleryCheck[] {
  const out: GalleryCheck[] = [];
  // an angle whose original is unsuitable (cut off, another vehicle merged in) needs a reshoot; it is listed and left
  // out of the consistency comparison so it does not pull the set's measurements
  const bad = items.filter((i) => i.m?.critical);
  if (bad.length) out.push({ code: "retake_angles", severity: "warning", text: `${bad.length} angle(s) need a new original photo and are left out of the comparison (${bad.map((i) => i.angle).join(", ")}).` });
  const ok = items.filter((i) => i.m && !i.m.critical);
  if (ok.length < 2) return [...out, { code: "too_few", severity: "info", text: "Fewer than 2 usable angles rendered: nothing to compare yet." }];
  if (new Set(ok.map((i) => i.studio)).size > 1) out.push({ code: "mixed_studios", severity: "warning", text: "Not every angle is in the same studio." });
  if (new Set(ok.map((i) => i.shadowStyle)).size > 1) out.push({ code: "mixed_shadows", severity: "warning", text: "Angles were made with different Photoroom shadow settings." });
  const g = stats(ok.map((i) => i.m!.ground)), hz = stats(ok.map((i) => i.m!.horizon));
  if (g.spread > 0.04) out.push({ code: "ground_varies", severity: "warning", text: `The floor line (tyres) moves ${Math.round(g.spread * 100)}% of the height between angles: the set looks like different camera heights.` });
  if (hz.spread > 0.04) out.push({ code: "horizon_varies", severity: "warning", text: `The studio horizon moves ${Math.round(hz.spread * 100)}% of the height between angles.` });
  // framing (v5.2): each angle is framed to ITS OWN limit: the width target for long views (side, 3/4) or the height
  // limit for tall narrow views (straight front/rear). Different percentages are natural; what must match is how close
  // each angle sits to its own limit. Equal width shares are never forced (that would crop or distort).
  const reach = (m: NonNullable<GalleryItem["m"]>) => Math.max(m.width / 0.86, m.height / 0.74);
  const fr = stats(ok.map((i) => reach(i.m!)));
  if (fr.spread > 0.12) {
    const loose = ok.filter((i) => reach(i.m!) < fr.max - 0.12).map((i) => i.angle);
    out.push({ code: "size_varies", severity: "warning", text: `Framing is looser on ${loose.length} angle(s) (${loose.join(", ")}) than the rest of the set, relative to each angle's own natural size limit.` });
  }
  const tight = ok.filter((i) => Math.min(i.m!.left, i.m!.right) < 0.04 || i.m!.top < 0.05);
  if (tight.length) out.push({ code: "tight_margin", severity: "warning", text: `${tight.length} angle(s) have less than 4% side margin or 5% headroom (${tight.map((i) => i.angle).join(", ")}).` });
  // the same studio light for every angle: shadow direction, softness and strength should match (angle-independent
  // measures, so natural differences between views are not reported)
  const sh = ok.map((i) => i.shadow).filter((x): x is NonNullable<GalleryItem["shadow"]> => !!x);
  if (sh.length >= 2) {
    const d = stats(sh.map((x) => x.dx)), so = stats(sh.map((x) => x.softness)), it = stats(sh.map((x) => x.intensity));
    if (d.spread > 0.12) out.push({ code: "shadow_direction_varies", severity: "warning", text: `The shadow falls to different sides between angles (offset varies by ${Math.round(d.spread * 100)}% of the vehicle width): the set does not look like one studio light.` });
    if (so.spread > 0.25) out.push({ code: "shadow_softness_varies", severity: "warning", text: `Shadow softness differs between angles (${Math.round(so.spread * 100)} points).` });
    if (it.spread > 0.2) out.push({ code: "shadow_strength_varies", severity: "warning", text: `Shadow darkness under the vehicle differs between angles (${Math.round(it.spread * 100)} points).` });
  }
  if (!out.some((c) => c.code !== "retake_angles")) out.push({ code: "consistent", severity: "info", text: "Floor line, horizon, size, studio, shadow setting and measured shadow light are consistent across the set." });
  return out;
}

export function measure(reportPath: string): GalleryItem["m"] {
  try {
    const r = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    const f = r.frame, k = f.keep, W = f.W, H = f.H;
    const feetY = (r.feet ?? []).length ? Math.max(...r.feet.map((x: { y: number }) => x.y)) : k.y1;
    return { width: (k.x1 - k.x0) / W, height: (k.y1 - k.y0) / H, ground: (feetY - f.oy) / H, horizon: (r.horizon ?? 0) / H,
      left: (k.x0 - f.ox) / W, right: (f.ox + W - k.x1) / W, top: (k.y0 - f.oy) / H, critical: r.verdict === "flagged_critical" };
  } catch { return null; }
}

export async function galleries(db: Db): Promise<string[]> {
  const r = await db.query<{ t: string }>("SELECT DISTINCT unnest(tags) t FROM photos ORDER BY 1");
  return r.map((x) => x.t).filter((t) => t.startsWith("gallery:"));
}

export async function galleryItems(db: Db, tag: string, studio: string, profileVersion: number | null): Promise<GalleryItem[]> {
  // One query for the whole gallery (each photo with its newest result in this studio) instead of one query per photo.
  const rows = await db.query<{ id: string; original_name: string; tags: string[]; vid: string | null; path: string | null; sandbox: boolean | null;
    params: { background?: string; shadowStyle?: string; flags?: string[] } | null; shadow: GalleryItem["shadow"] }>(
    `SELECT p.id, p.original_name, p.tags, v.id vid, v.path, v.sandbox, v.params, v.shadow FROM photos p
     LEFT JOIN LATERAL (SELECT id, path, sandbox, params, checks->'analysis'->'shadowStats' shadow FROM photo_versions
       WHERE photo_id = p.id AND provider = 'hybrid-photoroom-shadow' AND params->>'background' = $2
       ${profileVersion ? "AND (params->>'profileVersion')::int = $3" : ""} ORDER BY created_at DESC LIMIT 1) v ON true
     WHERE p.tags @> ARRAY[$1]::text[] AND (p.shot_type IS NULL OR p.shot_type = 'exterior') ORDER BY p.original_name`,
    profileVersion ? [tag, studio, profileVersion] : [tag, studio]);
  return rows.map((p) => {
    const has = !!p.vid;
    const angle = p.tags.find((t) => /^(front|rear|angle |side|left|right)/.test(t)) ?? p.original_name;
    return { photoId: p.id, name: p.original_name, angle, versionId: p.vid ?? null, path: p.path ?? null, studio: has ? studio : null,
      shadowStyle: p.params?.shadowStyle ?? null, sandbox: !!p.sandbox,
      m: has && p.path ? measure(path.join(path.dirname(abs(p.path)), "report.json")) : null, flags: p.params?.flags ?? [], shadow: has ? p.shadow ?? null : null };
  });
}

export type InteriorItem = { photoId: string; name: string; originalPath: string; shotType: string | null; source: string | null; confidence: number | null; reason: string | null;
  versionId: string | null; path: string | null; verdict: string | null; flags: string[]; outsideShare: number | null };

/** The vehicle's non-exterior photos (interior views, engine, cargo, details) with their newest interior result in
 *  this studio. Photos whose type is not confirmed are included so they can be confirmed from the set page. */
export async function galleryInteriors(db: Db, tag: string, studio: string): Promise<InteriorItem[]> {
  const rows = await db.query<{ id: string; original_name: string; original_path: string; shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null; shot_type_reason: string | null;
    vid: string | null; path: string | null; checks: { verdict?: string; flags?: string[]; outsideShare?: number } | null }>(
    `SELECT p.id, p.original_name, p.original_path, p.shot_type, p.shot_type_source, p.shot_type_confidence, p.shot_type_reason, v.id vid, v.path, v.checks FROM photos p
     LEFT JOIN LATERAL (SELECT id, path, checks FROM photo_versions WHERE photo_id = p.id AND provider = 'interior-background' AND params->>'background' = $2
       ORDER BY created_at DESC LIMIT 1) v ON true
     WHERE p.tags @> ARRAY[$1]::text[] AND (p.shot_type IS DISTINCT FROM 'exterior' OR p.shot_type_source IS DISTINCT FROM 'manual') ORDER BY p.original_name`, [tag, studio]);
  return rows.map((p) => ({ photoId: p.id, name: p.original_name, originalPath: p.original_path, shotType: p.shot_type, source: p.shot_type_source, confidence: p.shot_type_confidence, reason: p.shot_type_reason,
    versionId: p.vid ?? null, path: p.path ?? null, verdict: p.checks?.verdict ?? null, flags: p.checks?.flags ?? [], outsideShare: p.checks?.outsideShare ?? null }));
}
