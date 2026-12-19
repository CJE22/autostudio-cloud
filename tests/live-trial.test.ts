// Live free-trial safeguards (network fully mocked: no request leaves the machine).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-live-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { enqueue } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { arm, liveState } from "@/lib/photo/live-trial";
import { assertAllowedRequest, evaluateTrial } from "@/lib/providers/photoroom-live";
import { checkLiveTrialKey } from "@/lib/secrets-store";

const W = 1200, H = 800;
async function makeCar() {
  const rgb = Buffer.alloc(W * H * 3), mask = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    let r = 70 + ((x * 7 + y * 13) % 80), g = 110 + ((x * 3) % 60), b = 80 + ((y * 5) % 50), m = 0;
    if (x >= 250 && x <= 950 && y >= 300 && y <= 540) { r = 20; g = 22; b = 26; m = 255; } // a BLACK car body
    for (const cx of [400, 820]) if ((x - cx) ** 2 + (y - 590) ** 2 < 70 ** 2) { r = 18; g = 18; b = 20; m = 255; }
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b; mask[i] = m;
  }
  const jpg = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const dec = await sharp(jpg).raw().toBuffer();
  return { jpg, dec, mask };
}

/** Stand-in Photoroom: account + edit, recording every request. */
function fakePhotoroom(car: { dec: Buffer; mask: Buffer }, o: { plan?: string; subscription?: number; available?: number; decrement?: number; editStatus?: number; balance?: boolean; extraField?: boolean; billingAfter?: number; notPng?: boolean } = {}) {
  let available = o.available ?? 10;
  const calls: { url: string; fields: string[] }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/v2/account")) {
      calls.push({ url: u, fields: [] });
      const body: Record<string, unknown> = { plan: o.plan ?? "free_trial", images: { available, subscription: o.subscription ?? 10 } };
      if (o.balance) body.balance = { amount: "0.00" };
      if (o.extraField || (o.billingAfter !== undefined && available <= o.billingAfter)) body.paymentMethod = "card";
      return new Response(JSON.stringify(body), { status: 200 });
    }
    const form = init?.body as FormData;
    calls.push({ url: u, fields: [...form.keys()] });
    if (o.editStatus) return new Response("nope", { status: o.editStatus });
    if (o.notPng) { available -= 1; return new Response("<html>oops</html>", { status: 200, headers: { "content-type": "text/html" } }); }
    available -= o.decrement ?? 1;
    const native = form.has("background.color");
    const out = Buffer.alloc(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      const y = Math.floor(i / W), x = i % W;
      const inShadow = !car.mask[i] && y > 540 && y < 680 && x > 200 && x < 1000; // floor shadow around the tyres
      const underCar = !car.mask[i] && y > 540 && y < 575 && x > 470 && x < 750;  // solid dark ground right under the body
      if (car.mask[i]) { out[i * 4] = car.dec[i * 3]; out[i * 4 + 1] = car.dec[i * 3 + 1]; out[i * 4 + 2] = car.dec[i * 3 + 2]; out[i * 4 + 3] = 255; }
      else if (underCar) { out[i * 4] = 28; out[i * 4 + 1] = 28; out[i * 4 + 2] = 30; out[i * 4 + 3] = 255; }
      else if (inShadow) { out[i * 4 + 3] = 110; }
      if (native) { // flatten on #EEEEEE
        const a = out[i * 4 + 3] / 255;
        for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(out[i * 4 + c] * a + 238 * (1 - a));
        out[i * 4 + 3] = 255;
      }
    }
    let png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
    const size = String(form.get("outputSize") ?? "");
    if (/^\d+x\d+$/.test(size)) { // padded: photo at 1:1 in the middle, shadow continues below the photo's edge
      const [ow, oh] = size.split("x").map(Number), ox = Math.round((ow - W) / 2), oy = Math.round((oh - H) / 2);
      const big = Buffer.alloc(ow * oh * 4);
      for (let y = 0; y < H; y++) out.copy(big, ((y + oy) * ow + ox) * 4, y * W * 4, (y + 1) * W * 4);
      for (let y = oy + H; y < Math.min(oh, oy + H + 60); y++) for (let x = ox + 200; x < ox + 1000; x++) big[(y * ow + x) * 4 + 3] = 90;
      png = await sharp(big, { raw: { width: ow, height: oh, channels: 4 } }).png().toBuffer();
    }
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, calls, edits: () => calls.filter((c) => c.url.endsWith("/v2/edit")).length };
}

