// Photo pipeline tests: deterministic compositor + approval/permission/budget gates around Photoroom (network mocked).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-photo-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { enqueue, stats } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { recordUsage } from "@/lib/spend";
// @ts-expect-error plain JS module
import * as engine from "../src/photo-engine/engine.mjs";

const W = 1600, H = 1000;
/** Synthetic "car": light body with two dark tyres, on a busy background. Returns image + exact mask. */
async function makeCar(opts: { touchLeft?: boolean; extraBlob?: boolean } = {}) {
  const rgb = Buffer.alloc(W * H * 3), mask = Buffer.alloc(W * H);
  const x0 = opts.touchLeft ? 0 : 300, x1 = 1300, top = 380, sill = 700;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    let r = 60 + ((x * 7 + y * 13) % 90), g = 90 + ((x * 3) % 70), b = 70 + ((y * 5) % 60); // busy background
    let m = 0;
    if (x >= x0 && x <= x1 && y >= top && y <= sill) { r = 225; g = 226; b = 230; m = 255; }
    for (const cx of [500, 1100]) if ((x - cx) ** 2 + (y - 760) ** 2 < 95 ** 2) { r = 25; g = 25; b = 28; m = 255; }
    if (opts.extraBlob && (x - 1480) ** 2 + (y - 300) ** 2 < 60 ** 2) { r = 200; g = 40; b = 40; m = 255; }
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b; mask[i] = m;
  }
  const jpg = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const png = await sharp(mask, { raw: { width: W, height: H, channels: 1 } }).png().toBuffer();
  return { jpg, png };
}

let db: Db;
beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  process.env.PHOTOROOM_API_KEY = "sandbox_TESTKEY1234567890";
  for (const t of ["jobs", "usage_events", "photo_versions", "masks", "photo_batches", "photos"]) await db.query(`DELETE FROM ${t}`);
});

describe("deterministic studio compositor", () => {
  it("keeps every vehicle pixel identical, finds both tyres, writes result + crops + report", async () => {
    const { jpg, png } = await makeCar();
    const dir = path.join(TMP, "c1"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "o.jpg"), jpg); fs.writeFileSync(path.join(dir, "m.png"), png);
    const params = { wall: [206, 208, 210], wallTop: [224, 225, 227], floorNear: [164, 166, 169], floorFar: [198, 199, 201], cove: 0.035, gloss: 0.1, shadow: 0.8 };
    const r = await engine.runComposite({ originalPath: path.join(dir, "o.jpg"), maskPath: path.join(dir, "m.png"), params, outDir: path.join(dir, "out") });
    expect(r.preservation.changed).toBe(0);
    expect(r.preservation.preserved).toBe(r.preservation.inFrame);
    expect(r.preservation.inFrame).toBeGreaterThan(300000);
    expect(r.feet).toHaveLength(2);
    expect(r.feet.every((f: { tyreLike: boolean }) => f.tyreLike)).toBe(true);
    expect(r.flags.find((f: { code: string }) => f.code === "vehicle_cut_off")).toBeUndefined();
    expect(fs.existsSync(path.join(dir, "out", "result.jpg"))).toBe(true);
    expect(r.crops.length).toBeGreaterThanOrEqual(3);
    // independent re-check from the lossless output file
    const out = await sharp(path.join(dir, "out", "result.png")).raw().toBuffer();
    const orig = await sharp(jpg).raw().toBuffer();
    const { ox, oy, W: OW } = r.frame;
    let diff = 0;
    for (let y = 380; y <= 700; y += 7) for (let x = 300; x <= 1300; x += 7) {
      const o = ((y - oy) * OW + (x - ox)) * 3, s = (y * W + x) * 3;
      if (out[o] !== orig[s] || out[o + 1] !== orig[s + 1] || out[o + 2] !== orig[s + 2]) diff++;
    }
    expect(diff).toBe(0);
  });

  it("flags a vehicle cut off by the photo and never extends it", async () => {
    const { jpg, png } = await makeCar({ touchLeft: true });
    const dir = path.join(TMP, "c2"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "o.jpg"), jpg); fs.writeFileSync(path.join(dir, "m.png"), png);
    const r = await engine.runComposite({ originalPath: path.join(dir, "o.jpg"), maskPath: path.join(dir, "m.png"),
      params: { wall: [230, 230, 230], floorNear: [200, 200, 200], floorFar: [220, 220, 220] }, outDir: path.join(dir, "out") });
    expect(r.flags.some((f: { code: string; severity: string }) => f.code === "vehicle_cut_off" && f.severity === "critical")).toBe(true);
    expect(r.frame.ox).toBe(0); // flush with the cut edge
  });

  it("flags extra objects kept in the mask", async () => {
    const { jpg, png } = await makeCar({ extraBlob: true });
    const dir = path.join(TMP, "c3"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "o.jpg"), jpg); fs.writeFileSync(path.join(dir, "m.png"), png);
    const r = await engine.runComposite({ originalPath: path.join(dir, "o.jpg"), maskPath: path.join(dir, "m.png"),
      params: { wall: [230, 230, 230], floorNear: [200, 200, 200], floorFar: [220, 220, 220] }, outDir: path.join(dir, "out") });
    expect(r.flags.some((f: { code: string }) => f.code === "extra_objects" || f.code === "second_vehicle")).toBe(true);
  });
});

