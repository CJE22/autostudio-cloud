// Quality control and learning for AutoStudio's environment photography (local, $0).
//  - before a render: is the original suitable (objects in front, a cut-off vehicle, a second vehicle)?
//  - which environments are compatible with its real lighting and reflections?
//  - after a render: are there vehicles or people in the new background, or objects kept from the original?
//  - every failure is recorded with its cause, settings and corrective action; rules learned from them can be undone.
// Nothing here ever approves a photo: checks can only stop, flag or send to a person.
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { engineCall } from "@/lib/photo/pool";
import { abs, DIRS } from "@/lib/photo/storage";
import { independentModelPath } from "@/lib/photo/independent";

export type Rule = { id: string; title: string; kind: string; scope: "tests" | "production"; status: "proposed" | "testing" | "enabled" | "disabled"; description: string; evidence: Record<string, unknown> };

/** Rules learned so far (29 Dec 2026). Inserted once; afterwards their status is yours to change (and undo). */
export const SEED_RULES: Rule[] = [
  { id: "qc.background_vehicles", title: "Check generated backgrounds for vehicles and people", kind: "check", scope: "tests", status: "enabled",
    description: "After each render, RF-DETR looks for vehicles and people outside the original vehicle's outline (whole picture, 6 x 4 enlarged tiles, and the picture upside down). Confident finds (40% or more) mark the result 'automatically rejected'; weaker finds and possible floor reflections of the vehicle only ask you to look. A clean result is NOT approved: you still judge it.",
    evidence: { stage1_real: "rejected 4 of the 5 Stage 1 results with extra cars (dealership x2, landscape x2); missed the faint ghost car; 2 weak finds on clean grey studio results now go to review instead of rejection; Stage 2: 0 finds in 9 clean results", synthetic: "36 of 44 inserted cars found (tiny 3%: 4 of 5, distant blurred: 2 of 5, mirror images: 2 of 5); 0 false finds on 4 clean backgrounds (the 'clean' landscape background turned out to contain a real distant car, now found)", independent_originals: "other vehicles found in 33 of 33 independent photos that had them; false finds in 2 of 11 without (a garden ornament, the car's own floor reflection) after the upside-down rule was fixed on 2 of these photos" } },
  { id: "qc.suitability_gate", title: "Check originals before any credit is used", kind: "check", scope: "tests", status: "enabled",
    description: "Objects in front of the vehicle, a vehicle cut off by the frame, or another vehicle beside it stop the photo before Photoroom is called. Uncertain cases wait for you; nothing is reconstructed.",
    evidence: { labelled_photos: 51, clear_problems_stopped: "5 of 7", missed: "a display stand (not a class the model knows) and children at the edge of a car", false_stops_on_good_photos: "0 of 30 (3 sent to review)", review_cases_caught: "5 of 14 flagged, 2 stopped, 7 missed" } },
  { id: "qc.kept_foreground", title: "Detect objects kept from the original after a render", kind: "check", scope: "tests", status: "enabled",
    description: "Areas outside the vehicle that still show the original's pixels (a table, a stand, brochures) are reported; a large area marks the result 'automatically rejected'.",
    evidence: { stage1: "Gray Studio table and brochures: 27% and 31% of the vehicle's size; all other Stage 1 results at most 6% (flat areas)" } },
  { id: "qc.kept_objects", title: "Detect stands, signs and parts of neighbouring vehicles kept from the original", kind: "check", scope: "tests", status: "testing",
    description: "After a render, finds things beside or in front of the vehicle that the background remover kept from the original photo, including thin ones (a display stand) and small ones (the roof of a car behind). They are marked on the result and the photo cannot be approved until you confirm you looked at the marked area. While 'testing', findings are shown as notes only.",
    evidence: { tuning_set: "Stage 3a + Phase 3b, 92 results: 10 of 10 results with a kept object found (Mazda 6 stand x4, Hilux sign board x3, Musso neighbouring pickup x2, Camry neighbouring SUV roof x1); 0 of 82 others flagged. The previous check found 0 of the 10.", independent_stage12: "23 earlier paid results never used for tuning: the Gray Studio table with brochures in 2 results; first version found 1, the version with the large-area clause finds 2; 0 of 21 clean results flagged", independent_fresh: "16 dealer-lot photos rendered free on 31 Dec: none had a kept object by eye; 0 flagged", not_covered: "the car's own open door or tailgate (Innova, Grand Carnival) is not detected: review by eye" } },
  { id: "gallery.hold_on_flagged_hero", title: "Hold a gallery when its hero photo has a defect", kind: "check", scope: "tests", status: "testing",
    description: "Guided angles copy the hero photo's background. If the hero result has a kept object, another vehicle or a person, the other angles are not rendered (no credits used) and the gallery waits for you, so the defect is not copied into every photo.",
    evidence: { phase3b: "the Mazda 6 hero kept a display stand; the guided rear photo then showed a generated grey pillar in the same place" } },
  { id: "approval.acknowledge_flags", title: "Approving a flagged photo needs an explicit check", kind: "check", scope: "tests", status: "testing",
    description: "A result with a critical automatic finding (kept object, other vehicle, person) can only be approved after you tick that you looked at the marked area. False alarms stay approvable; real defects are not approved by accident.",
    evidence: { reason: "Phase 3b: the XC40 hero was flagged by mistake and must stay approvable; the Mazda stand must not slip through a quick review" } },
  { id: "prompt.no_see_through_glass", title: "No see-through glass in environment prompts (revision 2)", kind: "prompt", scope: "tests", status: "enabled",
    description: "Glass is described as frosted (showroom) or reflecting the sky (dealership) so there is no space behind it for the generator to fill with a car.",
    evidence: { before: "s1-showroom-A: ghost car behind the glass", after: "s1-showroom-B: no ghost car; s1-lot-modern: cars still visible through the glass, so revision 3 goes further" } },
  { id: "prompt.outdoor_no_parking", title: "Outdoor scenes with nowhere for a car to be (revision 3)", kind: "prompt", scope: "tests", status: "testing",
    description: "Dealership glass is opaque and tinted, the forecourt is closed off by low planters, the park has lawns and trees only with no road or parking in view.",
    evidence: { reason: "4 of 7 Stage 1 collections showed other vehicles in deep backgrounds", stage3a: "NOT solved: 15 of 23 outdoor-lot results (6 galleries, 30 Dec 2026) had small generated parked cars in the distance or behind the building glass; indoor environments: 0 of 50. Outdoor collections stay on hold until a revised wording passes a free sandbox test." } },
  { id: "selection.reflection_colour", title: "Match environments to the colours reflected in the paint", kind: "selection", scope: "tests", status: "testing",
    description: "Strong coloured reflections (green foliage, coloured walls) count against environments that could not contain them; the vehicle's reflections are never changed.",
    evidence: { case: "s1-lot-minimal: green wall reflected on hood and windscreen, gray concrete scene -> looked composited; the recommender now ranks Natural Landscape first for that photo and Minimalist Outdoor low" } },
  { id: "test.strongest_wording", title: "Keep the strongest wording per collection; vary the seed, not the wording", kind: "test", scope: "tests", status: "enabled",
    description: "With the same seed, wordings A and B produced nearly identical images in Stage 1, so wording is not a useful test variable.",
    evidence: { stage1: "7 pairs; differences were small except where a prompt change was meaningful (showroom glass)" } },
  { id: "gallery.locked_configuration", title: "One environment per vehicle gallery", kind: "gallery", scope: "tests", status: "enabled",
    description: "All photos of one vehicle use the same collection, variation, wording, weather and seed; the gallery is checked for floor and wall colour differences (indicator only).",
    evidence: { test: "Stage 2" } },
  // Stage 3a (30 Dec 2026, 73 free sandbox renders on 12 independent galleries). Proposed: test independently before enabling.
  { id: "autoscene.indoor_hero_guidance", title: "Indoor galleries: guide the other angles with the hero result", kind: "gallery", scope: "tests", status: "testing",
    description: "Indoor collections render the hero photo first and guide the other angles with its background (scale 0.6). Outdoor collections do not use guidance.",
    evidence: { stage3a: "wall colour spread fell from dE 7.7 to 2.5 (Mazda 6) and 7.7 to 3.3 (Hilux); the room looks like the same room by eye. Outdoors (Bronco) guidance copied distant parked cars into all 3 guided angles (all rejected)." } },
  { id: "autoscene.reflection_environment_map", title: "Choose the environment from what the paint reflects", kind: "selection", scope: "tests", status: "proposed",
    description: "Long tube reflections (garages) -> showroom with tube ceiling; dark surroundings or black paint in a dark place -> charcoal; many small point reflections -> spotlight grid; window-lit showroom -> daylight grid; sky and buildings reflected -> outdoor (when outdoor is enabled).",
    evidence: { stage3a: "Kia Carnival (black, dark garage): charcoal looked natural, the bright daylight showroom AutoScene chose looked composited. KGM Musso (outdoor): AutoScene chose a showroom after misreading 2 outdoor photos as indoor; the outdoor result matched its reflections. Kia Ray, Volvo XC40: tube ceiling matched the garage tube reflections slightly better than daylight." } },
  { id: "autoscene.exclusions_to_review", title: "Framing and overlap exclusions go to a person, not straight out", kind: "check", scope: "tests", status: "proposed",
    description: "Photos AutoScene would exclude for tight framing, a car overlapping behind or small joined objects are shown to a person with the reason instead of being dropped.",
    evidence: { stage3a: "8 of 14 exclusions were wrong (the rendered result was clean: Avante x2, Camry x3, Proton, Mazda side, Carnival rear); 6 were right (white SUV roof kept on the Camry, half a pickup kept beside the Musso, front cut off on the Hilux and Innova, promotional board in the Hilux bed, Mazda roof cut off)." } },
  { id: "autoscene.person_confirms_environment", title: "AutoScene suggests the environment; a person confirms it", kind: "gallery", scope: "tests", status: "proposed",
    description: "Until indoor/outdoor and weather reading is reliable, the environment AutoScene suggests is confirmed with one click before rendering.",
    evidence: { stage3a: "AutoScene could not or did not choose well for 6 of 12 galleries: outdoor photos read as indoor (Proton 3 of 4, Musso 2 of 4), no usable photo found (Camry), weather unreadable (Bronco, F-150), dark car put in a bright room (Carnival)." } },
];

