// Paid production safeguards (network fully mocked: no request leaves the machine).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-prod-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { enqueue } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { arm } from "@/lib/photo/live-trial";
import { evaluateProduction } from "@/lib/photo/production";

let db: Db;
const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 1000, confirmed_at: "", attestation: "" };
function fake(o: { plan?: string; subscription?: number; available?: number; decrement?: number } = {}) {
  let available = o.available ?? 1000; let edits = 0;
  const f = (async (url: string) => {
    if (String(url).endsWith("/v1/segment")) { edits++; available = Math.round((available - (o.decrement ?? 0.2)) * 10) / 10; // Plus plan: Remove Background = 0.2 image
      const png = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer(); return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png", "x-uncertainty-score": "0.05" } }); }
    if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: o.plan ?? "plus", images: { available, subscription: o.subscription ?? 1000 } }), { status: 200 });
    edits++; available -= o.decrement ?? 1;
    const png = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, edits: () => edits };
}
async function photo(name: string, shotType = "exterior") {
  const jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: (name.charCodeAt(0) * 37) % 255, g: (name.charCodeAt(0) * 91) % 255, b: 90 } } }).jpeg().toBuffer();
  return (await addPhoto(db, { buf: jpg, name, basis: "own_photos", shotType })).id;
}
async function batch(ids: string[], planned?: number, o: { interior?: string[]; correction?: string } = {}) {
  const steps = Object.fromEntries(ids.map((x) => [x, o.interior?.includes(x) ? ["interior_segment", "interior_outline"] : ["hd_shadow_padded"]]));
  const n = planned ?? Object.values(steps).flat().length;
  const r = await db.query<{ id: string }>(`INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox, mode, status, account_check, steps, correction_reason)
    VALUES ('photoroom', $1, $2, $3, false, 'production', 'approved', $4, $5, $6) RETURNING id`, [ids, ["hd_shadow_padded", "native:light_gray"], n, JSON.stringify({ plan: "plus", subscription: 1000 }), JSON.stringify(steps), o.correction ?? null]);
  await arm(db, r[0].id);
  await enqueue(db, "photo.production", { batchId: r[0].id }, { key: `production:${r[0].id}`, maxAttempts: 1 });
  return r[0].id;
}
const run = async (f: typeof fetch) => { for (let i = 0; i < 5; i++) if (!(await runOnce(db, "t", f, ["photo.production"]))) break; };
const state = async (id: string) => (await db.query<{ status: string; calls_used: number; calls_done: number; stop_reason: string | null }>("SELECT status, calls_used, calls_done, stop_reason FROM photo_batches WHERE id = $1", [id]))[0];
const confirm = (p = PLAN) => db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [JSON.stringify(p)]);

beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  await db.query("UPDATE live_trial_state SET armed_batch_id = NULL WHERE id");
  for (const t of ["jobs", "usage_events", "production_calls", "photo_versions", "photo_batches", "photos"]) await db.query(`DELETE FROM ${t}`);
  await db.query("DELETE FROM app_settings WHERE key = 'photoroom_production'");
});

describe("paid production rules", () => {
  it("refuses without a confirmed plan, on a plan change, an upgrade, too few images or the monthly maximum", () => {
    const a = { plan: "plus", available: 500, subscription: 1000, raw: { plan: "plus", images: {} } };
    expect(evaluateProduction(a, null, 1, 0)).not.toHaveLength(0);
    expect(evaluateProduction(a, PLAN, 1, 0)).toHaveLength(0);
    expect(evaluateProduction({ ...a, subscription: 5000 }, PLAN, 1, 0).join(" ")).toMatch(/upgrade/);
    expect(evaluateProduction({ ...a, plan: "enterprise" }, PLAN, 1, 0)).not.toHaveLength(0);
    expect(evaluateProduction({ ...a, available: 3 }, PLAN, 4, 0)).not.toHaveLength(0);
    expect(evaluateProduction(a, { ...PLAN, monthly_max_calls: 10 }, 2, 9)).not.toHaveLength(0);
    expect(evaluateProduction({ ...a, raw: { ...a.raw, balance: 1 } }, PLAN, 1, 0)).not.toHaveLength(0);
  });
});

