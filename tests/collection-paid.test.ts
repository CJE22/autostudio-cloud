// Paid collection test renders (authorized 28 Dec 2026: up to 100 existing credits). Network fully mocked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-cpaid-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { productionCallsThisMonth } from "@/lib/photo/production";
import { TEST_PLAN, collectionPrompt } from "@/lib/photo/collections";
import { GET, POST } from "@/app/api/collections/test/route";

let db: Db;
const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 300, confirmed_at: "", attestation: "" };
const CONFIRM = "paid-test-credits-authorized-2026-12-28";
const t = TEST_PLAN[0];
function fake(o: { status?: number } = {}) {
  let available = 969.2, edits = 0; const bodies: FormData[] = []; const heads: Record<string, string>[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: "plus", images: { available, subscription: 1000 } }), { status: 200 });
    edits++; bodies.push(init?.body as FormData); heads.push(init?.headers as Record<string, string>);
    if (o.status) return new Response("busy", { status: o.status });
    available = +(available - 1).toFixed(2);
    const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } }).png().toBuffer();
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, edits: () => edits, bodies, heads };
}
const req = (body?: unknown) => new Request("http://127.0.0.1:3000/api/collections/test", body ? { method: "POST", body: JSON.stringify(body) } : undefined);
const run = async (f: typeof fetch) => { for (let i = 0; i < 20; i++) if (!(await runOnce(db, "t", f, ["photo.collection_test_paid", "photo.collection_test"]))) break; };
const auth = async () => (await db.query<{ value: { used: number; max: number; done: string[] } }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value;

beforeAll(async () => { db = await getDb();
  // the local check models are not available in tests: the suitability gate is tested on its own (qc.test.ts)
  const { ensureRules, setRuleStatus } = await import("@/lib/photo/qc"); await ensureRules(db); await setRuleStatus(db, "qc.suitability_gate", "disabled", "test", "models not available in tests"); });
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  for (const x of ["jobs", "usage_events", "photo_versions", "photos"]) await db.query(`DELETE FROM ${x}`);
  await db.query("DELETE FROM app_settings WHERE key IN ('photoroom_production', 'collection_paid_authorization')");
  await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1)", [JSON.stringify(PLAN)]);
  const { setMonthlyLimit } = await import("@/lib/spend"); await setMonthlyLimit(db, "photoroom", 50);
  const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 120, g: 80, b: 90 } } }).jpeg().toBuffer();
  const id = (await addPhoto(db, { buf: jpg, name: "city.jpg", basis: "own_photos", shotType: "exterior" })).id;
  await db.query("UPDATE photos SET shot_type_source = 'manual' WHERE id = $1", [id]);
  await db.query("UPDATE photos SET id = $2 WHERE id = $1", [id, t.photoId]);
});

describe("paid collection tests", () => {
  it("replaces the queued free job, sends the same request once with the paid key, and tracks credits", async () => {
    await enqueue(db, "photo.collection_test", { testId: t.id, photoId: t.photoId }, { key: `collection_test:${t.id}`, maxAttempts: 2, runAfter: new Date(Date.now() + 86400_000) });
    const r = await (await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM, maxCredits: 12 }))).json();
    expect(r.queued).toBe(14);
    expect((await auth() as unknown as { caps: Record<string, number> }).caps).toEqual({ "1": 12 });
    expect((await db.query<{ status: string }>("SELECT status FROM jobs WHERE kind = 'photo.collection_test'"))[0].status).toBe("cancelled");
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(2);   // the one photo in this test database has two stage-1 tests (wordings A and B); the rest stop before any call
    expect(fk.heads[0]["x-api-key"]).toBe("PRODKEY_0123456789abcdef");
    expect(fk.bodies[0].get("background.prompt")).toBe(collectionPrompt(t.collection, t.variant, t.wording, t.weather));
    expect(fk.bodies[0].get("background.seed")).toBe("28120601");
    expect((await auth()).used).toBe(2);
    expect(await productionCallsThisMonth(db)).toBe(2);
    const v = (await db.query<{ sandbox: boolean; params: { billing: string; credits: number }; checks: { flags: { code: string }[] } }>("SELECT sandbox, params, checks FROM photo_versions"))[0];
    expect(v).toMatchObject({ sandbox: true, params: { billing: "paid", credits: 1 } });   // test-only, never deliverable
    expect(v.checks.flags.map((f) => f.code)).toContain("paid_test");
    // never again: a repeated request queues nothing for a rendered test, and a stray job makes no call
    expect((await (await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }))).json()).alreadyRendered).toBe(2);
    await enqueue(db, "photo.collection_test_paid", { testId: t.id, photoId: t.photoId }, { key: "again", maxAttempts: 1 });
    const fk2 = fake(); await run(fk2.f); expect(fk2.edits()).toBe(0);
    expect((await (await GET(req())).json()).paid.used).toBe(2);
  });
  it("a refused call counts, is never retried; nothing is sent without the confirmation, key, or credits left", async () => {
    expect((await POST(req({ mode: "paid", stage: 1 }))).status).toBe(400);
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }));
    const fk = fake({ status: 429 }); await run(fk.f);
    expect(fk.edits()).toBe(2);
    expect((await db.query<{ status: string }>("SELECT status FROM jobs WHERE kind = 'photo.collection_test_paid' AND payload->>'testId' = $1", [t.id]))[0].status).toBe("failed");
    expect((await auth()).used).toBe(2);
    await db.query("UPDATE app_settings SET value = jsonb_set(jsonb_set(value, '{used}', '100'), '{done}', '[]') WHERE key = 'collection_paid_authorization'");
    await enqueue(db, "photo.collection_test_paid", { testId: t.id, photoId: t.photoId }, { key: "full", maxAttempts: 1 });
    const fk2 = fake(); await run(fk2.f); expect(fk2.edits()).toBe(0);
    delete process.env.PHOTOROOM_PRODUCTION_KEY;
    await db.query("UPDATE app_settings SET value = jsonb_set(value, '{used}', '0') WHERE key = 'collection_paid_authorization'");
    await enqueue(db, "photo.collection_test_paid", { testId: t.id, photoId: t.photoId }, { key: "nokey", maxAttempts: 1 });
    const fk3 = fake(); await run(fk3.f); expect(fk3.edits()).toBe(0);
  });
  it("never goes past a stage's credit ceiling", async () => {
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM, maxCredits: 1 }));
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(1);   // two tests on this photo; the second would exceed the 1-credit ceiling
    const failed = await db.query<{ last_error: string }>("SELECT last_error FROM jobs WHERE kind = 'photo.collection_test_paid' AND status = 'failed' AND last_error LIKE '%allowance for Stage 1%'");
    expect(failed.length).toBe(1);
  });
});