let db: Db;
beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  process.env.PHOTOROOM_LIVE_TRIAL_KEY = "LIVEKEY_0123456789abcdef";
  await db.query("UPDATE live_trial_state SET armed_batch_id = NULL, last_reason = NULL WHERE id");
  for (const t of ["jobs", "usage_events", "photo_versions", "masks", "photo_batches", "photos"]) await db.query(`DELETE FROM ${t}`);
  await db.query("UPDATE spending_limits SET monthly_limit_usd = 0 WHERE provider = 'photoroom'");
});

async function approvedBatch(photoIds: string[], o: { id?: string; plan?: string; exception?: boolean; subscription?: number } = {}) {
  const r = await db.query<{ id: string }>(
    `INSERT INTO photo_batches (id, provider, photo_ids, operations, calls_planned, sandbox, mode, status, account_check, unknown_plan_exception)
     VALUES (COALESCE($5::uuid, gen_random_uuid()), 'photoroom', $1, $2, $3, false, 'live_trial', 'approved', $4, $6) RETURNING id`,
    [photoIds, ["hd_shadow_transparent", "native_studio"], photoIds.length * 2,
      JSON.stringify({ plan: o.plan ?? "free_trial", account: { images: { subscription: o.subscription ?? 10 } } }), o.id ?? null, o.exception ?? false]);
  await arm(db, r[0].id);
  await enqueue(db, "photo.live_trial", { batchId: r[0].id }, { key: `live_trial:${r[0].id}`, maxAttempts: 1 });
  return r[0].id;
}
async function drain(f: typeof fetch) { for (let i = 0; i < 40; i++) if (!(await runOnce(db, "t", f))) break; }
const batch = async (id: string) => (await db.query<{ status: string; calls_used: number; calls_done: number; stop_reason: string | null }>(
  "SELECT status, calls_used, calls_done, stop_reason FROM photo_batches WHERE id = $1", [id]))[0];

describe("live-trial rules", () => {
  it("accepts only a free/trial plan of at most 10 images with enough left and no money balance", () => {
    const ok = { plan: "free_trial", available: 10, subscription: 10, raw: {} };
    expect(evaluateTrial(ok, 4).ok).toBe(true);
    expect(evaluateTrial({ ...ok, plan: "plus" }, 4).ok).toBe(false);
    expect(evaluateTrial({ ...ok, subscription: 1000 }, 4).ok).toBe(false);
    expect(evaluateTrial({ ...ok, available: 3 }, 4).ok).toBe(false);
    expect(evaluateTrial({ ...ok, plan: null }, 4).ok).toBe(false);
    expect(evaluateTrial({ ...ok, raw: { balance: { amount: "5.00" } } }, 4).ok).toBe(false);
  });
  it("refuses any generative or vehicle-changing request field", () => {
    const base = { removeBackground: "true" };
    for (const k of ["lighting.mode", "beautify.mode", "background.prompt", "expand.mode", "upscale.mode", "editWithAI.prompt", "textRemoval.mode", "uncrop.mode"])
      expect(() => assertAllowedRequest({ fields: { ...base, [k]: "ai.auto" }, headers: {} })).toThrow();
    expect(() => assertAllowedRequest({ fields: base, headers: { "pr-ai-background-model-version": "3" } })).toThrow();
    expect(() => assertAllowedRequest({ fields: { ...base, "shadow.mode": "ai.auto-with-overrides" }, headers: { "pr-hd-background-removal": "auto" } })).not.toThrow();
  });
  it("live key field refuses sandbox and OpenAI keys", () => {
    expect(checkLiveTrialKey("sandbox_abcdefghijklmnopqrstuvwxyz").ok).toBe(false);
    expect(checkLiveTrialKey("sk-abcdefghijklmnopqrstuvwxyz").ok).toBe(false);
    expect(checkLiveTrialKey("abcdefghijklmnopqrstuvwxyz0123").ok).toBe(true);
  });
});

