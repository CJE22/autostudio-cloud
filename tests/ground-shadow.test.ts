// v5.1 ground-shadow corrections (flaw F-10): removed ground gets Photoroom's shadow, not the photo's sun shade.
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import * as engine from "../src/photo-engine/engine.mjs";

const W = 60, H = 40;
const idx = (x: number, y: number) => y * W + x;

describe("extendContactShadow", () => {
  it("carries the contact shadow found below removed ground up to the car, never lightens", () => {
    const dark = new Uint8Array(W * H), holes = new Uint8Array(W * H), v = new Uint8Array(W * H);
    for (let x = 0; x < W; x++) { for (let y = 0; y < 10; y++) v[idx(x, y)] = 255; for (let y = 10; y < 15; y++) holes[idx(x, y)] = 1; for (let y = 15; y < 25; y++) dark[idx(x, y)] = 120; }
    const n = engine.extendContactShadow(dark, W, H, holes, W, H, 0, 0, v);
    expect(n).toBe(W * 5);
    expect(dark[idx(30, 12)]).toBe(120);
    expect(dark[idx(30, 5)]).toBe(0); // vehicle area untouched
  });
  it("skips partly covered edge pixels when looking for the floor shadow", () => {
    const dark = new Uint8Array(W * H), holes = new Uint8Array(W * H), v = new Uint8Array(W * H);
    for (let x = 0; x < W; x++) { holes[idx(x, 10)] = 1; v[idx(x, 11)] = 120; dark[idx(x, 11)] = 5; for (let y = 12; y < 20; y++) dark[idx(x, y)] = 90; }
    engine.extendContactShadow(dark, W, H, holes, W, H, 0, 0, v);
    expect(dark[idx(20, 10)]).toBe(90);
  });
});

describe("fillShadowHoles", () => {
  it("fills a hole smoothly from the shadow around it and ignores vehicle pixels as a source", () => {
    const dark = new Uint8Array(W * H).fill(80), holes = new Uint8Array(W * H), v = new Uint8Array(W * H);
    for (let y = 15; y < 25; y++) for (let x = 20; x < 40; x++) { holes[idx(x, y)] = 1; dark[idx(x, y)] = 0; }
    for (let y = 0; y < 8; y++) for (let x = 0; x < W; x++) { v[idx(x, y)] = 255; dark[idx(x, y)] = 0; }
    engine.fillShadowHoles(dark, W, H, holes, W, H, 0, 0, 6, v);
    for (let y = 15; y < 25; y++) for (let x = 20; x < 40; x++) expect(Math.abs(dark[idx(x, y)] - 80)).toBeLessThanOrEqual(3);
    expect(dark[idx(30, 3)]).toBe(0); // the vehicle carries no shadow
  });
});

describe("groundSpeckles", () => {
  it("removes ground-coloured fragments the second model rejects, keeps what it calls vehicle", () => {
    const n = W * H, v = new Uint8Array(n), rgb = new Uint8Array(n * 3), ref = new Uint8Array(n), removed = new Uint8Array(n);
    for (let i = 0; i < n; i++) { rgb[i * 3] = 200; rgb[i * 3 + 1] = 30; rgb[i * 3 + 2] = 30; }
    for (let y = 0; y < 30; y++) for (let x = 5; x < 55; x++) { v[idx(x, y)] = 255; ref[idx(x, y)] = 255; }
    // ground kept by "Photoroom" below the body: grey, removed already except a small fragment and an island
    for (let y = 30; y < 38; y++) for (let x = 5; x < 55; x++) { const i = idx(x, y); v[i] = 255; rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = 90; removed[i] = 1; }
    const frag = [idx(10, 31), idx(11, 31), idx(10, 32), idx(11, 32)];
    for (const i of frag) removed[i] = 0;
    // a genuine part: a red mudflap that the second model also calls vehicle
    const flap = [idx(30, 31), idx(31, 31), idx(30, 32), idx(31, 32)];
    for (const i of flap) { removed[i] = 0; ref[i] = 255; rgb[i * 3] = 200; rgb[i * 3 + 1] = 30; rgb[i * 3 + 2] = 30; }
    const r = engine.groundSpeckles({ v, rgb, w: W, h: H, ref, removed, feet: [], bbox: { x0: 5, y0: 0, x1: 54, y1: 37, bw: 50, bh: 38 } });
    for (const i of frag) expect(r.mask[i]).toBe(1);
    for (const i of flap) expect(r.mask[i]).toBe(0);
  });
});