describe("Photoroom gates and pipeline (network mocked)", () => {
  async function setup(basis: "test_image" | "dealer_written_permission" = "test_image") {
    const { jpg, png } = await makeCar();
    const p = await addPhoto(db, { buf: jpg, name: "car.jpg", basis, tags: ["test"], shotType: "exterior" });
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(String(url));
      return new Response(new Uint8Array(png), { status: 200, headers: { "x-uncertainty-score": "0.12", "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    return { photoId: p.id, calls, fake };
  }
  async function batch(photoId: string, status = "approved") {
    const r = await db.query<{ id: string }>(`INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox, status, approved_at)
      VALUES ('photoroom', $1, '{segment}', 1, true, $2, now()) RETURNING id`, [[photoId], status]);
    return r[0].id;
  }
  async function drain(f: typeof fetch) { for (let i = 0; i < 20; i++) if (!(await runOnce(db, "t", f))) break; }

  it("sends nothing without an approved batch", async () => {
    const { photoId, calls, fake } = await setup();
    const b = await batch(photoId, "awaiting_approval");
    await enqueue(db, "photo.segment", { batchId: b, photoId });
    await drain(fake);
    expect(calls).toEqual([]);
    expect((await stats(db)).failed).toBe(1);
  });

  it("refuses a production (paid) key before any call", async () => {
    process.env.PHOTOROOM_API_KEY = "live_PAIDKEY1234567890";
    const { photoId, calls, fake } = await setup();
    await enqueue(db, "photo.segment", { batchId: await batch(photoId), photoId });
    await drain(fake);
    expect(calls).toEqual([]);
  });

  it("refuses dealership photos without recorded external-AI permission", async () => {
    const { photoId, calls, fake } = await setup("dealer_written_permission");
    await enqueue(db, "photo.segment", { batchId: await batch(photoId), photoId });
    await drain(fake);
    expect(calls).toEqual([]);
  });

  it("stops at the free daily sandbox allowance", async () => {
    const { photoId, calls, fake } = await setup();
    for (let i = 0; i < 100; i++) await recordUsage(db, { provider: "photoroom", operation: "segment", ok: true, sandbox: true });
    await enqueue(db, "photo.segment", { batchId: await batch(photoId), photoId });
    await drain(fake);
    expect(calls).toEqual([]);
  });

  it("approved batch: one mask call, three studio results, vehicle pixels identical, mask reused next time", async () => {
    const { photoId, calls, fake } = await setup();
    const b = await batch(photoId);
    await enqueue(db, "photo.segment", { batchId: b, photoId });
    await drain(fake);
    expect(calls).toEqual(["https://sdk.photoroom.com/v1/segment"]);
    const m = await db.query<{ uncertainty: string; sandbox: boolean }>("SELECT uncertainty, sandbox FROM masks WHERE photo_id = $1", [photoId]);
    expect(Number(m[0].uncertainty)).toBeCloseTo(0.12);
    expect(m[0].sandbox).toBe(true);
    const v = await db.query<{ checks: { preservation: { changed: number } }; sandbox: boolean }>("SELECT checks, sandbox FROM photo_versions WHERE photo_id = $1", [photoId]);
    expect(v).toHaveLength(3);
    expect(v.every((x) => x.checks.preservation.changed === 0 && x.sandbox)).toBe(true);
    // same photo again in a new batch: the existing mask is reused, Photoroom is not called again
    await enqueue(db, "photo.segment", { batchId: await batch(photoId), photoId });
    await drain(fake);
    expect(calls).toHaveLength(1);
    const u = await db.query<{ n: number }>("SELECT count(*)::int n FROM usage_events WHERE provider = 'photoroom' AND sandbox");
    expect(Number(u[0].n)).toBe(1);
  });

  it("stores originals read-only and recognises duplicates", async () => {
    const { jpg } = await makeCar();
    const a = await addPhoto(db, { buf: jpg, name: "a.jpg", basis: "own_photos", shotType: "exterior" });
    const b = await addPhoto(db, { buf: jpg, name: "b.jpg", basis: "own_photos", shotType: "exterior" });
    expect(b.created).toBe(false); expect(b.id).toBe(a.id);
    const p = await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [a.id]);
    const st = fs.statSync(path.join(TMP, "storage", p[0].original_path));
    expect(st.mode & 0o222).toBe(0);
  });
});

describe("framing never crops the vehicle", () => {
  const { planFrame, croppedByFrame } = engine;
  it("keeps a margin around a tall vehicle with a roof box detached from the body", () => {
    const w = 1920, h = 1280;
    const geo = { bbox: { x0: 400, y0: 380, x1: 1500, y1: 1200, bw: 1100, bh: 820 }, feet: [{ x: 600, y: 1150 }, { x: 1150, y: 1190 }],
      cutOff: [], fragments: [{ share: 0.02, box: [700, 300, 1200, 372] }] };
    const f = planFrame(geo, w, h);
    expect(f.keep.y0).toBe(300);
    expect(300 - f.oy).toBeGreaterThanOrEqual(Math.round(f.H * 0.05));
    expect(f.oy + f.H - 1200).toBeGreaterThanOrEqual(Math.round(f.H * 0.05));
    expect(400 - f.ox).toBeGreaterThanOrEqual(Math.round(f.W * 0.05));
    expect(f.ox + f.W - 1500).toBeGreaterThanOrEqual(Math.round(f.W * 0.05));
    const alpha = new Uint8Array(w * h);
    for (let y = 300; y < 1200; y++) for (let x = 400; x < 1500; x++) alpha[y * w + x] = 255;
    expect(croppedByFrame(alpha, w, h, f)).toBe(0);
  });
  it("ignores a second vehicle far away when framing", () => {
    const geo = { bbox: { x0: 400, y0: 400, x1: 1200, y1: 900, bw: 800, bh: 500 }, feet: [{ x: 500, y: 890 }, { x: 1100, y: 895 }],
      cutOff: [], fragments: [{ share: 0.6, box: [1500, 400, 1900, 800] }] };
    const f = planFrame(geo, 1920, 1280);
    expect(f.keep.x1).toBe(1200);
  });
});

describe("v4 corrections", () => {
  const { fringeCorrection, glassCorrection, maskAgreement, analyzeMask } = engine;
  const W2 = 600, H2 = 400;
  function scene() {
    const rgb = new Uint8Array(W2 * H2 * 3), v = new Uint8Array(W2 * H2), ref = new Uint8Array(W2 * H2), gs = new Uint8Array(W2 * H2);
    const put = (i: number, c: number[]) => { rgb[i * 3] = c[0]; rgb[i * 3 + 1] = c[1]; rgb[i * 3 + 2] = c[2]; };
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
      const i = y * W2 + x; put(i, [150, 148, 145]); // lit ground
      if (x >= 100 && x <= 500 && y >= 150 && y < 280) { put(i, [235, 235, 238]); v[i] = 255; ref[i] = 255; } // body
      if (x >= 200 && x <= 400 && y >= 280 && y < 300) { put(i, [62, 61, 60]); v[i] = 255; } // shaded ground kept by segmentation
      if (x >= 200 && x <= 400 && y >= 300 && y < 315) { put(i, [64, 63, 62]); gs[i] = 1; } // ground Photoroom turned to shadow
      if (x >= 230 && x <= 245 && y >= 280 && y < 300) { put(i, [22, 22, 26]); v[i] = 255; ref[i] = 255; } // mudflap: vehicle in both
      for (const cx of [160, 440]) if ((x - cx) ** 2 + (y - 300) ** 2 < 40 ** 2) { put(i, [25, 25, 28]); v[i] = 255; ref[i] = 255; }
    }
    return { rgb, v, ref, gs };
  }
  it("removes shaded ground only where an independent segmentation agrees, keeping the mudflap and tyres", () => {
    const { rgb, v, ref, gs } = scene();
    const geo = analyzeMask(v, rgb, W2, H2);
    const fr = fringeCorrection({ v, rgb, w: W2, h: H2, groundShadow: gs, feet: geo.feet, bbox: geo.bbox, ref });
    expect(fr.stats.applied).toBe(true);
    expect(fr.removed[290 * W2 + 300]).toBe(1);      // shaded ground: removed
    expect(fr.removed[290 * W2 + 237]).toBe(0);      // mudflap: kept
    expect(fr.removed[300 * W2 + 160]).toBe(0);      // tyre: kept
    expect(fr.removed[200 * W2 + 300]).toBe(0);      // body: kept
  });
  it("removes nothing without an independent segmentation", () => {
    const { rgb, v, gs } = scene();
    const geo = analyzeMask(v, rgb, W2, H2);
    const fr = fringeCorrection({ v, rgb, w: W2, h: H2, groundShadow: gs, feet: geo.feet, bbox: geo.bbox, ref: null });
    expect(fr.stats.removed).toBe(0);
  });
  it("applies the glass fix only when a second pass agrees", () => {
    const A = new Uint8Array(W2 * H2 * 4), v = new Uint8Array(W2 * H2), P = new Uint8Array(W2 * H2), Pbad = new Uint8Array(W2 * H2);
    for (let y = 150; y < 280; y++) for (let x = 100; x <= 500; x++) {
      const i = y * W2 + x, glass = y > 170 && y < 200 && x > 200 && x < 400;
      A[i * 4 + 3] = glass ? 120 : 255; v[i] = glass ? 120 : 255; P[i] = glass ? 125 : 255; Pbad[i] = 255;
    }
    expect(glassCorrection(A, P, v, W2, H2).confident).toBe(true);
    expect(glassCorrection(A, Pbad, v, W2, H2).confident).toBe(false);
    expect(glassCorrection(A, null, v, W2, H2).confident).toBe(false);
  });
  it("measures agreement with a second segmentation", () => {
    const { v, ref } = scene();
    const m = maskAgreement(v, ref, W2, H2);
    expect(m.extraInMaskPct).toBeGreaterThan(0);
    expect(m.extraInLowerHalfPct).toBe(m.extraInMaskPct);
  });
});

describe("source-photo screening (before any paid credit)", () => {
  function scene(o: { touchLeft?: boolean; second?: boolean; stand?: boolean; small?: boolean } = {}) {
    const w = o.small ? 900 : 3200, h = Math.round(w * 0.62), s = w / 2400;
    const rgb = new Uint8Array(w * h * 3).fill(150), alpha = new Uint8Array(w * h);
    const put = (x: number, y: number, c: number) => { const i = y * w + x; alpha[i] = 255; rgb[i * 3] = c; rgb[i * 3 + 1] = c; rgb[i * 3 + 2] = c + 5; };
    const x0 = o.touchLeft ? 0 : Math.round(300 * s), x1 = Math.round(1700 * s);
    for (let y = Math.round(450 * s); y <= Math.round(950 * s); y++) for (let x = x0; x <= x1; x++) put(x, y, 200 + ((x * 7 + y * 3) % 40));
    for (const cx of [650, 1450]) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
      if ((x - cx * s) ** 2 + (y - 1000 * s) ** 2 < (130 * s) ** 2) put(x, y, 25 + ((x + y) % 9));
    if (o.second) for (let y = Math.round(500 * s); y <= Math.round(1050 * s); y++) for (let x = Math.round(1900 * s); x < Math.round(2350 * s); x++) put(x, y, 120 + (x % 30));
    if (o.stand) { // display stand in front of the front wheel: base plate below the tyres, thin post up into the body
      for (let y = Math.round(1150 * s); y <= Math.round(1175 * s); y++) for (let x = Math.round(1000 * s); x <= Math.round(1200 * s); x++) put(x, y, 20);
      for (let y = Math.round(800 * s); y < Math.round(1150 * s); y++) for (let x = Math.round(1092 * s); x <= Math.round(1106 * s); x++) put(x, y, 30);
    }
    return { rgb, alpha, w, h };
  }
  it("passes a clean, complete, sharp single vehicle", () => {
    const r = engine.screenPhoto(scene());
    expect(r.verdict).toBe("suitable");
  });
  it("marks a vehicle cut off by the photo edge as retake (a photo problem, not an editing one)", () => {
    const r = engine.screenPhoto(scene({ touchLeft: true }));
    expect(r.verdict).toBe("retake");
    expect(r.issues.map((i: { code: string }) => i.code)).toContain("cut_off_left");
    expect(r.issues.every((i: { source: string }) => i.source === "photo")).toBe(true);
  });
  it("marks a second vehicle as retake", () => {
    expect(engine.screenPhoto(scene({ second: true })).issues.map((i: { code: string }) => i.code)).toContain("multiple_vehicles");
  });
  it("marks a stand in front of the vehicle as retake", () => {
    expect(engine.screenPhoto(scene({ stand: true })).issues.map((i: { code: string }) => i.code)).toContain("object_in_front");
  });
  it("marks a vehicle that is too small as retake", () => {
    expect(engine.screenPhoto(scene({ small: true })).issues.map((i: { code: string }) => i.code)).toContain("low_resolution");
  });
});

describe("AI environments: the original vehicle is put back into Photoroom's environment", () => {
  it("copies every solid vehicle pixel from the original and frames it", async () => {
    const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path"), sharp = (await import("sharp")).default;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
    const w = 1200, h = 800, rgb = Buffer.alloc(w * h * 3), m = Buffer.alloc(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, car = x > 250 && x < 950 && y > 300 && y < 620;
      rgb[i * 3] = car ? 40 + (x % 50) : 120; rgb[i * 3 + 1] = car ? 60 : 130; rgb[i * 3 + 2] = car ? 90 + (y % 30) : 140;
      if (car) m[i] = 255;
    }
    await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(dir, "o.png"));
    await sharp(m, { raw: { width: w, height: h, channels: 1 } }).png().toFile(path.join(dir, "m.png"));
    const pad = 0.12, PW = Math.round(w / (1 - 2 * pad)), PH = Math.round(h / (1 - 2 * pad));
    // Photoroom's environment: red surroundings with the vehicle where the photo puts it (centred, 1:1)
    const prov = Buffer.alloc(PW * PH * 3); for (let i = 0; i < PW * PH; i++) { prov[i * 3] = 200; prov[i * 3 + 1] = 10; prov[i * 3 + 2] = 10; }
    const offX = Math.round((PW - w) / 2), offY = Math.round((PH - h) / 2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) { const s0 = (y * w + x) * 3, d = ((y + offY) * PW + x + offX) * 3; prov[d] = rgb[s0]; prov[d + 1] = rgb[s0 + 1]; prov[d + 2] = rgb[s0 + 2]; }
    await sharp(prov, { raw: { width: PW, height: PH, channels: 3 } }).png().toFile(path.join(dir, "p.png"));
    await sharp({ create: { width: PW, height: PH, channels: 3, background: { r: 200, g: 10, b: 10 } } }).png().toFile(path.join(dir, "bad.png"));
    await expect(engine.composeOnProvided({ originalPath: path.join(dir, "o.png"), maskPath: path.join(dir, "m.png"), providedPath: path.join(dir, "bad.png"),
      padding: pad, outDir: path.join(dir, "bad"), frameOpts: { fill: 0.86 } })).rejects.toThrow(/line up/);
    const r = await engine.composeOnProvided({ originalPath: path.join(dir, "o.png"), maskPath: path.join(dir, "m.png"), providedPath: path.join(dir, "p.png"),
      padding: pad, outDir: path.join(dir, "out"), frameOpts: { fill: 0.86 } });
    expect(r.preservation.preserved).toBe(r.preservation.vehiclePixels);
    const out = await sharp(r.file).raw().toBuffer({ resolveWithObject: true });
    const { ox, oy } = r.frame;
    const at = (x: number, y: number) => { const i = ((y - oy) * out.info.width + (x - ox)) * 3; return [out.data[i], out.data[i + 1], out.data[i + 2]]; };
    expect(at(600, 450)[1]).toBeGreaterThan(50); // vehicle (original), not the red environment
    expect(at(600, 450)[1]).toBeLessThan(70);
    expect(at(ox + 3, oy + 3)[0]).toBeGreaterThan(180); // environment around it
  });
});

