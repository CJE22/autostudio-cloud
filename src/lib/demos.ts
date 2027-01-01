// Paid dealership demonstrations (standing allowance Casey approved on 31 Dec 2026, 12:52 ET):
// from 1 Jan 2027, at most 10 dealerships, 6 paid credits each, 60 in total; only for a dealership whose permission to
// send its photos to Photoroom is recorded; free sandbox preview first where practical; Casey approves every
// demonstration before it goes to the dealer. Costs, processing time, review time, feedback and outcome are tracked here.
import type { Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";

export const DEMO_KEY = "demo_paid_authorization";
export const DEMO_TERMS = { max: 60, perDealer: 6, maxDealers: 10, startsAt: "2027-01-01T05:00:00.000Z" } as const; // midnight New York
export const OUTCOMES = ["not sent yet", "sent, no reply", "feedback received", "interested", "proposal sent", "paying customer", "declined"] as const;

export type DemoDealer = { name: string; startedAt: string; scenes: string[]; feedback?: string; outcome?: string; approvedAt?: string; approvedNote?: string };
export type DemoAuth = { max: number; perDealer: number; maxDealers: number; startsAt: string; approvedBy: string; used: number; done: string[]; caps: Record<string, number>; stageUsed: Record<string, number>; dealers: Record<string, DemoDealer> };

export async function demoAuth(db: Db): Promise<DemoAuth | null> {
  return (await db.query<{ value: DemoAuth }>("SELECT value FROM app_settings WHERE key = $1", [DEMO_KEY]))[0]?.value ?? null;
}

/** Records the standing allowance (idempotent: an existing record and its usage are kept). */
export async function authorizeDemos(db: Db, approvedBy: string) {
  const v: DemoAuth = { ...DEMO_TERMS, approvedBy, used: 0, done: [], caps: {}, stageUsed: {}, dealers: {} };
  await db.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING", [DEMO_KEY, JSON.stringify(v)]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'demo.allowance', $1, $2)", [DEMO_KEY, JSON.stringify({ ...DEMO_TERMS, approvedBy })]);
  return demoAuth(db);
}

/** The dealership a confirmed gallery belongs to, and whether its Photoroom permission is recorded. */
export async function galleryDealer(db: Db, sceneId: string): Promise<{ dealershipId: string; name: string; photos: string[]; permitted: boolean; evidence: string } | string> {
  const sc = (await db.query<{ status: string; collection: string; analysis: { confirmation?: { photos: string[] } } }>("SELECT status, collection, analysis FROM scenes WHERE id = $1", [sceneId]))[0];
  if (!sc) return "gallery not found";
  if (sc.status !== "locked" || !sc.analysis.confirmation?.photos.length) return "confirm the gallery's environment first";
  const { isLaunch } = await import("@/lib/photo/collections");
  if (!isLaunch(sc.collection)) return "this collection is still in development: demonstrations use Traditional Showroom or Luxury Charcoal Studio";
  const photos = sc.analysis.confirmation.photos;
  const rows = await db.query<{ dealership_id: string | null; name: string | null }>(
    `SELECT c.dealership_id, d.name FROM photos p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN dealerships d ON d.id = c.dealership_id WHERE p.id = ANY($1::uuid[])`, [photos]);
  const ids = [...new Set(rows.map((r) => r.dealership_id))];
  if (rows.length !== photos.length || ids.length !== 1 || !ids[0]) return "every photo in a demonstration must belong to one dealership's client record";
  const perm = (await db.query<{ granted: boolean; evidence: string }>("SELECT granted, evidence FROM permissions WHERE dealership_id = $1 AND scope = 'external_ai' ORDER BY recorded_at DESC LIMIT 1", [ids[0]]))[0];
  return { dealershipId: ids[0], name: rows[0].name ?? "dealership", photos, permitted: !!perm?.granted, evidence: perm?.evidence ?? "" };
}