describe("live-trial batch", () => {
  it("makes exactly the approved calls, splits vehicle and shadow, then switches live processing off", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "black-car.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car);
    const id = await approvedBatch([p.id]);
    await drain(fp.f);
    expect(fp.edits()).toBe(2);
    const b = await batch(id);
    expect(b.status).toBe("done");
    expect(b.calls_used).toBe(2); expect(b.calls_done).toBe(2);
    expect((await liveState(db))?.armed_batch_id).toBeNull();
    for (const c of fp.calls.filter((x) => x.url.endsWith("/v2/edit"))) {
      expect(c.fields).not.toContain("lighting.mode"); expect(c.fields).not.toContain("beautify.mode");
    }
    const vs = await db.query<{ provider: string; checks: { split?: { shadowPixels: number; opaqueShadowUnderVehicle: number }; changes?: { photoroomCutout: { modifiedPct: number; identicalPct: number }; photoroomNative: { modifiedPct: number } } } }>(
      "SELECT provider, checks FROM photo_versions WHERE photo_id = $1", [p.id]);
    const provs = vs.map((v) => v.provider);
    const errs = await db.query<{ kind: string; status: string; last_error: string | null }>("SELECT kind, status, last_error FROM jobs");
    if (!provs.includes("hybrid-photoroom-shadow")) console.log(provs, errs);
    for (const pv of ["photoroom-live-hd-shadow-transparent", "photoroom-live-native-studio",
      "photoroom-live-native-studio-4x3", "hybrid-photoroom-shadow"]) expect(provs).toContain(pv);
    const a = vs.find((v) => v.provider === "photoroom-live-hd-shadow-transparent")!.checks;
    expect(a.split!.shadowPixels).toBeGreaterThan(10000);
    expect(a.split!.opaqueShadowUnderVehicle).toBeGreaterThan(1000); // the solid strip under the car is shadow, not vehicle
    expect(a.changes!.photoroomCutout.modifiedPct).toBe(0);
    expect(a.changes!.photoroomCutout.identicalPct).toBeGreaterThan(95);
    expect(a.changes!.photoroomNative.modifiedPct).toBe(0);
    const usage = await db.query<{ cost: number; n: number }>("SELECT COALESCE(SUM(cost_usd),0)::float cost, count(*)::int n FROM usage_events WHERE operation LIKE 'live_trial.%'");
    expect(usage[0]).toEqual({ cost: 0, n: 2 });
  }, 60_000);

  it("refuses before any photo is sent when the plan is not a free trial", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "c.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car, { plan: "plus", subscription: 1000, available: 1000 });
    const id = await approvedBatch([p.id]);
    await drain(fp.f);
    expect(fp.edits()).toBe(0);
    expect((await batch(id)).status).toBe("stopped");
    expect((await liveState(db))?.armed_batch_id).toBeNull();
  }, 30_000);

  it("stops when the spending limit is not $0", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "c.jpg", basis: "own_photos", shotType: "exterior" });
    await db.query("UPDATE spending_limits SET monthly_limit_usd = 5 WHERE provider = 'photoroom'");
    const fp = fakePhotoroom(car);
    const id = await approvedBatch([p.id]);
    await drain(fp.f);
    expect(fp.edits()).toBe(0);
    expect((await batch(id)).stop_reason).toMatch(/\$0/);
  }, 30_000);

  it("does not retry a failed call and switches off", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "c.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car, { editStatus: 500 });
    const id = await approvedBatch([p.id]);
    await drain(fp.f);
    expect(fp.edits()).toBe(1);
    const b = await batch(id);
    expect(b.status).toBe("stopped"); expect(b.calls_used).toBe(1); expect(b.calls_done).toBe(0);
    expect((await liveState(db))?.armed_batch_id).toBeNull();
    await enqueue(db, "photo.live_trial", { batchId: id }, { key: `again:${id}`, maxAttempts: 1 });
    await drain(fp.f);
    expect(fp.edits()).toBe(1); // a stopped batch never sends again
  }, 30_000);

  it("stops if the free balance does not drop by exactly one", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "c.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car, { decrement: 0 });
    const id = await approvedBatch([p.id]);
    await drain(fp.f);
    expect(fp.edits()).toBe(1);
    expect((await batch(id)).status).toBe("stopped");
  }, 30_000);

  it("never repeats an interrupted call", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "c.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car);
    const id = await approvedBatch([p.id]);
    await db.query("UPDATE photo_batches SET calls_used = 1 WHERE id = $1", [id]); // reserved, result never saved
    await drain(fp.f);
    expect(fp.edits()).toBe(0);
    expect((await batch(id)).stop_reason).toMatch(/interrupted/);
  }, 30_000);

  it("does nothing when live processing is not armed for the batch", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "c.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car);
    const id = await approvedBatch([p.id]);
    await db.query("UPDATE live_trial_state SET armed_batch_id = NULL WHERE id");
    await drain(fp.f);
    expect(fp.edits()).toBe(0);
    expect((await batch(id)).status).toBe("stopped");
  }, 30_000);
});

