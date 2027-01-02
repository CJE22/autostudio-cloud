// Launch improvements (30 Dec 2026): exclusion triage, indoor environment suggestion, hero guidance default,
// one-click confirmation, and the PAID AutoScene path's credit protection, tested without any real call.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-launch-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { POST } from "@/app/api/collections/test/route";
import { ensureRules, setRuleStatus } from "@/lib/photo/qc";
import { classifyExclusion, suggestIndoor, defaultGuidance, confirmScene, scenePrompt } from "@/lib/photo/autoscene";

const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 300, confirmed_at: "", attestation: "" };
const CONFIRM = "paid-test-credits-authorized-2026-12-28";
let db: Db;
let ids: string[] = [];
function fake() {
  let available = 500, edits = 0;
  const f = (async (url: string) => {
    if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: "plus", images: { available, subscription: 1000 } }), { status: 200 });
    edits++; await new Promise((r) => setTimeout(r, 20)); available -= 1;
    const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 30, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, edits: () => edits };
}
const kinds = ["scene.run_gallery", "scene.finish_gallery", "photo.scene_render_paid", "photo.scene_render", "photo.scene_qc"];
const run = async (f: typeof fetch) => { for (let i = 0; i < 40; i++) if (!(await runOnce(db, "t", f, kinds))) break; };
const req = (body: unknown) => new Request("http://127.0.0.1:3000/api/collections/test", { method: "POST", body: JSON.stringify(body) });
async function scene(id: string, collection: string, variant: string, status = "selected") {
  await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis) VALUES ($1, 'Test car', $2, $3, $4, NULL, 1, '{}', $5, $6, $7)
    ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, collection = EXCLUDED.collection, variant = EXCLUDED.variant, analysis = EXCLUDED.analysis`,
    [id, ids, collection, variant, scenePrompt(collection as never, variant, null), status, JSON.stringify({ choice: { usable: ids.slice(0, 2), flagged: [], review: [{ photoId: ids[2], why: "vehicle may be cut off at the right of the frame" }], excluded: [] } })]);
}

afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  db = await getDb();
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  await ensureRules(db); await setRuleStatus(db, "qc.suitability_gate", "disabled", "test", "models not available in tests");
  for (const x of ["jobs", "usage_events", "photo_versions", "scenes", "photos"]) await db.query(`DELETE FROM ${x}`);
  await db.query("DELETE FROM app_settings WHERE key IN ('photoroom_production', 'collection_paid_authorization', 'photoroom_throttle')");
  await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1)", [JSON.stringify(PLAN)]);
  await db.query("INSERT INTO app_settings (key, value) VALUES ('collection_paid_authorization', $1)", [JSON.stringify({ max: 100, used: 22, done: [] })]);
  const { setMonthlyLimit } = await import("@/lib/spend"); await setMonthlyLimit(db, "photoroom", 50);
  ids = [];
  for (let i = 0; i < 3; i++) {
    const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 100 + i * 20, g: 80, b: 90 } } }).jpeg().toBuffer();
    ids.push((await addPhoto(db, { buf: jpg, name: `car${i}.jpg`, basis: "own_photos", shotType: "exterior" })).id);
  }
});

describe("exclusion triage (Stage 3a reasons)", () => {
  it("keeps fused objects, large overlaps and real obstructions out; sends the rest to a person", () => {
    expect(classifyExclusion("other objects joined to the vehicle would be kept with it (26% of the vehicle's size); vehicle may be cut off at the right of the frame")).toBe("hard");
    expect(classifyExclusion("other objects joined to the vehicle would be kept with it (7% of the vehicle's size); another vehicle behind it, overlapping (63% of its size)")).toBe("hard");
    expect(classifyExclusion("bicycle in front of the vehicle, hiding 3.5% of it; something may be standing in front of the vehicle (2.5% of it)")).toBe("hard");
    expect(classifyExclusion("another vehicle behind it, overlapping (22% of its size)")).toBe("review");
    expect(classifyExclusion("other objects joined to the vehicle would be kept with it (8% of the vehicle's size); another vehicle behind it, overlapping (22% of its size)")).toBe("review");
    expect(classifyExclusion("vehicle cut off at the top of the frame")).toBe("review");
    expect(classifyExclusion("vehicle cut off at the left of the frame; chair in front of the vehicle, hiding 0.4% of it; chair in front of the vehicle, hiding 0.3% of it; vehicle may be cut off at the right of the frame")).toBe("review");
    expect(classifyExclusion("a person next to the vehicle")).toBe("hard");
  });
});

describe("indoor environment suggestion", () => {
  const s = (o: Partial<{ bgLuma: number; tubes: number; panels: number }>) => ({ bgLuma: 0.5, darkShare: 0.1, tubes: 0, spots: 0, panels: 0, brightShare: 0.01, ...o });
  it("dark place -> charcoal; point lights -> spotlights; tubes -> tube ceiling; otherwise daylight", () => {
    expect(suggestIndoor([{ surroundings: s({ bgLuma: 0.12 }), pattern: "soft, diffuse light" }, { surroundings: s({ bgLuma: 0.1 }), pattern: null }])).toMatchObject({ collection: "charcoal", variant: "neutral" });
    expect(suggestIndoor([{ surroundings: s({}), pattern: "many small point lights" }])).toMatchObject({ collection: "showroom", variant: "spotlight-grid" });
    expect(suggestIndoor([{ surroundings: s({ tubes: 7, bgLuma: 0.27 }), pattern: "soft, diffuse light" }, { surroundings: s({ tubes: 4 }), pattern: null }])).toMatchObject({ collection: "showroom", variant: "tube-ceiling" });
    expect(suggestIndoor([{ surroundings: s({ panels: 5 }), pattern: "mixed" }])).toMatchObject({ collection: "showroom", variant: "daylight-grid" });
  });
  it("hero guidance is on indoors and off outdoors", () => {
    expect(defaultGuidance("showroom")).toEqual({ scale: 0.6 });
    expect(defaultGuidance("charcoal")).toEqual({ scale: 0.6 });
    expect(defaultGuidance("outdoor-lot")).toBeNull();
  });
});

describe("one-click confirmation", () => {
  it("nothing renders before confirmation; confirming records corrections and included photos", async () => {
    await scene("g1", "showroom", "daylight-grid");
    await enqueue(db, "scene.run_gallery", { sceneId: "g1", expPrefix: "x1", guidance: null }, { key: "r1", maxAttempts: 1 });
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(0);
    expect((await db.query<{ last_error: string }>("SELECT last_error FROM jobs WHERE kind = 'scene.run_gallery'"))[0].last_error).toMatch(/not been confirmed/);
    const c = await confirmScene(db, { sceneId: "g1", collection: "charcoal", variant: "neutral", include: [ids[2]], by: "owner", seconds: 6 });
    expect(c.corrected).toBe(true);
    expect(c.photos).toEqual(ids);
    expect((await db.query<{ status: string }>("SELECT status FROM scenes WHERE id = 'g1'"))[0].status).toBe("locked");
  });
});

describe("paid AutoScene renders (no real calls)", () => {
  it("renders each confirmed photo once within the stage ceiling, never twice", async () => {
    await scene("g2", "showroom", "daylight-grid"); await confirmScene(db, { sceneId: "g2", collection: "showroom", variant: "daylight-grid", by: "owner" });
    await db.query("UPDATE app_settings SET value = value || '{\"caps\": {\"3b\": 2}}'::jsonb WHERE key = 'collection_paid_authorization'");
    await enqueue(db, "scene.run_gallery", { sceneId: "g2", expPrefix: "p1", guidance: null, paid: true, stage: "3b" }, { key: "rp1", maxAttempts: 1 });
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(2);
    const a = (await db.query<{ value: { used: number; stageUsed: Record<string, number>; done: string[] } }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0].value;
    expect(a.used).toBe(24); expect(a.stageUsed["3b"]).toBe(2); expect(a.done.length).toBe(2);
    expect((await db.query("SELECT 1 FROM photo_versions WHERE provider = 'autoscene' AND sandbox = false")).length).toBe(2);
    // the same run again (even by hand) sends nothing more
    await db.query("UPDATE jobs SET status = 'queued', attempts = 0, run_after = now() - interval '1 second'");
    const fk2 = fake(); await run(fk2.f);
    expect(fk2.edits()).toBe(0);
    expect((await db.query<{ n: number }>("SELECT count(*)::int n FROM usage_events WHERE operation = 'production.scene_render' AND ok")).at(0)!.n).toBe(2);
  });
  it("the stage ceiling holds when renders run at the same time, and without a ceiling nothing is sent", async () => {
    await scene("g3", "showroom", "daylight-grid", "locked");
    await db.query("UPDATE scenes SET analysis = analysis || $1::jsonb WHERE id = 'g3'", [JSON.stringify({ confirmation: { photos: ids } })]);
    for (const p of ids) await enqueue(db, "photo.scene_render_paid", { sceneId: "g3", photoId: p, expId: "c1-prompt", guidance: null, stage: "3b" }, { key: `c1:${p}`, maxAttempts: 1 });
    const fk0 = fake(); await run(fk0.f);
    expect(fk0.edits()).toBe(0);                                   // no allowance set for 3b
    await db.query("UPDATE jobs SET status = 'queued', attempts = 0, run_after = now() - interval '1 second'");
    await db.query("UPDATE app_settings SET value = value || '{\"caps\": {\"3b\": 1}}'::jsonb WHERE key = 'collection_paid_authorization'");
    const fk = fake();
    await Promise.all([runOnce(db, "w1", fk.f, kinds), runOnce(db, "w2", fk.f, kinds), runOnce(db, "w3", fk.f, kinds)]);
    await run(fk.f);
    expect(fk.edits()).toBe(1);
  });
  it("never renders a preview collection on paid credits until its validation is approved", async () => {
    await scene("g6", "charcoal", "graphite-studio"); await confirmScene(db, { sceneId: "g6", collection: "charcoal", variant: "graphite-studio", light: "dim", by: "owner" });
    const sc = (await db.query<{ prompt: string; seed: string }>("SELECT prompt, seed FROM scenes WHERE id = 'g6'"))[0];
    expect(sc.prompt).toContain("a calm, lower light level"); expect(Number(sc.seed)).toBe(27010104);
    await db.query("UPDATE app_settings SET value = value || '{\"caps\": {\"3b\": 5}}'::jsonb WHERE key = 'collection_paid_authorization'");
    await enqueue(db, "scene.run_gallery", { sceneId: "g6", expPrefix: "pv", guidance: null, paid: true, stage: "3b" }, { key: "rpv", maxAttempts: 1 });
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(0);
    expect((await db.query("SELECT 1 FROM photo_versions WHERE sandbox = false")).length).toBe(0);
  });
  it("refuses unconfirmed galleries, collections in development and more photos than the allowance", async () => {
    await scene("g4", "showroom", "daylight-grid");
    let r = await POST(req({ action: "scene-paid-run", confirm: CONFIRM, stage: "3b", maxCredits: 19, sceneIds: ["g4"], expPrefix: "z" }));
    expect(r.status).toBe(400);
    await scene("g5", "gray-studio", "mid"); await confirmScene(db, { sceneId: "g5", collection: "gray-studio", variant: "mid", by: "owner" });
    r = await POST(req({ action: "scene-paid-run", confirm: CONFIRM, stage: "3b", maxCredits: 19, sceneIds: ["g5"], expPrefix: "z" }));
    expect(r.status).toBe(400);
    await confirmScene(db, { sceneId: "g4", collection: "showroom", variant: "daylight-grid", by: "owner", include: [ids[2]] });
    r = await POST(req({ action: "scene-paid-run", confirm: CONFIRM, stage: "3b", maxCredits: 2, sceneIds: ["g4"], expPrefix: "z" }));
    expect(r.status).toBe(400);                                     // 3 photos, 2 credits: nothing queued
    expect((await db.query("SELECT 1 FROM jobs")).length).toBe(0);
    r = await POST(req({ action: "scene-paid-run", confirm: "wrong", stage: "3b", maxCredits: 19, sceneIds: ["g4"], expPrefix: "z" }));
    expect(r.status).toBe(400);
  });
});
