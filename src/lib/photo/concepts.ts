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