describe("one-off unknown-plan exception", () => {
  const EXC = "41b1bcb8-3461-482a-9d4b-bd1c4ad47379";
  it("rules: unknown plan passes only with the exception and exactly 10 images", () => {
    const a = { plan: "unknown", available: 10, subscription: 10, raw: {}, unexpected: [] };
    expect(evaluateTrial(a, 4).ok).toBe(false);
    expect(evaluateTrial(a, 4, { allowUnknownPlan: true }).ok).toBe(true);
    expect(evaluateTrial({ ...a, subscription: 9 }, 4, { allowUnknownPlan: true }).ok).toBe(false);
    expect(evaluateTrial({ ...a, unexpected: ["paymentMethod"] }, 4, { allowUnknownPlan: true }).ok).toBe(false);
  });
  it("runs the authorized batch and clears the exception when it ends", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "u.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car, { plan: "unknown" });
    await approvedBatch([p.id], { id: EXC, plan: "unknown", exception: true });
    await drain(fp.f);
    expect(fp.edits()).toBe(2);
    const b = (await db.query<{ status: string; unknown_plan_exception: boolean }>("SELECT status, unknown_plan_exception FROM photo_batches WHERE id = $1", [EXC]))[0];
    expect(b).toEqual({ status: "done", unknown_plan_exception: false });
    await db.query("DELETE FROM photo_batches WHERE id = $1", [EXC]).catch(() => undefined);
  }, 60_000);
  it("any other batch with the exception flag is still refused", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "u2.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car, { plan: "unknown" });
    const id = await approvedBatch([p.id], { plan: "unknown", exception: true });
    await drain(fp.f);
    expect(fp.edits()).toBe(0);
    expect((await batch(id)).status).toBe("stopped");
  }, 30_000);
  it("billing information appearing after a call stops at once", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "u3.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car, { billingAfter: 9 });
    const id = await approvedBatch([p.id]);
    await drain(fp.f);
    expect(fp.edits()).toBe(1);
    expect((await batch(id)).status).toBe("stopped");
  }, 30_000);
  it("an answer that is not a PNG stops without retry", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "u4.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car, { notPng: true });
    const id = await approvedBatch([p.id]);
    await drain(fp.f);
    expect(fp.edits()).toBe(1);
    expect((await batch(id)).status).toBe("stopped");
  }, 30_000);
});

describe("padded shadow test", () => {
  it("sends one padded call per photo and uses it for an unclipped shadow", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "pad.jpg", basis: "own_photos", shotType: "exterior" });
    // first an ordinary comparison batch (gives the same-size cutout), then the padded batch
    const fp = fakePhotoroom(car);
    await approvedBatch([p.id]); await drain(fp.f);
    const r = await db.query<{ id: string }>(
      `INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox, mode, status, account_check)
       VALUES ('photoroom', $1, $2, 1, false, 'live_trial', 'approved', $3) RETURNING id`,
      [[p.id], ["hd_shadow_padded"], JSON.stringify({ plan: "free_trial", account: { images: { subscription: 10 } } })]);
    await arm(db, r[0].id);
    await enqueue(db, "photo.live_trial", { batchId: r[0].id }, { key: `live_trial:${r[0].id}`, maxAttempts: 1 });
    const before = fp.edits();
    await drain(fp.f);
    expect(fp.edits() - before).toBe(1);
    const edit = fp.calls.filter((c) => c.url.endsWith("/v2/edit")).at(-1)!;
    expect(edit.fields).toContain("outputSize");
    const v = await db.query<{ checks: { padded?: { registration: number; scale: number }; fadedShadowSides?: string[] } }>(
      "SELECT checks FROM photo_versions WHERE photo_id = $1 AND provider = 'photoroom-live-hd-shadow-padded'", [p.id]);
    expect(v[0].checks.padded!.registration).toBeGreaterThan(0.99);
    expect(Math.abs(v[0].checks.padded!.scale - 1)).toBeLessThan(0.002);
    expect(v[0].checks.fadedShadowSides).toEqual([]); // nothing clipped: the shadow continued into the padding
    const hy = await db.query<{ params: { shadow: string } }>("SELECT params FROM photo_versions WHERE photo_id = $1 AND provider = 'hybrid-photoroom-shadow' AND params->>'batchId' = $2", [p.id, r[0].id]);
    expect(hy.length).toBeGreaterThan(0);
    expect(hy[0].params.shadow).toBe("photoroom-isolated-padded");
  }, 90_000);
});

