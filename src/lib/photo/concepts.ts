// Showroom design concepts (approved for FREE sandbox testing by Casey, 31 Dec 2026 19:52 ET). Six room designs, three
// per launch collection, described with real proportions and scale cues so the room is neither cramped nor huge.
// Each test result is a watermarked sandbox experiment: never deliverable, never shown as finished work.
import type { Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";

export type Concept = { key: string; name: string; collection: "showroom" | "charcoal"; variant: string; seed: number; room: string };
export const CONCEPTS: Concept[] = [
  { key: "t1", name: "Daylight Bay", collection: "showroom", variant: "daylight-grid", seed: 27010101,
    room: "bright single-storey car dealership showroom bay, roughly 15 metres wide, white ceiling about 5 metres high with a few long daylight panels, the far wall well behind the car (about 9 metres away): a full-height window wall with slim charcoal frames, softly frosted so only daylight comes through; warm white plaster side walls; one square structural column at the side; large pale-grey matte porcelain floor tiles with a soft satin sheen, plenty of open floor around the car" },
  { key: "t2", name: "Warm Commercial Showroom", collection: "showroom", variant: "spotlight-grid", seed: 27010102,
    room: "independent car dealership showroom, roughly 14 metres wide, exposed white steel roof beams about 5 metres high with warm recessed downlights and high side windows; light warm-grey plaster far wall about 8 metres behind the car with a wide, softly lit empty opening; a low oak slat band on one side wall; light grey polished concrete floor with gentle reflections only near the tyres; open floor around the car, no furniture" },
  { key: "t3", name: "Clean Corner Showroom", collection: "showroom", variant: "tube-ceiling", seed: 27010103,
    room: "quiet corner of a modern car showroom, roughly 13 metres wide, matte off-white far wall about 8 metres behind the car with one shallow horizontal reveal, a glazed side wall with slim vertical mullions and frosted glass, seamless matte light-grey resin floor, three rows of slim linear LED lights running away from the camera in a ceiling about 4.6 metres high; open floor around the car" },
  { key: "c1", name: "Graphite Gallery", collection: "charcoal", variant: "neutral", seed: 27010104,
    room: "mid-sized automotive photography hall, roughly 15 metres wide, graphite grey vertical wall panels with fine seams, matte dark ceiling about 5 metres high with three large rectangular soft light panels in a row above the car, light falling off gently towards the far wall about 9 metres behind the car; dark grey honed concrete floor, satin finish; calm, refined, not dramatic" },
  { key: "c2", name: "Charcoal and Stone", collection: "charcoal", variant: "warm", seed: 27010105,
    room: "premium car studio, roughly 14 metres wide, matte charcoal plaster walls, a slim warm-white light line along the far wall at knee height about 8 metres behind the car, dark ceiling about 4.8 metres high with two long soft light panels, mid stone-grey honed floor tiles with almost no reflection so the tyres sit clearly on the floor" },
  { key: "c3", name: "Soft Charcoal Loft", collection: "charcoal", variant: "neutral", seed: 27010106,
    room: "refined converted-loft car studio, roughly 14 metres wide, dark grey painted plaster walls, tall steel-framed frosted windows along one side letting in soft cool daylight, dark ceiling about 5.4 metres high with two slim linear pendant lights, mid-grey concrete floor with natural variation, satin" },
];
const TAIL = "the room seen from the same camera position, height and angle as the car photo, level and natural perspective, the floor continuing towards the camera, realistic architectural photograph, no other vehicles, no people, no furniture, no readable text, no signage, no logos";

/** The description sent for one photo: the concept's room, matched to the light already on the car (`light`). */
export function conceptPrompt(c: Concept, light: string) { return `${c.room}, ${light}, ${TAIL}`; }

/** Queues FREE sandbox renders of the concepts on the given photos (each photo with the light its original shows).
 *  The concepts' scenes are kept out of Studio's job list (status 'retired'); nothing here can use paid credits. */
export async function queueConceptTest(db: Db, { round, runs, keys }: { round: string; runs: { photoId: string; light: string }[]; keys?: string[] }) {
  let n = 0;
  for (const c of CONCEPTS.filter((x) => !keys || keys.includes(x.key))) {
    const sceneId = `concept-${c.key}`;
    await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis)
      VALUES ($1, $2, $3, $4, $5, NULL, $6, '{}', $7, 'retired', $8)
      ON CONFLICT (id) DO UPDATE SET prompt = EXCLUDED.prompt, seed = EXCLUDED.seed, collection = EXCLUDED.collection, variant = EXCLUDED.variant, updated_at = now()`,
      [sceneId, `Concept test: ${c.name}`, [], c.collection, c.variant, c.seed, conceptPrompt(c, "natural light"), JSON.stringify({ concept: c.key })]);
    for (const r of runs) {
      const expId = `concept-${round}-${c.key}`;
      const q = await enqueue(db, "photo.scene_render", { sceneId, photoId: r.photoId, expId, guidance: null, promptOverride: conceptPrompt(c, r.light), testOverride: false },
        { key: `scene_render:${expId}:${r.photoId}`, maxAttempts: 2, priority: 8 });
      if (q.created) n++;
    }
  }
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'concept.test_queued', $1, $2)", [round, JSON.stringify({ renders: n, sandbox: true, photos: runs.map((r) => r.photoId) })]);
  return { queued: n };
}

// ---- Stage 2 (approved 1 Jan 2027 19:42 ET: Claude selects, refines and tests; free sandbox only) ----
// Round 1 findings that these descriptions fix: "frosted" window walls came out as clear glass showing streets and
// parked cars (T1); the walls came out light grey instead of graphite, plus doors/windows to the outside (C1);
// wall-mounted equipment appeared (C3). Positive, concrete wording for what the surfaces ARE works better than
// adjectives; every opening to the outside is removed or made opaque.
export const REFINED: Concept[] = [
  { key: "t1v2", name: "Daylight Bay (refined)", collection: "showroom", variant: "daylight-grid", seed: 27010101,
    room: "bright, modern single-storey car dealership showroom, roughly 15 metres wide, white ceiling about 5 metres high with long daylight panels; the far wall is well behind the car, about 9 metres away, and is a tall wall of milky white translucent glass panels in slim charcoal frames, completely opaque, glowing with soft white daylight, nothing outside visible through it; plain warm white plaster side walls with nothing on them; large pale-grey matte porcelain floor tiles with a soft satin sheen; plenty of open, empty floor around the car" },
  { key: "c1v2", name: "Graphite Gallery (refined)", collection: "charcoal", variant: "neutral", seed: 27010104,
    room: "mid-sized automotive photography hall, roughly 15 metres wide, very dark graphite grey wall panels, almost charcoal, with fine vertical seams, solid walls all round with no doors and no windows, matte black ceiling about 5 metres high with three large rectangular soft light panels in a row above the car, the light falling off gently towards the far wall about 9 metres behind the car; dark grey honed concrete floor with a satin finish; calm, refined, uncluttered" },
  { key: "c3v2", name: "Soft Charcoal Loft (refined)", collection: "charcoal", variant: "neutral", seed: 27010106,
    room: "refined converted-loft car studio, roughly 14 metres wide, dark grey painted plaster walls that are completely bare, tall steel-framed windows of milky frosted glass along one side letting in soft cool daylight with no view outside, dark ceiling about 5.4 metres high with two slim linear pendant lights, mid-grey concrete floor with natural variation, satin; an empty, tidy studio" },
];
export const TAIL2 = "the room seen from the same camera position, height and angle as the car photo, level and natural perspective, the floor continuing towards the camera; a real architectural photograph of an empty, uncluttered room: bare walls, no equipment, no hoses, no plants, no furniture, no signs, no other vehicles, no people, no readable text, no logos";
export const conceptPrompt2 = (c: Concept, light: string) => `${c.room}, ${light}, ${TAIL2}`;
export const REFINED3: Concept[] = [
  { key: "c1v3", name: "Graphite Gallery (round 3)", collection: "charcoal", variant: "neutral", seed: 27010104,
    room: "mid-sized automotive photography hall, roughly 15 metres wide, very dark graphite grey wall panels, almost charcoal, with fine vertical seams, solid walls all round with no doors and no windows; matte black ceiling about 5 metres high with exactly three large rectangular soft light panels in one row running left to right above the car and no other ceiling lights; the light falling off gently towards the far wall about 9 metres behind the car; smooth dark grey honed concrete floor with an even satin finish, no cracks, no stains; calm, refined, uncluttered" },
  { key: "c3v3", name: "Soft Charcoal Loft (round 3)", collection: "charcoal", variant: "neutral", seed: 27010106,
    room: "refined converted-loft car studio, roughly 14 metres wide, dark grey painted plaster walls that are completely bare, tall steel-framed windows of milky white frosted glass along the left side only, fully opaque, glowing softly with no shapes or colours visible through them; dark ceiling about 5.4 metres high with exactly two slim linear pendant lights running from front to back and no other ceiling lights; smooth mid-grey polished concrete floor with an even tone, no cracks, no stains, satin; an empty, tidy studio" },
  { key: "c1v4", name: "Graphite Gallery (round 4)", collection: "charcoal", variant: "neutral", seed: 27010104,
    room: "mid-sized automotive photography hall, roughly 15 metres wide, very dark graphite grey wall panels, almost charcoal, with fine vertical seams, solid walls all round with no doors and no windows; plain flat matte black ceiling about 5 metres high with no light fittings, no panels and no strips visible, the light coming softly from a hidden recessed cove along the top of the walls; the light falling off gently towards the far wall about 9 metres behind the car; smooth dark grey honed concrete floor with an even satin finish, no cracks, no stains; calm, refined, uncluttered" },
];
export const findConcept = (key: string) => [...CONCEPTS, ...REFINED, ...REFINED3].find((c) => c.key === key);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** A whole vehicle gallery in one concept (FREE sandbox): the first photo is the hero; the others are guided by the
 *  hero's room (guidance "hero", the normal AutoScene method) or use the description alone (guidance "none").
 *  The concept's scene is kept out of Studio's job list (ids start with "concept-"). Every pre-render check applies. */
export async function queueConceptGallery(db: Db, { round, key, vehicle, photoIds, light, guidance = "hero", scale }: { round: string; key: string; vehicle: string; photoIds: string[]; light: string; guidance?: "hero" | "none"; scale?: number }) {
  const c = findConcept(key); if (!c) throw new Error("unknown concept");
  const g = guidance === "none" ? "np" : `g${Math.round((scale ?? 0.6) * 100)}`;
  const sceneId = `concept-${round}-${key}-${slug(vehicle)}-${g}`;
  const prompt = /v[234]$/.test(key) ? conceptPrompt2(c, light) : conceptPrompt(c, light);
  await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis)
    VALUES ($1, $2, $3, $4, $5, NULL, $6, '{}', $7, 'locked', $8)
    ON CONFLICT (id) DO UPDATE SET photo_ids = EXCLUDED.photo_ids, prompt = EXCLUDED.prompt, analysis = EXCLUDED.analysis, updated_at = now()`,
    [sceneId, `Concept test: ${c.name} · ${vehicle}`, photoIds, c.collection, c.variant, c.seed, prompt,
     JSON.stringify({ concept: key, round, confirmation: { photos: photoIds, at: new Date().toISOString(), by: "concept test (sandbox only)" } })]);
  const expPrefix = `concept-${round}-${key}-${slug(vehicle)}-${g}`;
  const q = await enqueue(db, "scene.run_gallery", { sceneId, expPrefix, guidance: guidance === "none" ? null : { scale: scale ?? 0.6 } }, { key: `scene_run:${expPrefix}`, maxAttempts: 1, priority: 8 });
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('claude', 'concept.gallery_queued', $1, $2)", [sceneId, JSON.stringify({ photos: photoIds.length, guidance, scale, sandbox: true })]);
  return { sceneId, expPrefix, queued: q.created };
}