describe("paid production batch", () => {
  it("sends nothing until the subscription is confirmed", async () => {
    const fk = fake(); const id = await batch([await photo("a.jpg")]);
    await run(fk.f);
    expect(fk.edits()).toBe(0); expect((await state(id)).status).toBe("stopped");
  });
  it("makes one paid call per exterior, never more than approved, and switches itself off", async () => {
    await confirm();
    const fk = fake(); const a = await photo("a.jpg"), b = await photo("b.jpg"), c = await photo("c.jpg");
    const id = await batch([a, b, c], 2);
    await run(fk.f);
    expect(fk.edits()).toBe(2);
    const s = await state(id); expect(s.calls_used).toBe(2); expect(s.status).toBe("stopped"); expect(s.stop_reason).toMatch(/maximum/);
    const v = await db.query<{ sandbox: boolean }>("SELECT sandbox FROM photo_versions WHERE provider = 'photoroom-live-hd-shadow-padded'");
    expect(v).toHaveLength(2); expect(v.every((x) => !x.sandbox)).toBe(true);
    expect((await db.query<{ armed_batch_id: string | null }>("SELECT armed_batch_id FROM live_trial_state"))[0].armed_batch_id).toBeNull();
  });
  it("never pays twice by accident, but an explicitly approved correction reprocesses", async () => {
    await confirm();
    const fk = fake(); const a = await photo("a.jpg");
    await batch([a]); await run(fk.f);
    const id2 = await batch([a]); await run(fk.f);
    expect(fk.edits()).toBe(1); expect((await state(id2)).status).toBe("done");
    const id3 = await batch([a], 1, { correction: "shadow too dark" }); await run(fk.f);
    expect(fk.edits()).toBe(2); expect((await state(id3)).calls_done).toBe(1);
    const attempts = await db.query<{ attempt: number }>("SELECT attempt FROM production_calls WHERE photo_id = $1 ORDER BY attempt", [a]);
    expect(attempts.map((x) => x.attempt)).toEqual([1, 2]);
  });
  it("interiors get two paid outlines (stored unwatermarked) and then the safe interior process", async () => {
    await confirm();
    const fk = fake(); const i = await photo("i.jpg", "dashboard");
    const id = await batch([i], undefined, { interior: [i] }); await run(fk.f);
    expect(fk.edits()).toBe(2); expect((await state(id)).status).toBe("done");
    const m = await db.query<{ provider: string; sandbox: boolean }>("SELECT provider, sandbox FROM masks WHERE photo_id = $1 ORDER BY provider", [i]);
    expect(m.map((x) => x.provider)).toEqual(["photoroom-interior-live", "photoroom-live"]); expect(m.every((x) => !x.sandbox)).toBe(true);
    expect((await db.query("SELECT 1 FROM jobs WHERE kind = 'photo.interior_render' AND payload->>'production' = 'true'")).length).toBeGreaterThan(0);
  });
  it("stops if a photo's type changed since approval", async () => {
    await confirm();
    const fk = fake(); const a = await photo("t.jpg");
    const id = await batch([a]);
    await db.query("UPDATE photos SET shot_type = 'dashboard' WHERE id = $1", [a]);
    await run(fk.f);
    expect(fk.edits()).toBe(0); expect((await state(id)).status).toBe("stopped");
  });
  it("stops before any call when Photoroom reports a larger allocation (an upgrade)", async () => {
    await confirm();
    const fk = fake({ subscription: 5000 }); const id = await batch([await photo("a.jpg")]);
    await run(fk.f);
    expect(fk.edits()).toBe(0); expect((await state(id)).stop_reason).toMatch(/upgrade/);
  });
  it("stops when a call uses more than one image", async () => {
    await confirm();
    const fk = fake({ decrement: 3 }); const id = await batch([await photo("a.jpg"), await photo("b.jpg")]);
    await run(fk.f);
    expect(fk.edits()).toBe(1); expect((await state(id)).stop_reason).toMatch(/exactly 1/);
  });
});