describe("localBackground (edge decontamination)", () => {
  it("returns the original's own background colour next to the vehicle edge", () => {
    const w = 40, h = 20, rgb = new Uint8Array(w * h * 3), alpha = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x;
      if (x >= 20) { alpha[i] = 255; rgb[i * 3] = 200; } else { rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = 90; } }
    const bg = engine.localBackground(rgb, alpha, w, h, 4);
    expect(Math.round(bg.at(21, 10, 0))).toBe(90); // just inside the vehicle edge: the asphalt beside it
    expect(bg.at(39, 10, 0)).toBe(-1);             // deep inside the vehicle: no background known
  });
});

describe("planFrame headroom (v6)", () => {
  it("a tall vehicle fills at most maxHeightShare of the frame height", () => {
    const geo = { bbox: { x0: 100, y0: 50, x1: 1100, y1: 1000, bw: 1000, bh: 950 }, feet: [{ x: 300, y: 1000 }, { x: 900, y: 990 }], cutOff: [], fragments: [] };
    const f = engine.planFrame(geo, 1200, 1100, { fill: 0.86, groundAt: 0.86, maxHeightShare: 0.78 });
    expect(950 / f.H).toBeLessThanOrEqual(0.785);
  });
});

describe("detached specks and shadow zone", () => {
  it("removes a small floating speck the second model rejects, keeps an attached mirror", () => {
    const w = 60, h = 40, v = new Uint8Array(w * h), ref = new Uint8Array(w * h);
    const fill = (x0: number, y0: number, x1: number, y1: number, r: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { v[y * w + x] = 255; ref[y * w + x] = r; } };
    fill(5, 10, 55, 38, 255);  // body
    fill(55, 15, 57, 17, 255); // mirror, attached
    v[2 * w + 30] = 60;        // floating speck far above the roof, not in the independent outline
    v[8 * w + 20] = 255;       // antenna tip just above the roof, separated by a 1-px gap, missed by the second model too
    expect(engine.removeDetachedSpecks(v, w, h, ref)).toBe(1);
    expect(v[8 * w + 20]).toBe(255);
    expect(v[2 * w + 30]).toBe(0);
    expect(v[15 * w + 56]).toBe(255);
  });
  it("v5.2: removes far debris both masks kept and a translucent ghost by the roof; keeps opaque nearby parts", () => {
    const w = 60, h = 40, v = new Uint8Array(w * h), ref = new Uint8Array(w * h);
    for (let y = 10; y < 38; y++) for (let x = 5; x < 55; x++) { v[y * w + x] = 255; ref[y * w + x] = 255; }
    v[1 * w + 8] = 255; ref[1 * w + 8] = 255;   // ceiling fleck far from the body, kept by both masks
    v[8 * w + 40] = 90; ref[8 * w + 40] = 90;   // translucent ghost just above the roof
    v[8 * w + 20] = 255; ref[8 * w + 20] = 255; // opaque antenna tip behind a 1-px gap
    expect(engine.removeDetachedSpecks(v, w, h, ref)).toBe(2);
    expect(v[1 * w + 8]).toBe(0); expect(v[8 * w + 40]).toBe(0); expect(v[8 * w + 20]).toBe(255);
  });
  it("v5.2: removes a translucent ghost attached to the roof, keeps soft edges, translucent glass and opaque parts", () => {
    const w = 60, h = 50, v = new Uint8Array(w * h), ref = new Uint8Array(w * h);
    for (let y = 20; y < 48; y++) for (let x = 5; x < 55; x++) { v[y * w + x] = 255; ref[y * w + x] = 255; }
    for (let y = 26; y < 32; y++) for (let x = 20; x < 30; x++) { v[y * w + x] = 90; ref[y * w + x] = 0; } // see-through glass, enclosed
    for (let y = 5; y < 20; y++) for (let x = 40; x < 44; x++) v[y * w + x] = 70;                          // ghost wisp on the roof
    v[19 * w + 10] = 120;                                                                                    // soft edge pixel next to the roof
    for (let y = 8; y < 20; y++) v[y * w + 15] = 255;                                                        // opaque antenna, not in the second mask
    const r = engine.removeTranslucentGhosts(v, w, h, ref);
    expect(v[6 * w + 41]).toBe(0); expect(v[18 * w + 41]).toBe(70); // far part removed, the part within 4 px kept
    expect(v[28 * w + 25]).toBe(90); expect(v[19 * w + 10]).toBe(120); expect(v[9 * w + 15]).toBe(255);
    expect(r).toBeGreaterThan(30);
  });
  it("fades shadow far from the vehicle but keeps the shadow under it", () => {
    const cw = 100, ch = 100, dark = new Uint8Array(cw * ch).fill(100);
    const r = engine.limitShadowZone(dark, cw, ch, { x0: 30, y0: 30, x1: 70, y1: 60, bw: 40, bh: 30 }, 0, 0);
    expect(dark[62 * cw + 50]).toBe(100); // just under the car
    expect(dark[2 * cw + 50]).toBe(0);    // far above
    expect(r).toBeGreaterThan(0.3);
  });
});