describe("textured studio environments", () => {
  it("renders the soft gray booth deterministically with texture", () => {
    const geo = { bbox: { x0: 100, y0: 100, x1: 900, y1: 500, bw: 800, bh: 400 }, feet: [{ x: 300, y: 500 }, { x: 700, y: 500 }] };
    const frame = { ox: 0, oy: 0, W: 1000, H: 750 };
    const params = { wall: [200, 201, 202], wallTop: [214, 215, 216], floorNear: [150, 151, 153], floorFar: [186, 187, 189], cove: 0.09, texture: { wall: 3, floor: 2.5, scale: 0.012 } };
    const a = engine.renderStudio(frame, geo, null, params, 7).bg, b = engine.renderStudio(frame, geo, null, params, 7).bg;
    expect(Array.from(a.slice(0, 300))).toEqual(Array.from(b.slice(0, 300)));
    let lo = 255, hi = 0; for (let x = 0; x < 1000; x++) { const v = a[(100 * 1000 + x) * 3]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    expect(hi - lo).toBeGreaterThan(2); // visible plaster texture on the wall
    expect(hi - lo).toBeLessThan(30);   // but subtle
  });
});

describe("independent outline completeness (missing parts)", () => {
  it("finds a mirror the outline left out, but ignores edge disagreements and glass", () => {
    const w = 1000, h = 600, v = new Uint8Array(w * h), ref = new Uint8Array(w * h);
    for (let y = 200; y < 500; y++) for (let x = 200; x < 800; x++) { v[y * w + x] = 255; ref[y * w + x] = 255; }
    for (let y = 198; y < 502; y++) for (let x = 197; x < 803; x++) ref[y * w + x] = 255; // 2-3 px edge disagreement
    for (let y = 250; y < 320; y++) for (let x = 400; x < 600; x++) v[y * w + x] = 60;      // see-through window inside the outline
    for (let y = 230; y < 270; y++) for (let x = 803; x < 850; x++) ref[y * w + x] = 255;    // mirror only in the independent outline
    const bbox = { x0: 200, y0: 200, x1: 799, y1: 499, bw: 600, bh: 300 };
    const r = engine.missingParts(v, ref, w, h, bbox, [{ x: 300, y: 499 }, { x: 700, y: 499 }]);
    expect(r.parts.length).toBe(1);
    expect(r.parts[0].box[0]).toBeGreaterThanOrEqual(803);
  });
});

describe("interior photos never go through the exterior process", () => {
  it("refuses exterior-only jobs for an interior or unconfirmed photo, nothing is sent", async () => {
    const { jpg } = await makeCar();
    const sent: string[] = [];
    const f = (async (u: string) => { sent.push(String(u)); throw new Error("must not be called"); }) as unknown as typeof fetch;
    const inside = await addPhoto(db, { buf: Buffer.concat([jpg, Buffer.from("i")]), name: "dash.jpg", basis: "own_photos", shotType: "dashboard" });
    const guess = await addPhoto(db, { buf: Buffer.concat([jpg, Buffer.from("g")]), name: "IMG_0001.jpg", basis: "own_photos" });
    while (await runOnce(db, "t", f)) { /* automatic suggestion first */ }
    await db.query("UPDATE photos SET shot_type = 'exterior', shot_type_source = 'auto', shot_type_confidence = 0.55 WHERE id = $1", [guess.id]);
    for (const [id, msg] of [[inside.id, /never applied/], [guess.id, /not confirmed/]] as const) {
      const j = await enqueue(db, "photo.sandbox_full", { batchId: "00000000-0000-0000-0000-000000000000", photoId: id }, { key: `guard:${id}`, maxAttempts: 1 });
      while (await runOnce(db, "t", f)) { /* run queue */ }
      const r = (await db.query<{ status: string; last_error: string }>("SELECT status, last_error FROM jobs WHERE id = $1", [j.job.id]))[0];
      expect(r.status).toBe("failed");
      expect(r.last_error).toMatch(msg);
    }
    expect(sent).toEqual([]);
  });
});