/** AutoLearn: one finding about a concept configuration (what worked or failed, the cause, the fix tried, the outcome).
 *  A visual evaluation by Claude is recorded as such; it never approves anything for delivery. */
export async function recordConceptFinding(db: Db, f: { key: string; symptom: string; cause?: string; correction?: string; outcome: "open" | "fixed" | "partly_fixed" | "not_fixed" | "method_rejected"; versionId?: string; photoId?: string; config?: unknown }) {
  await db.query(`INSERT INTO failure_cases (key, photo_id, version_id, category, route, engine, outline, symptom, cause, correction, outcome, validation)
    VALUES ($1, $2, $3, 'showroom_concept', 'autoscene', 'photoroom-sandbox', $4, $5, $6, $7, $8, 'visual review by Claude (not an approval)')
    ON CONFLICT (key) DO UPDATE SET symptom = EXCLUDED.symptom, cause = EXCLUDED.cause, correction = EXCLUDED.correction, outcome = EXCLUDED.outcome, outline = EXCLUDED.outline`,
    [f.key.slice(0, 120), f.photoId ?? null, f.versionId ?? null, JSON.stringify(f.config ?? {}), f.symptom.slice(0, 1000), f.cause?.slice(0, 1000) ?? null, f.correction?.slice(0, 1000) ?? null, f.outcome]);
}