describe("padded-only photos", () => {
  it("analyses a photo that only has a padded result (no glass second pass)", async () => {
    const car = await makeCar();
    const p = await addPhoto(db, { buf: car.jpg, name: "only-padded.jpg", basis: "own_photos", shotType: "exterior" });
    const fp = fakePhotoroom(car);
    const r = await db.query<{ id: string }>(
      `INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox, mode, status, account_check)
       VALUES ('photoroom', $1, $2, 1, false, 'live_trial', 'approved', $3) RETURNING id`,
      [[p.id], ["hd_shadow_padded"], JSON.stringify({ plan: "free_trial", account: { images: { subscription: 10 } } })]);
    await arm(db, r[0].id);
    await enqueue(db, "photo.live_trial", { batchId: r[0].id }, { key: `live_trial:${r[0].id}`, maxAttempts: 1 });
    await drain(fp.f);
    const failed = await db.query<{ last_error: string }>("SELECT last_error FROM jobs WHERE status = 'failed'");
    expect(failed).toEqual([]);
    const provs = (await db.query<{ provider: string }>("SELECT provider FROM photo_versions WHERE photo_id = $1", [p.id])).map((x) => x.provider);
    expect(provs).toContain("hybrid-photoroom-shadow");
    expect(provs).toContain("photoroom-live-direct-on-gray");
    const a = await db.query<{ checks: { glass?: { secondPass: boolean; applied: boolean } } }>("SELECT checks FROM photo_versions WHERE photo_id = $1 AND provider = 'photoroom-live-hd-shadow-padded'", [p.id]);
    expect(a[0].checks.glass!.secondPass).toBe(false);
    expect(a[0].checks.glass!.applied).toBe(false);
  }, 60_000);
});

describe("Photoroom shadow styles (documented settings only)", () => {
  it("adds only validated shadow overrides and keeps the request whitelist strict", async () => {
    const { stepRequest, assertAllowedRequest } = await import("@/lib/providers/photoroom-live");
    const { shadowFields } = await import("@/lib/providers/photoroom");
    const r = stepRequest("hd_shadow_padded", { width: 1920, height: 1280 }, "soft_studio");
    expect(r.fields["shadow.mode"]).toBe("ai.auto-with-overrides");
    expect(r.fields["shadow.softnessOverride"]).toBe("0.85");
    expect(() => assertAllowedRequest(r)).not.toThrow();
    expect(() => assertAllowedRequest({ ...r, fields: { ...r.fields, "shadow.intensityOverride": "7" } })).toThrow();
    expect(() => assertAllowedRequest({ ...r, fields: { ...r.fields, "lighting.mode": "ai.auto" } })).toThrow();
    expect(() => shadowFields("nope")).toThrow();
    expect(stepRequest("hd_shadow_padded", { width: 1920, height: 1280 }).fields["shadow.softnessOverride"]).toBeUndefined();
  });
});

describe("photography versions (AutoLearn)", () => {
  it("refuses to activate a draft before validation on new photos, and allows going back", async () => {
    const { activate, activeProfile, validationProblems } = await import("@/lib/photo/profiles");
    expect((await activeProfile(db)).version).toBe(4);
    await expect(activate(db, 5)).rejects.toThrow(/at least 8 approved validation photos/);
    const ok = { photoIds: ["a", "b", "c", "d", "e", "f", "g", "h", "i"], approved: 9, rejected: 0, regressionChecked: 0, regressionFailed: 0, by: "x", at: "",
      types: ["sedan", "suv", "pickup"], completeSets: ["gallery:x"], holdoutApproved: 3 };
    expect(validationProblems({ design_photo_ids: ["a"] } as never, ok)).toEqual([]);
    // four (or eight) good photos are not enough without vehicle-type coverage and one complete set
    expect(validationProblems({ design_photo_ids: ["a"] } as never, { ...ok, types: ["sedan"], completeSets: [] }).join(" ")).toMatch(/sedan, SUV and pickup.*complete vehicle set/);
    expect(validationProblems({ design_photo_ids: ["a", "b"] } as never, { ...ok, photoIds: ["a", "b", "c", "d"] })[0]).toMatch(/at least 8/);
    expect(validationProblems({ design_photo_ids: [] } as never, { ...ok, regressionChecked: 1, regressionFailed: 1 })[0]).toMatch(/came back/);
  });
});

import { paddedGeometry } from "@/lib/providers/photoroom";
describe("padded canvas stays within Photoroom's 5000 px limit", () => {
  it("keeps 12% padding and scales large photos down inside the canvas only", () => {
    for (const [w, h] of [[1920, 1280], [4000, 3000], [6000, 4000], [5184, 3456]]) {
      const g = paddedGeometry(w, h);
      expect(g.padding).toBe(0.12);
      expect(Math.max(g.outW, g.outH)).toBeLessThan(5000);
      expect(g.outW / g.outH).toBeCloseTo(w / h, 2);
    }
    expect(paddedGeometry(1920, 1280).scale).toBe(1);
  });
});
