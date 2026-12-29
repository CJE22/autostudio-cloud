// Representative collection test: the plan, the prompts, the two-vehicle guard, the free sandbox handler (network fully
// mocked: no request leaves the machine) and the stage route.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-coll-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { COLLECTIONS, CRITERIA, TEST_PLAN, collectionPrompt } from "@/lib/photo/collections";
import { TEST_PROVIDER, runCollectionTest, vehicleGuard } from "@/lib/photo/collection-test";
import { FLAWS } from "@/lib/photo/flaws";

let db: Db;
beforeAll(async () => { db = await getDb();
  // the local check models are not available in tests: the suitability gate is tested on its own (qc.test.ts)
  const { ensureRules, setRuleStatus } = await import("@/lib/photo/qc"); await ensureRules(db); await setRuleStatus(db, "qc.suitability_gate", "disabled", "test", "models not available in tests"); });
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

describe("test plan", () => {
  it("has 51 renders in three stages (14, 12, 25) with unique ids", () => {
    expect(TEST_PLAN).toHaveLength(51);
    expect([1, 2, 3].map((s) => TEST_PLAN.filter((t) => t.stage === s).length)).toEqual([14, 12, 25]);
    expect(new Set(TEST_PLAN.map((t) => t.id)).size).toBe(51);
  });
  it("covers all six collections and both Outdoor Lot variations", () => {
    for (const c of COLLECTIONS) expect(TEST_PLAN.some((t) => t.collection === c.key)).toBe(true);
    const outdoor = new Set(TEST_PLAN.filter((t) => t.collection === "outdoor-lot").map((t) => t.variant));
    expect(outdoor).toEqual(new Set(["modern-dealership", "minimalist-outdoor"]));
  });
  it("builds a prompt for every planned render, never asking to change the vehicle", () => {
    for (const t of TEST_PLAN) {
      const p = collectionPrompt(t.collection, t.variant, t.wording, t.weather);
      expect(p.length).toBeGreaterThan(40);
      expect(p).not.toMatch(/repaint|new wheels|change the car|replace the vehicle/i);
    }
  });
  it("every review criterion is a known flaw", () => {
    const known = new Set(FLAWS.map(([k]) => k));
    for (const [code] of CRITERIA) expect(known.has(code)).toBe(true);
  });
});

let shade = 0;
async function photo(tags: string[] = []) {
  const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 120, g: 80, b: (shade++ * 7) % 255 } } }).jpeg().toBuffer();
  const p = await addPhoto(db, { buf: jpg, name: "city.jpg", basis: "own_photos", shotType: "exterior" });
  if (tags.length) await db.query("UPDATE photos SET tags = tags || $2::text[] WHERE id = $1", [p.id, tags]);
  return p.id;
}

describe("two-vehicle guard", () => {
  beforeEach(async () => { for (const t of ["jobs", "usage_events", "photo_versions", "photos"]) await db.query(`DELETE FROM ${t}`); });
  it("stops a photo tagged as two vehicles and lets a single-vehicle photo through", async () => {
    expect(await vehicleGuard(db, await photo(["two vehicles"]))).toMatch(/more than one vehicle/);
    expect(await vehicleGuard(db, await photo())).toBeNull();
  });
  it("stops a photo whose outline check found a second vehicle, without calling the renderer", async () => {
    const id = await photo();
    await db.query("INSERT INTO photo_versions (photo_id, kind, provider, path, sandbox, params, checks) VALUES ($1, 'cutout', 'x', 'x.png', true, '{}', $2)",
      [id, JSON.stringify({ flags: [{ code: "second_vehicle", severity: "warning" }] })]);
    const t = TEST_PLAN[0];
    await db.query("UPDATE photos SET id = $2 WHERE id = $1", [id, t.photoId]).catch(() => undefined);
    let called = 0;
    const guarded = (await db.query<{ id: string }>("SELECT id FROM photos WHERE id = $1", [t.photoId])).length;
    if (guarded) await expect(runCollectionTest(db, t.id, async () => { called++; return Buffer.alloc(0); })).rejects.toThrow(/Nothing was sent/);
    expect(called).toBe(0);
  });
});

