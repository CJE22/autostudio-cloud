// Credit protection for paid test renders, tested without any real call (Photoroom is a local fake):
// ceilings stored and enforced across a restart, jobs running at the same time, failed requests, retries,
// interruptions and duplicates; every paid call is recorded.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-credit-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { enqueue, recoverStale } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { TEST_PLAN } from "@/lib/photo/collections";
import { POST } from "@/app/api/collections/test/route";
import { ensureRules, setRuleStatus } from "@/lib/photo/qc";

const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 300, confirmed_at: "", attestation: "" };
const CONFIRM = "paid-test-credits-authorized-2026-12-28";
const t = TEST_PLAN[0];   // City (1): two Stage 1 tests use this photo (wordings A and B)
let db: Db;
const reopen = async () => { const g = globalThis as unknown as { __asDb?: Promise<Db> }; if (db) await db.close(); g.__asDb = undefined; db = await getDb(); return db; };
type Mode = { status?: number; hang?: boolean; throwNet?: boolean };
function fake(mode: Mode = {}) {
  let available = 969.2, edits = 0;
  const f = (async (url: string) => {
    if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: "plus", images: { available, subscription: 1000 } }), { status: 200 });
    edits++;
    if (mode.throwNet) throw new TypeError("fetch failed");
    if (mode.status) return new Response("server said no", { status: mode.status });
    await new Promise((r) => setTimeout(r, 30));
    available = +(available - 1).toFixed(2);
    const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } }).png().toBuffer();
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, edits: () => edits };
}
const req = (body: unknown) => new Request("http://127.0.0.1:3000/api/collections/test", { method: "POST", body: JSON.stringify(body) });
const kinds = ["photo.collection_test_paid"];
const run = async (f: typeof fetch) => { for (let i = 0; i < 20; i++) if (!(await runOnce(db, "t", f, kinds))) break; };
const auth = async () => (await db.query<{ value: { used: number; max: number; done: string[]; caps?: Record<string, number>; stageUsed?: Record<string, number> } }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value;
const paidRecords = async () => db.query<{ ok: boolean; units: number; state: string | null; operation: string }>("SELECT ok, units, state, operation FROM usage_events WHERE operation IN ('production.collection_test', 'reserved') AND sandbox = false");

afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  await reopen();
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  await ensureRules(db); await setRuleStatus(db, "qc.suitability_gate", "disabled", "test", "models not available in tests");
  for (const x of ["jobs", "usage_events", "photo_versions", "photos"]) await db.query(`DELETE FROM ${x}`);
  await db.query("DELETE FROM app_settings WHERE key IN ('photoroom_production', 'collection_paid_authorization', 'photoroom_throttle')");
  await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1)", [JSON.stringify(PLAN)]);
  const { setMonthlyLimit } = await import("@/lib/spend"); await setMonthlyLimit(db, "photoroom", 50);
  const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 120, g: 80, b: 90 } } }).jpeg().toBuffer();
  const id = (await addPhoto(db, { buf: jpg, name: "city.jpg", basis: "own_photos", shotType: "exterior" })).id;
  await db.query("UPDATE photos SET id = $2 WHERE id = $1", [id, t.photoId]);
});

