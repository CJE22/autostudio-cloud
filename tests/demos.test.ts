// Dealership demonstrations (allowance approved 31 Dec 2026): 10 dealerships x 6 credits = 60, from 1 Jan 2027,
// only with recorded Photoroom permission, only the dealership's own photos; tracked per dealership.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-demo-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { ensureRules, setRuleStatus } from "@/lib/photo/qc";
import { scenePrompt } from "@/lib/photo/autoscene";
import { authorizeDemos, demoAuth, demoRows, startDemo, approveDemo, saveDemoFollowUp, DEMO_KEY } from "@/lib/demos";

const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 300, confirmed_at: "", attestation: "" };
const JAN2 = new Date("2027-01-02T15:00:00Z");
let db: Db;
let dealer = "", client = "";
function fake() {
  let edits = 0;
  const f = (async (url: string) => {
    if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: "plus", images: { available: 900, subscription: 1000 } }), { status: 200 });
    edits++;
    const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 30, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, edits: () => edits };
}
async function dealerWithPhotos(name: string, n: number, permitted = true) {
  const d = (await db.query<{ id: string }>("INSERT INTO dealerships (name) VALUES ($1) RETURNING id", [name]))[0].id;
  const c = (await db.query<{ id: string }>("INSERT INTO clients (dealership_id) VALUES ($1) RETURNING id", [d]))[0].id;
  if (permitted) await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'external_ai', true, 'email 2 Jan')", [d]);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 90 + i * 10, g: 80, b: 70 } } }).jpeg().toBuffer();
    const id = (await addPhoto(db, { buf: jpg, name: `${name}-${i}.jpg`, basis: "dealer_written_permission", shotType: "exterior", clientId: c } as never)).id;
    await db.query("UPDATE photos SET client_id = $2 WHERE id = $1", [id, c]);
    ids.push(id);
  }
  const sid = `sc-${name}`;
  await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis) VALUES ($1, 'Car', $2, 'showroom', 'daylight-grid', NULL, 1, '{}', $3, 'locked', $4)`,
    [sid, ids, scenePrompt("showroom" as never, "daylight-grid", null), JSON.stringify({ confirmation: { photos: ids } })]);
  return { d, c, sid, ids };
}

afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  db = await getDb();
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  await ensureRules(db); await setRuleStatus(db, "qc.suitability_gate", "disabled", "test", "no models in tests");
  for (const x of ["jobs", "usage_events", "photo_versions", "scenes", "photos", "permissions", "clients", "dealerships"]) await db.query(`DELETE FROM ${x}`);
  await db.query("DELETE FROM app_settings WHERE key IN ('photoroom_production', $1)", [DEMO_KEY]);
  await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1)", [JSON.stringify(PLAN)]);
  const { setMonthlyLimit } = await import("@/lib/spend"); await setMonthlyLimit(db, "photoroom", 50);
  await authorizeDemos(db, "test");
});

describe("demonstration allowance", () => {
  it("refuses before 1 January 2027 and without recorded permission", async () => {
    const a = await dealerWithPhotos("A", 3);
    await expect(startDemo(db, { sceneId: a.sid, by: "t", now: new Date("2026-12-31T20:00:00Z") })).rejects.toThrow(/1 January 2027/);
    const b = await dealerWithPhotos("B", 3, false);
    await expect(startDemo(db, { sceneId: b.sid, by: "t", now: JAN2 })).rejects.toThrow(/no recorded permission/);
  });
  it("caps one dealership at 6 credits and refuses a 7-photo gallery", async () => {
    const a = await dealerWithPhotos("A", 7);
    await expect(startDemo(db, { sceneId: a.sid, by: "t", now: JAN2 })).rejects.toThrow(/only 6 demonstration credits/);
  });
  it("covers at most 10 dealerships", async () => {
    for (let i = 0; i < 10; i++) { const x = await dealerWithPhotos(`D${i}`, 1); await startDemo(db, { sceneId: x.sid, by: "t", now: JAN2 }); }
    const y = await dealerWithPhotos("D10", 1);
    await expect(startDemo(db, { sceneId: y.sid, by: "t", now: JAN2 })).rejects.toThrow(/10 dealerships/);
  });
  it("refuses a gallery mixing two dealerships' photos", async () => {
    const a = await dealerWithPhotos("A", 2), b = await dealerWithPhotos("B", 2);
    await db.query("UPDATE scenes SET analysis = $2 WHERE id = $1", [a.sid, JSON.stringify({ confirmation: { photos: [...a.ids, b.ids[0]] } })]);
    await expect(startDemo(db, { sceneId: a.sid, by: "t", now: JAN2 })).rejects.toThrow(/one dealership/);
  });
});

describe("paid demonstration run", () => {
  it("uses the demonstration allowance, one credit per photo, tracked per dealership; approval needs every photo reviewed", async () => {
    const a = await dealerWithPhotos("A", 2);
    await startDemo(db, { sceneId: a.sid, by: "t", now: JAN2 });
    const { f, edits } = fake();
    const kinds = ["scene.run_gallery", "scene.finish_gallery", "photo.scene_render_paid"];
    const realNow = Date.now; Date.now = () => JAN2.getTime();          // the allowance starts on 1 Jan 2027
    try { for (let i = 0; i < 20; i++) if (!(await runOnce(db, "t", f, kinds))) break; } finally { Date.now = realNow; }
    const auth = await demoAuth(db);
    expect(edits()).toBeGreaterThanOrEqual(1);
    expect(auth!.used).toBe(edits());
    expect(auth!.stageUsed[`demo:${a.d}`]).toBe(edits());
    const coll = (await db.query("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0];
    expect(coll ? (coll as { value: { used: number } }).value.used : 0).toBe(0);   // the test credits are untouched
    const rows = await demoRows(db);
    expect(rows[0].credits).toBe(edits());
    await expect(approveDemo(db, a.d, "")).rejects.toThrow(/Review every photo/);
    await saveDemoFollowUp(db, a.d, "liked the showroom", "interested");
    expect((await demoRows(db))[0].outcome).toBe("interested");
  });
});