describe("sandbox render", () => {
  const t = TEST_PLAN[0];
  beforeEach(async () => {
    for (const x of ["jobs", "usage_events", "photo_versions", "photos"]) await db.query(`DELETE FROM ${x}`);
    const id = await photo();
    await db.query("UPDATE photos SET id = $2 WHERE id = $1", [id, t.photoId]);
  });
  it("saves the result as a sandbox test version that is never approved, and does not render twice", async () => {
    let calls = 0;
    const render = async (image: Buffer) => { calls++; return sharp(image).png().toBuffer(); };
    const r = await runCollectionTest(db, t.id, render);
    expect(r).toHaveProperty("versionId");
    const v = (await db.query<{ provider: string; sandbox: boolean; params: { testId: string; collection: string; ms: number }; checks: { verdict: string; flags: { code: string }[] } }>(
      "SELECT provider, sandbox, params, checks FROM photo_versions WHERE photo_id = $1", [t.photoId]));
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ provider: TEST_PROVIDER, sandbox: true, params: { testId: t.id, collection: t.collection } });
    expect(v[0].checks.verdict).toBe("test");
    expect(v[0].checks.flags.map((f) => f.code)).toContain("sandbox_watermark");
    expect(await runCollectionTest(db, t.id, render)).toMatchObject({ reused: true });
    expect(calls).toBe(1);
  });
  it("the job handler uses only the sandbox key and records free usage", async () => {
    process.env.PHOTOROOM_API_KEY = "sandbox_0123456789abcdef"; process.env.PHOTOROOM_PRODUCTION_KEY = "";
    const { POST } = await import("@/app/api/collections/test/route");
    const res = await (await POST(new Request("http://127.0.0.1:3000/api/collections/test", { method: "POST", body: JSON.stringify({ stage: 1, confirm: "free-sandbox-only" }) }))).json();
    expect(res).toMatchObject({ stage: 1, renders: 14, queued: 14 });
    const again = await (await POST(new Request("http://127.0.0.1:3000/api/collections/test", { method: "POST", body: JSON.stringify({ stage: 1, confirm: "free-sandbox-only" }) }))).json();
    expect(again.queued).toBe(0);
    const keys: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      keys.push(String((init?.headers as Record<string, string>)?.["x-api-key"] ?? ""));
      const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } }).png().toBuffer();
      return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    // only the one photo that exists in this test database can run; the others fail permanently ("photo not found")
    for (let i = 0; i < 30; i++) if (!(await runOnce(db, "t", f, ["photo.collection_test"]))) break;
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => k === "sandbox_0123456789abcdef")).toBe(true);
    const u = await db.query<{ sandbox: boolean; cost_usd: string }>("SELECT sandbox, cost_usd FROM usage_events WHERE operation = 'sandbox.collection_test' AND ok");
    expect(u.length).toBe(keys.length);
    expect(u.every((x) => x.sandbox && Number(x.cost_usd) === 0)).toBe(true);
  });
  it("refuses to queue without the free-sandbox confirmation", async () => {
    const { POST } = await import("@/app/api/collections/test/route");
    const r = await POST(new Request("http://127.0.0.1:3000/api/collections/test", { method: "POST", body: JSON.stringify({ stage: 1 }) }));
    expect(r.status).toBe(400);
  });
});

describe("outdoor light estimate", () => {
  it("decides only when both scene measures agree, otherwise says uncertain", async () => {
    const { outdoorLight } = await import("@/lib/photo/conditions");
    expect(outdoorLight(0.22, 0.03).light).toBe("sun");
    expect(outdoorLight(0.11, 0.5).light).toBe("overcast");
    expect(outdoorLight(0.25, 0.2).light).toBe("uncertain");
    expect(outdoorLight(0.16, 0.04).light).toBe("uncertain");
  });
  it("the conditions table exists and accepts a measurement", async () => {
    const id = await photo();
    await db.query("INSERT INTO photo_conditions (photo_id, place, place_confidence, light) VALUES ($1, 'outdoor', 0.98, 'uncertain')", [id]);
    expect((await db.query("SELECT 1 FROM photo_conditions WHERE photo_id = $1", [id])).length).toBe(1);
  });
});