describe("credit protection (no real calls)", () => {
  it("the stage ceiling is stored, survives a restart and is still enforced", async () => {
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM, maxCredits: 1 }));
    expect((await auth()).caps).toEqual({ "1": 1 });
    await reopen();                                     // application restart
    expect((await auth()).caps).toEqual({ "1": 1 });
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(1);
    expect((await auth()).stageUsed).toEqual({ "1": 1 });
    await reopen();
    await db.query("UPDATE jobs SET status = 'queued', attempts = 0, run_after = now() - interval '1 second' WHERE status = 'failed'");   // even if a stopped job is put back by hand
    const fk2 = fake(); await run(fk2.f);
    expect(fk2.edits()).toBe(0);
  });
  it("two jobs running at the same time cannot both pass a one-credit ceiling", async () => {
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM, maxCredits: 1 }));
    const fk = fake();
    await Promise.all([runOnce(db, "w1", fk.f, kinds), runOnce(db, "w2", fk.f, kinds), runOnce(db, "w3", fk.f, kinds)]);
    await run(fk.f);
    expect(fk.edits()).toBe(1);
    expect((await auth()).used).toBe(1);
  });
  it("failed requests are recorded, counted and never retried", async () => {
    for (const mode of [{ status: 500 }, { status: 429 }, { throwNet: true }] as Mode[]) {
      await db.query("DELETE FROM jobs"); await db.query("DELETE FROM app_settings WHERE key = 'collection_paid_authorization'"); await db.query("DELETE FROM usage_events");
      await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }));
      const fk = fake(mode); await run(fk.f); await run(fk.f);
      expect(fk.edits()).toBe(2);                       // the two tests on this photo, each sent exactly once
      const jobs = await db.query<{ status: string }>("SELECT status FROM jobs WHERE kind = 'photo.collection_test_paid' AND payload->>'photoId' = $1", [t.photoId]);
      expect(jobs.every((j) => j.status === "failed")).toBe(true);
      expect((await auth()).used).toBe(2);              // a call that was sent stays counted
      const rec = await paidRecords();
      expect(rec.filter((r) => r.operation === "production.collection_test").length).toBe(2);
      expect(rec.filter((r) => r.state === "in_flight").length).toBe(0);   // every reservation settled
    }
  });
  it("an interruption during a call never leads to a second call", async () => {
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }));
    // a job claimed its credit and the application stopped before an answer (job left 'running')
    await db.query("UPDATE app_settings SET value = jsonb_set(jsonb_set(value, '{used}', '1'), '{done}', $1) WHERE key = 'collection_paid_authorization'", [JSON.stringify([TEST_PLAN[0].id])]);
    await db.query("UPDATE jobs SET status = 'running', attempts = 1, locked_at = now() - interval '1 hour' WHERE payload->>'testId' = $1", [TEST_PLAN[0].id]);
    await reopen();
    await recoverStale(db, 10);
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(1);                         // only the OTHER test on this photo; the interrupted one is not resent
    const j = (await db.query<{ status: string; last_error: string }>("SELECT status, last_error FROM jobs WHERE payload->>'testId' = $1", [TEST_PLAN[0].id]))[0];
    expect(j.status).toBe("failed"); expect(j.last_error).toMatch(/never sent twice/);
  });
  it("duplicate requests: queuing twice or a stray second job sends nothing more; every call has one record", async () => {
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }));
    expect((await (await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }))).json()).queued).toBe(0);
    const fk = fake(); await run(fk.f);
    await enqueue(db, "photo.collection_test_paid", { testId: t.id, photoId: t.photoId }, { key: "stray", maxAttempts: 1 });
    await run(fk.f);
    expect(fk.edits()).toBe(2);
    const rec = (await paidRecords()).filter((r) => r.operation === "production.collection_test" && r.ok);
    expect(rec.length).toBe(fk.edits());
    expect(rec.reduce((s, r) => s + Number(r.units), 0)).toBe((await auth()).used);
  });
  it("the free sandbox's waiting time does not block or count against paid calls, and the monthly limit is enforced", async () => {
    await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_throttle', $1)", [JSON.stringify({ until: new Date(Date.now() + 3600e3).toISOString() })]);
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }));
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(2);
    const { setMonthlyLimit } = await import("@/lib/spend");
    await setMonthlyLimit(db, "photoroom", 0.15);       // spent so far: 2 x $0.10
    await db.query("DELETE FROM jobs"); await db.query("UPDATE app_settings SET value = jsonb_set(value, '{done}', '[]') WHERE key = 'collection_paid_authorization'");
    await db.query("DELETE FROM photo_versions");
    await POST(req({ mode: "paid", stage: 1, confirm: CONFIRM }));
    const fk2 = fake(); await run(fk2.f);
    expect(fk2.edits()).toBe(0);
    expect((await auth()).used).toBe(2);               // refused before sending: nothing counted
  });
});