describe("generated environment framing", () => {
  it("moves/shrinks the frame inside the generated canvas instead of repeating its edge", () => {
    const f = engine.fitFrameToCanvas({ ox: -300, oy: -500, W: 4000, H: 3000 }, { x0: 600, y0: 400, x1: 3000, y1: 1900 }, { x0: -400, y0: -300, x1: 3600, y1: 2400 });
    expect(f.oy).toBeGreaterThanOrEqual(-300); expect(f.oy + f.H).toBeLessThanOrEqual(2400);
    expect(f.ox).toBeGreaterThanOrEqual(-400); expect(f.ox + f.W).toBeLessThanOrEqual(3600);
    expect(f.W / f.H).toBeCloseTo(4 / 3, 2);
    expect(f.ox).toBeLessThanOrEqual(600); expect(f.ox + f.W).toBeGreaterThanOrEqual(3000); // vehicle still inside
  });
  it("keeps the planned frame when the vehicle would not fit", () => {
    const fr = { ox: 0, oy: 0, W: 4000, H: 3000 };
    expect(engine.fitFrameToCanvas(fr, { x0: 100, y0: 100, x1: 3900, y1: 2000 }, { x0: 0, y0: 0, x1: 2000, y1: 1500 })).toBe(fr);
  });
});

describe("outline registration (v5.2)", () => {
  it("a cutout in the right place matches the original; a shifted one is caught", () => {
    const w = 80, h = 60, rgb = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) { rgb[i * 3] = (i * 37) % 256; rgb[i * 3 + 1] = (i * 91) % 256; rgb[i * 3 + 2] = (i * 13) % 256; }
    const cut = (dx: number) => { const A = new Uint8Array(w * h * 4);
      for (let y = 10; y < 50; y++) for (let x = 10; x < 70; x++) { const s = (y * w + Math.min(w - 1, x + dx)) * 3, o = (y * w + x) * 4; A[o] = rgb[s]; A[o + 1] = rgb[s + 1]; A[o + 2] = rgb[s + 2]; A[o + 3] = 255; }
      return A; };
    expect(engine.cutoutRegistration(cut(0), rgb, w, h).agreement).toBeGreaterThan(0.95);
    expect(engine.cutoutRegistration(cut(7), rgb, w, h).agreement).toBeLessThan(0.5);
  });
});
