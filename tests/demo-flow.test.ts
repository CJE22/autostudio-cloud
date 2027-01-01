// The whole guided demonstration with a SIMULATED Photoroom (no network, no credits): prospect photos → permission →
// check → style → free preview → paid demonstration within the allowance → owner review → approval → download list.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-demoflow-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { runOnce } from "@/lib/jobs/runner";
import { enqueue } from "@/lib/jobs/queue";
import { addPhoto } from "@/lib/photo/library";
import { ensureRules, setRuleStatus } from "@/lib/photo/qc";
import { confirmScene, scenePrompt } from "@/lib/photo/autoscene";
import { approveDemo, authorizeDemos, demoAuth, demoRows, ensureDemoRecord, prepareDemo, startDemo } from "@/lib/demos";
import { simpleGallery } from "@/lib/photo/simple";

const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 300, confirmed_at: "", attestation: "" };
const JAN2 = new Date("2027-01-02T15:00:00Z");
const KINDS = ["scene.run_gallery", "scene.finish_gallery", "photo.scene_render_paid", "photo.scene_render", "photo.scene_qc"];
let db: Db;
const calls = { sandbox: 0, paid: 0 };
const f = (async (url: string, init?: RequestInit) => {
  if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: "plus", images: { available: 900, subscription: 1000 } }), { status: 200 });
  const key = new Headers(init?.headers).get("x-api-key") ?? "";
  if (key.startsWith("sandbox_")) calls.sandbox++; else calls.paid++;
  const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 40, g: 40, b: 40, alpha: 1 } } }).png().toBuffer();
  return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
}) as unknown as typeof fetch;
const run = async () => { const real = Date.now; Date.now = () => JAN2.getTime(); try { for (let i = 0; i < 60; i++) if (!(await runOnce(db, "t", f, KINDS))) break; } finally { Date.now = real; } };

beforeAll(async () => {
  db = await getDb();
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  process.env.PHOTOROOM_API_KEY = "sandbox_0123456789abcdef";
  await ensureRules(db); await setRuleStatus(db, "qc.suitability_gate", "disabled", "test", "no models in tests");
  await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(PLAN)]);
  const { setMonthlyLimit } = await import("@/lib/spend"); await setMonthlyLimit(db, "photoroom", 50);
  await authorizeDemos(db, "test");
});
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

describe("guided demonstration, end to end (simulated Photoroom)", () => {
  it("runs every step with the safeguards in place", async () => {
    const dealer = (await db.query<{ id: string }>("INSERT INTO dealerships (name, is_test) VALUES ('TEST Flow Motors', true) RETURNING id"))[0].id;
    const client = await ensureDemoRecord(db, dealer);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 120 + i * 20, g: 60, b: 60 } } }).jpeg().toBuffer();
      ids.push((await addPhoto(db, { buf: jpg, name: `car${i}.jpg`, basis: "dealer_provided_folder", clientId: client, tags: ["gallery:test-sedan"] } as never)).id);
    }
    await db.query("UPDATE photos SET client_id = $2 WHERE id = ANY($1::uuid[])", [ids, client]);
    // step 3: no permission → refused, nothing queued
    await expect(prepareDemo(db, { dealershipId: dealer, tag: "gallery:test-sedan", photoIds: ids, by: "t" })).rejects.toThrow(/permission/);
    await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'external_ai', true, 'SIMULATED')", [dealer]);
    const { sceneId } = await prepareDemo(db, { dealershipId: dealer, tag: "gallery:test-sedan", photoIds: ids, by: "t" });
    const types = await db.query<{ shot_type: string; shot_type_source: string }>("SELECT shot_type, shot_type_source FROM photos WHERE id = ANY($1::uuid[])", [ids]);
    expect(types.every((t) => t.shot_type === "exterior" && t.shot_type_source === "manual")).toBe(true);
    // the analysis itself needs the local models; here its result is written directly
    await db.query("DELETE FROM jobs WHERE kind = 'scene.analyse'");
    await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis) VALUES ($1, 'Test Sedan – TEST Flow Motors', $2, 'showroom', 'daylight-grid', NULL, 1, '{}', $3, 'selected', $4)`,
      [sceneId, ids, scenePrompt("showroom" as never, "daylight-grid", null), JSON.stringify({ choice: { usable: ids, flagged: [], review: [], excluded: [] } })]);
    // nothing renders before the style is chosen
    await enqueue(db, "scene.run_gallery", { sceneId, expPrefix: "early" }, { key: "early", maxAttempts: 1 });
    await run();
    expect(calls.sandbox + calls.paid).toBe(0);
    // step 4–6: style, free preview (sandbox only)
    await confirmScene(db, { sceneId, collection: "charcoal", variant: "neutral", by: "t" });
    await enqueue(db, "scene.run_gallery", { sceneId, expPrefix: "preview-x" }, { key: "preview-x", maxAttempts: 1 });
    await run();
    expect(calls.sandbox).toBeGreaterThanOrEqual(1);
    expect(calls.paid).toBe(0);
    expect((await demoAuth(db))!.used).toBe(0);
    // step 7: paid demonstration within the allowance
    await startDemo(db, { sceneId, by: "t", now: JAN2 });
    await run();
    const a = await demoAuth(db);
    expect(calls.paid).toBeGreaterThanOrEqual(1);
    expect(a!.used).toBe(calls.paid);
    expect(a!.stageUsed[`demo:${dealer}`]).toBe(calls.paid);
    // step 8: nothing is approved automatically; approval needs every photo reviewed
    const paid = await db.query<{ id: string }>("SELECT id FROM photo_versions WHERE provider = 'autoscene' AND NOT sandbox");
    expect(paid.length).toBe(calls.paid);
    expect((await simpleGallery(db, "gallery:test-sedan")).filter((r) => r.verdict === "acceptable").length).toBe(0);
    await expect(approveDemo(db, dealer, "")).rejects.toThrow(/Review every photo/);
    for (const v of paid) {
      await db.query("INSERT INTO version_reviews (version_id, reviewer, verdict) VALUES ($1, 'owner', 'acceptable')", [v.id]);
      await db.query("UPDATE photo_versions SET review = 'approved', reviewed_at = now() WHERE id = $1", [v.id]);
    }
    await approveDemo(db, dealer, "looks right");
    expect((await demoRows(db))[0].approvedAt).toBeTruthy();
    const download = (await simpleGallery(db, "gallery:test-sedan")).filter((r) => r.verdict === "acceptable" && !r.sandbox);
    expect(download.length).toBe(paid.length);
  });
});