/** Inserts new rules once. For existing rules, new measurements replace the description and evidence (noted in the
 *  history) but the STATUS stays whatever you set: a rule you disabled stays disabled. */
export async function ensureRules(db: Db) {
  for (const r of SEED_RULES) {
    const ins = await db.query(`INSERT INTO learned_rules (id, title, kind, scope, status, description, evidence, history) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [r.id, r.title, r.kind, r.scope, r.status, r.description, JSON.stringify(r.evidence), JSON.stringify([{ at: new Date().toISOString(), status: r.status, by: "initial" }])]);
    if (!ins.length) await db.query(`UPDATE learned_rules SET title = $2, description = $3, evidence = $4, updated_at = now(),
        history = history || jsonb_build_array(jsonb_build_object('at', now(), 'status', status, 'by', 'new measurements', 'reason', 'evidence updated'))
      WHERE id = $1 AND (description <> $3 OR evidence <> $4::jsonb)`, [r.id, r.title, r.description, JSON.stringify(r.evidence)]);
  }
}
export async function ruleStatus(db: Db, id: string): Promise<string | null> {
  await ensureRules(db);
  return (await db.query<{ status: string }>("SELECT status FROM learned_rules WHERE id = $1", [id]))[0]?.status ?? null;
}
export async function ruleEnabled(db: Db, id: string): Promise<boolean> {
  await ensureRules(db);
  const r = await db.query<{ status: string }>("SELECT status FROM learned_rules WHERE id = $1", [id]);
  return r[0]?.status === "enabled";
}
/** Changes a rule's status (undo = disable); every change is kept in its history. */
export async function setRuleStatus(db: Db, id: string, status: Rule["status"], by: string, reason: string) {
  await db.query(`UPDATE learned_rules SET status = $2, updated_at = now(), history = history || $3::jsonb WHERE id = $1`,
    [id, status, JSON.stringify([{ at: new Date().toISOString(), status, by, reason }])]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'learned_rule.status', $2, $3)", [by, id, JSON.stringify({ status, reason })]);
}

export async function recordFailure(db: Db, f: { source: "auto" | "owner" | "review"; photoId?: string | null; versionId?: string | null; testId?: string | null; code: string; cause: string;
  settings?: unknown; correctiveAction?: string | null; ruleId?: string | null }) {
  await db.query(`INSERT INTO quality_failures (source, photo_id, version_id, test_id, code, cause, settings, corrective_action, rule_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [f.source, f.photoId ?? null, f.versionId ?? null, f.testId ?? null, f.code, f.cause, JSON.stringify(f.settings ?? {}), f.correctiveAction ?? null, f.ruleId ?? null]);
}

const maskDir = (photoId: string) => path.join(DIRS.masks(), photoId);
/** The vehicle outline from RF-DETR (made once; the same file the independent check and preservation use). */
export async function vehicleMask(db: Db, photoId: string): Promise<string> {
  const out = path.join(maskDir(photoId), "rfdetr-seg-medium.png");
  if (fs.existsSync(out)) return out;
  const model = independentModelPath("rfdetr-seg-medium");
  if (!model) throw new Error("The RF-DETR model was not found: nothing was checked.");
  const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await engineCall("independentOutline", { originalPath: abs(p.original_path), modelPath: model, outPath: out, model: "rfdetr-seg-medium" });
  return out;
}

export type Suitability = { verdict: "ok" | "review" | "block"; reasons: string[]; review: string[] };
/** Suitability of an original (cached). */
export async function analyseSuitability(db: Db, photoId: string, { fresh = false } = {}) {
  if (!fresh) { const c = await db.query<{ result: { decision: Suitability }; override: unknown }>("SELECT result, override FROM photo_analysis WHERE photo_id = $1 AND kind = 'suitability'", [photoId]); if (c.length) return c[0]; }
  const rf = independentModelPath("rfdetr-seg-medium"), isnet = independentModelPath("isnet-general-use");
  if (!rf || !isnet) throw new Error("The local check models were not found: nothing was checked.");
  const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
  fs.mkdirSync(maskDir(photoId), { recursive: true });
  const r = await engineCall<{ decision: Suitability; measures: unknown; ms: number }>("suitability", { originalPath: abs(p.original_path), rfModel: rf, isnetModel: isnet, workPrefix: path.join(maskDir(photoId), "qc") });
  await db.query(`INSERT INTO photo_analysis (photo_id, kind, result) VALUES ($1, 'suitability', $2) ON CONFLICT (photo_id, kind) DO UPDATE SET result = EXCLUDED.result, measured_at = now()`, [photoId, JSON.stringify(r)]);
  return { result: r, override: null };
}

/** Compatibility analysis and recommendation (cached). Needs the indoor/outdoor estimate (siglip.scene) for "place". */
export async function analyseCompatibility(db: Db, photoId: string) {
  const { COLLECTIONS } = await import("@/lib/photo/collections");
  const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
  const mask = await vehicleMask(db, photoId);
  const m = await engineCall<Record<string, unknown>>("measureCompatibility", { originalPath: abs(p.original_path), vehicleMaskPath: mask });
  const place = (await db.query<{ place: string }>("SELECT place FROM photo_conditions WHERE photo_id = $1", [photoId]))[0]?.place ?? null;
  // @ts-expect-error plain JS module
  const { recommend } = await import("@/photo-engine/compatibility.mjs");
  const rec = place ? recommend(m, place, COLLECTIONS) : { ranked: [], best: null, needsPerson: true, note: "indoor/outdoor not measured yet" };
  const result = { measures: m, place, ranked: rec.ranked.map((x: { collection: string; variant: string; score: number; against: string[]; weather: string | null }) => ({ collection: x.collection, variant: x.variant, score: x.score, against: x.against, weather: x.weather })), recommendation: { best: rec.best, top: rec.ranked.slice(0, 4), avoid: rec.ranked.filter((x: { score: number }) => x.score <= -2).slice(0, 6), needsPerson: rec.needsPerson, noCompatible: rec.noCompatible ?? false, note: rec.note } };
  await db.query(`INSERT INTO photo_analysis (photo_id, kind, result) VALUES ($1, 'compatibility', $2) ON CONFLICT (photo_id, kind) DO UPDATE SET result = EXCLUDED.result, measured_at = now()`, [photoId, JSON.stringify(result)]);
  return result;
}

/** Gate before a (free or paid) render. Throws nothing: returns why a photo must not be sent. */
export async function preRenderGate(db: Db, photoId: string): Promise<{ send: boolean; why?: string; checked: boolean }> {
  if (!(await ruleEnabled(db, "qc.suitability_gate"))) return { send: true, checked: false };
  const a = await analyseSuitability(db, photoId);
  const d = (a.result as { decision: Suitability }).decision;
  const ov = a.override as { decision?: string } | null;
  if (d.verdict === "ok") return { send: true, checked: true };
  if (d.verdict === "review" && ov?.decision === "send") return { send: true, checked: true };
  return { send: false, checked: true, why: d.verdict === "block" ? `unsuitable original: ${d.reasons.join("; ")}` : `needs your check first: ${d.review.join("; ")}` };
}

export type KeptObject = { share: number; detail: number; cutEdge: number; where: string; box: number[]; boxRel: number[] };
export type PostChecks = { notes?: string[]; keptObjects?: KeptObject[]; found: { kind: string; name: string; score: number; box: number[]; size: number; fillsTile?: boolean }[]; kept: { keptShare: number; regions: { share: number; detail: number; box: number[] }[] };
  stats: unknown; autoRejected: boolean; reasons: string[]; ms: number };
/** Checks after a render; writes flags into the version's checks and records automatic failures. */
export async function postRenderChecks(db: Db, versionId: string): Promise<PostChecks | null> {
  const v = (await db.query<{ photo_id: string; path: string; params: Record<string, unknown>; checks: { flags?: { code: string; severity: string; label: string }[] } }>(
    "SELECT photo_id, path, params, checks FROM photo_versions WHERE id = $1", [versionId]))[0];
  if (!v) return null;
  const rf = independentModelPath("rfdetr-seg-medium"); if (!rf) return null;
  const png = abs(v.path).replace(/result\.jpg$/, "result.png"), file = fs.existsSync(png) ? png : abs(v.path);
  const orig = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [v.photo_id]))[0];
  const mask = await vehicleMask(db, v.photo_id);
  const t0 = Date.now();
  const bgOn = await ruleEnabled(db, "qc.background_vehicles"), keptOn = await ruleEnabled(db, "qc.kept_foreground");
  const bg = bgOn ? await engineCall<{ found: PostChecks["found"] }>("backgroundCheck", { resultPath: file, vehicleMaskPath: mask, modelPath: rf, tiles: [6, 4], threshold: 0.3, augment: true, skipCovered: true }) : { found: [] };
  const kept = keptOn ? await engineCall<PostChecks["kept"]>("keptForeground", { originalPath: abs(orig.original_path), resultPath: file, vehicleMaskPath: mask }) : { keptShare: 0, regions: [] };
  const stats = await engineCall("backgroundStats", { resultPath: file, vehicleMaskPath: mask });
  // stands, sign boards, parts of neighbouring vehicles kept from the original (31 Dec 2026); 'testing' = notes only
  const koStatus = await ruleStatus(db, "qc.kept_objects");
  const ko = koStatus === "enabled" || koStatus === "testing"
    ? await engineCall<{ objects: KeptObject[]; regions: KeptObject[] }>("keptObjects", { originalPath: abs(orig.original_path), resultPath: file, vehicleMaskPath: mask }) : { objects: [], regions: [] };
  const reasons: string[] = [];
  // confident finds reject automatically; weak ones (below 0.4) only ask a person to look: on Stage 1 results the
  // finer 6x4 tiling produced two weak false finds (0.33, 0.34) on clean grey studio backgrounds
  const vehAll = bg.found.filter((f) => f.kind === "vehicle"), ppl = bg.found.filter((f) => f.kind === "person" && f.score >= 0.4);
  const veh = vehAll.filter((f) => f.score >= 0.4), weak = bg.found.filter((f) => (f.kind === "vehicle" || f.kind === "person") && f.score < 0.4);
  const tileNote = (fs: { fillsTile?: boolean }[]) => fs.length && fs.every((f) => f.fillsTile) ? "; the find fills a whole search area, which is often a fragment of the floor or of the car itself: please look before deciding" : "";
  if (veh.length) reasons.push(`${veh.length} other vehicle${veh.length > 1 ? "s" : ""} in the background (confidence ${veh.map((f) => Math.round(f.score * 100) + "%").join(", ")})${tileNote(veh)}`);
  if (ppl.length) reasons.push(`${ppl.length} person${ppl.length > 1 ? "s" : ""} in the background`);
  const refl = bg.found.filter((f) => f.kind === "reflection");
  const notes: string[] = refl.length ? [`possible reflection of the vehicle in the floor, or a vehicle right below it: please look (not rejected automatically)`] : [];
  if (weak.length) notes.push(`possible ${weak.map((f) => f.name).join(", ")} in the background at low confidence (${weak.map((f) => Math.round(f.score * 100) + "%").join(", ")}): please look (not rejected automatically)`);
  void vehAll;
  const bigKept = kept.regions.filter((r) => r.detail >= 0.1);
  const keptShare = bigKept.reduce((s, r) => s + r.share, 0);
  if (keptShare >= 0.08) reasons.push(`objects kept from the original photo (${Math.round(keptShare * 100)}% of the vehicle's size)`);
  const koLabel = ko.objects.length ? `object kept from the original photo at the ${ko.objects.map((o) => o.where).join(" and ")} (a stand, sign or part of another vehicle?)` : "";
  if (ko.objects.length && koStatus === "enabled") reasons.push(koLabel);
  else if (ko.objects.length) notes.push(`test rule: possible ${koLabel}: please look (not acted on while the rule is being tested)`);
  const autoRejected = reasons.length > 0;
  const res: PostChecks = { found: bg.found, kept, keptObjects: ko.objects, stats, autoRejected, reasons, notes, ms: Date.now() - t0 };
  const flags = (v.checks.flags ?? []).filter((f) => !["background_vehicle", "background_person", "kept_foreground", "kept_object", "auto_rejected", "floor_reflection", "possible_background_object"].includes(f.code));
  for (const n of notes) flags.push({ code: n.startsWith("possible reflection") ? "floor_reflection" : "possible_background_object", severity: "warning", label: n });
  if (veh.length) flags.push({ code: "background_vehicle", severity: "critical", label: reasons[0] });
  if (ko.objects.length && koStatus === "enabled") flags.push({ code: "kept_object", severity: "critical", label: koLabel.charAt(0).toUpperCase() + koLabel.slice(1), boxes: ko.objects.map((o) => o.boxRel) } as never);
  if (ppl.length) flags.push({ code: "background_person", severity: "critical", label: `${ppl.length} person(s) in the background${tileNote(ppl)}` });
  if (keptShare >= 0.08) flags.push({ code: "kept_foreground", severity: "critical", label: `Objects kept from the original (${Math.round(keptShare * 100)}% of the vehicle's size)` });
  else if (keptShare >= 0.03) flags.push({ code: "kept_foreground", severity: "warning", label: `Possible objects kept from the original (${Math.round(keptShare * 100)}%): check by eye` });
  await db.query("UPDATE photo_versions SET checks = checks || $2::jsonb WHERE id = $1", [versionId, JSON.stringify({ flags, qc: res, autoVerdict: autoRejected ? "auto_rejected" : "needs_person" })]);
  // failures (automatic): replace earlier automatic findings for this version
  await db.query("DELETE FROM quality_failures WHERE version_id = $1 AND source = 'auto'", [versionId]);
  const settings = { collection: v.params.collection, variant: v.params.variant, wording: v.params.wording, weather: v.params.weather, seed: v.params.seed, prompt: v.params.prompt, promptRevision: v.params.promptRevision ?? 1 };
  if (veh.length) await recordFailure(db, { source: "auto", photoId: v.photo_id, versionId, testId: String(v.params.testId ?? ""), code: "background_vehicle", cause: reasons[0], settings,
    correctiveAction: "Prompt revision 3 removes any place a car could be (opaque glass, no road or parking in view); re-test before use.", ruleId: "qc.background_vehicles" });
  if (keptShare >= 0.08) await recordFailure(db, { source: "auto", photoId: v.photo_id, versionId, testId: String(v.params.testId ?? ""), code: "kept_foreground", cause: `objects kept from the original (${Math.round(keptShare * 100)}%)`, settings,
    correctiveAction: "Original should have been stopped by the suitability check; photo marked unsuitable.", ruleId: "qc.kept_foreground" });
  if (ko.objects.length && koStatus === "enabled") await recordFailure(db, { source: "auto", photoId: v.photo_id, versionId, testId: String(v.params.testId ?? ""), code: "kept_object", cause: koLabel, settings,
    correctiveAction: "Check the marked area; if it is a stand, sign or another vehicle, reject the photo or ask for a retake without it.", ruleId: "qc.kept_objects" });
  return res;
}