/** Checks the allowance and queues a PAID demonstration of a confirmed gallery. Nothing is queued if any rule fails. */
export async function startDemo(db: Db, { sceneId, by, now = new Date() }: { sceneId: string; by: string; now?: Date }) {
  const a = await demoAuth(db);
  if (!a) throw new Error("No demonstration allowance is recorded.");
  if (now < new Date(a.startsAt)) throw new Error("The demonstration allowance starts on 1 January 2027.");
  const g = await galleryDealer(db, sceneId);
  if (typeof g === "string") throw new Error(g.charAt(0).toUpperCase() + g.slice(1) + ".");
  if (!g.permitted) throw new Error(`${g.name} has no recorded permission to send its photos to Photoroom. Record it on the prospect page first.`);
  const stage = `demo:${g.dealershipId}`;
  const isNew = a.caps[stage] == null;
  if (isNew && Object.keys(a.caps).length >= a.maxDealers) throw new Error(`The allowance covers ${a.maxDealers} dealerships, and all are used.`);
  const left = Math.min(a.perDealer - (a.stageUsed[stage] ?? 0), a.max - a.used);
  if (g.photos.length > left) throw new Error(`This gallery has ${g.photos.length} photos but only ${left} demonstration credit${left === 1 ? "" : "s"} ${left === 1 ? "is" : "are"} left for ${g.name}. Leave some photos out when confirming the gallery.`);
  const dealer: DemoDealer = a.dealers[g.dealershipId] ?? { name: g.name, startedAt: now.toISOString(), scenes: [] };
  if (!dealer.scenes.includes(sceneId)) dealer.scenes.push(sceneId);
  await db.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(value, '{caps}', COALESCE(value->'caps', '{}'::jsonb) || jsonb_build_object($2::text, $3::numeric)),
      '{dealers}', COALESCE(value->'dealers', '{}'::jsonb) || jsonb_build_object($4::text, $5::jsonb)), updated_at = now() WHERE key = $1`,
    [DEMO_KEY, stage, a.perDealer, g.dealershipId, JSON.stringify(dealer)]);
  const expPrefix = `demo-${sceneId.slice(0, 20)}-${now.getTime().toString(36)}`;
  await enqueue(db, "scene.run_gallery", { sceneId, expPrefix, paid: true, stage, auth: "demo" }, { key: `scene_run_demo:${expPrefix}`, maxAttempts: 1, priority: 8 });
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'demo.started', $2, $3)", [by, g.dealershipId, JSON.stringify({ sceneId, photos: g.photos.length, creditsLeftBefore: left, permission: g.evidence })]);
  return { dealer: g.name, photos: g.photos.length, creditsLeft: left - g.photos.length, expPrefix };
}

/** Free watermarked preview of a confirmed gallery (never delivered). */
export async function previewDemo(db: Db, { sceneId, by }: { sceneId: string; by: string }) {
  const g = await galleryDealer(db, sceneId);
  if (typeof g === "string") throw new Error(g.charAt(0).toUpperCase() + g.slice(1) + ".");
  if (!g.permitted) throw new Error(`${g.name} has no recorded permission to send its photos to Photoroom. Record it on the prospect page first.`);
  const expPrefix = `preview-${sceneId.slice(0, 20)}-${Date.now().toString(36)}`;
  await enqueue(db, "scene.run_gallery", { sceneId, expPrefix }, { key: `scene_run_preview:${expPrefix}`, maxAttempts: 1, priority: 8 });
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'demo.preview', $2, $3)", [by, g.dealershipId, JSON.stringify({ sceneId, photos: g.photos.length })]);
  return { dealer: g.name, photos: g.photos.length };
}

export type DemoRow = { dealershipId: string; name: string; credits: number; cap: number; photos: number; reviewed: number; approved: number; processingS: number; reviewS: number | null; feedback: string; outcome: string; approvedAt: string | null; startedAt: string };
/** Per dealership: credits used, photos, processing time (Photoroom + checks), your review time, feedback, outcome. */
export async function demoRows(db: Db): Promise<DemoRow[]> {
  const a = await demoAuth(db);
  if (!a) return [];
  const out: DemoRow[] = [];
  for (const [id, d] of Object.entries(a.dealers ?? {})) {
    const vs = await db.query<{ ms: number | null; qc: number | null; verdict: string | null; review_ms: number | null }>(
      `SELECT (v.params->>'ms')::numeric ms, (v.checks->'qc'->>'ms')::numeric qc, r.verdict, r.review_ms FROM photo_versions v
       LEFT JOIN LATERAL (SELECT verdict, review_ms FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
       WHERE v.provider = 'autoscene' AND v.sandbox = false AND v.params->>'stage' = $1`, [`demo:${id}`]);
    const rv = vs.map((v) => v.review_ms).filter((x): x is number => x != null);
    out.push({ dealershipId: id, name: d.name, credits: a.stageUsed?.[`demo:${id}`] ?? 0, cap: a.caps?.[`demo:${id}`] ?? a.perDealer, photos: vs.length,
      reviewed: vs.filter((v) => v.verdict).length, approved: vs.filter((v) => v.verdict === "acceptable").length,
      processingS: Math.round(vs.reduce((s, v) => s + Number(v.ms ?? 0) + Number(v.qc ?? 0), 0) / 1000),
      reviewS: rv.length ? Math.round(rv.reduce((s, x) => s + Number(x), 0) / 1000) : null,
      feedback: d.feedback ?? "", outcome: d.outcome ?? OUTCOMES[0], approvedAt: d.approvedAt ?? null, startedAt: d.startedAt });
  }
  return out.sort((p, q) => p.startedAt.localeCompare(q.startedAt));
}

/** Your approval of the whole demonstration before it goes to the dealer: every photo reviewed, at least one approved. */
export async function approveDemo(db: Db, dealershipId: string, note: string) {
  const row = (await demoRows(db)).find((r) => r.dealershipId === dealershipId);
  if (!row) throw new Error("No demonstration for this dealership.");
  if (!row.photos || row.reviewed < row.photos) throw new Error("Review every photo of the demonstration first.");
  if (!row.approved) throw new Error("No photo is approved: there is nothing to send.");
  await db.query(`UPDATE app_settings SET value = jsonb_set(value, ARRAY['dealers', $2, 'approvedAt'], to_jsonb($3::text)), updated_at = now() WHERE key = $1`, [DEMO_KEY, dealershipId, new Date().toISOString()]);
  await db.query(`UPDATE app_settings SET value = jsonb_set(value, ARRAY['dealers', $2, 'approvedNote'], to_jsonb($3::text)) WHERE key = $1`, [DEMO_KEY, dealershipId, note.slice(0, 500)]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'demo.approved', $1, $2)", [dealershipId, JSON.stringify({ approvedPhotos: row.approved, of: row.photos, note })]);
}

export async function saveDemoFollowUp(db: Db, dealershipId: string, feedback: string, outcome: string) {
  if (!OUTCOMES.includes(outcome as never)) throw new Error("Choose an outcome.");
  await db.query(`UPDATE app_settings SET value = jsonb_set(jsonb_set(value, ARRAY['dealers', $2, 'feedback'], to_jsonb($3::text)), ARRAY['dealers', $2, 'outcome'], to_jsonb($4::text)), updated_at = now() WHERE key = $1 AND value->'dealers' ? $2`,
    [DEMO_KEY, dealershipId, feedback.slice(0, 2000), outcome]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'demo.follow_up', $1, $2)", [dealershipId, JSON.stringify({ outcome })]);
}

/** A dealership's photos need a record to belong to before a demonstration (the Photoroom permission is checked
 *  through it). For a prospect this is a demonstration record: it is not counted or listed as a client until you
 *  convert the prospect, which clears the mark. */
export async function ensureDemoRecord(db: Db, dealershipId: string): Promise<string> {
  const ok = (await db.query("SELECT 1 FROM dealerships WHERE id = $1", [dealershipId])).length;
  if (!ok) throw new Error("Dealership not found.");
  await db.query(`INSERT INTO clients (dealership_id, status, preferences) VALUES ($1, 'onboarding', '{"demo_record": true}'::jsonb) ON CONFLICT (dealership_id) DO NOTHING`, [dealershipId]);
  return (await db.query<{ id: string }>("SELECT id FROM clients WHERE dealership_id = $1", [dealershipId]))[0].id;
}

/** The gallery (scene) id AutoScene uses for a vehicle name: same rule as analyseGallery. */
export const sceneIdFor = (vehicle: string) => vehicle.toLowerCase().replace(/[^a-z0-9]+/g, "-");
export const demoVehicle = (galleryTag: string, dealer: string) =>
  `${galleryTag.slice(8).replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())} – ${dealer}`.slice(0, 120);

/** Step 1–3 of the guided demonstration: checks permission and the allowance, then queues the free analysis on this PC. */
export async function prepareDemo(db: Db, { dealershipId, tag, photoIds, by }: { dealershipId: string; tag: string; photoIds: string[]; by: string }) {
  const d = (await db.query<{ name: string; client_id: string | null }>("SELECT x.name, c.id client_id FROM dealerships x LEFT JOIN clients c ON c.dealership_id = x.id WHERE x.id = $1", [dealershipId]))[0];
  if (!d?.client_id) throw new Error("Add this dealership's vehicle photos first.");
  if (!photoIds.length) throw new Error("Choose at least one photograph.");
  const rows = await db.query<{ id: string }>("SELECT id FROM photos WHERE id = ANY($1::uuid[]) AND client_id = $2 AND $3 = ANY(tags)", [photoIds, d.client_id, tag]);
  if (rows.length !== photoIds.length) throw new Error("Every photograph must be one of this vehicle's photos.");
  const perm = (await db.query<{ granted: boolean }>("SELECT granted FROM permissions WHERE dealership_id = $1 AND scope = 'external_ai' ORDER BY recorded_at DESC LIMIT 1", [dealershipId]))[0];
  if (!perm?.granted) throw new Error(`${d.name}'s permission to send their photos to Photoroom is not recorded yet.`);
  const a = await demoAuth(db);
  if (a) {
    const stage = `demo:${dealershipId}`;
    const left = Math.min(a.perDealer - (a.stageUsed[stage] ?? 0), a.max - a.used);
    if (a.caps[stage] == null && Object.keys(a.caps).length >= a.maxDealers) throw new Error(`All ${a.maxDealers} demonstration dealerships are used.`);
    if (photoIds.length > left) throw new Error(`Choose at most ${left} photograph${left === 1 ? "" : "s"}: that is what is left of ${d.name}'s demonstration credits.`);
  }
  // you ticked these as exterior photos in step 2: that is the person's confirmation of the photo type
  await db.query("UPDATE photos SET shot_type = 'exterior', shot_type_source = 'manual' WHERE id = ANY($1::uuid[]) AND (shot_type IS DISTINCT FROM 'exterior' OR shot_type_source IS DISTINCT FROM 'manual')", [photoIds]);
  const vehicle = demoVehicle(tag, d.name);
  await enqueue(db, "scene.analyse", { vehicle, photoIds }, { key: `scene_analyse:demo:${sceneIdFor(vehicle)}:${Date.now()}`, maxAttempts: 2, priority: 9 });
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'demo.prepared', $2, $3)", [by, dealershipId, JSON.stringify({ tag, photos: photoIds.length })]);
  return { sceneId: sceneIdFor(vehicle) };
}
