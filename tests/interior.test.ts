import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import * as interior from "../src/photo-engine/interior.mjs";

const STUDIO = { wall: [214, 214, 212], wallTop: [226, 226, 224], floorNear: [190, 190, 188], floorFar: [204, 204, 202], cove: 0.04, grain: 0 };

/** A synthetic dashboard photo: dark cabin, a bright "parking lot" windshield in the upper part, a screen in the dash. */
function dashboard(w = 120, h = 90) {
  const rgb = new Uint8Array(w * h * 3), vehicle = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 3;
    const glass = y < 35 && x > 10 && x < 110;
    const screen = y > 55 && y < 70 && x > 50 && x < 72;
    const v = glass ? 180 + ((x * 7 + y * 3) % 40) : screen ? 240 : 40 + ((x + y) % 7);
    rgb[o] = v; rgb[o + 1] = glass ? v - 20 : v; rgb[o + 2] = glass ? v - 40 : v + (screen ? 10 : 0);
    if (glass) vehicle[i] = 0;
    if (glass && (y === 34 || x === 11 || x === 109)) vehicle[i] = 128; // soft rim
  }
  return { rgb, vehicle, w, h };
}

describe("interior background-only engine", () => {
  it("replaces only the outside both outlines agree on; every vehicle pixel stays bit-identical", () => {
    const d = dashboard();
    const r = interior.processInterior(d, { primary: d.vehicle, secondary: d.vehicle }, "dashboard", STUDIO);
    expect(r.unchanged).toBe(false);
    expect(r.preservation.changed).toBe(0);
    expect(r.preservation.preserved).toBe(r.preservation.vehiclePixels);
    // a cabin pixel and the screen are untouched; a windshield pixel changed
    const at = (x: number, y: number) => [r.out[(y * d.w + x) * 3], d.rgb[(y * d.w + x) * 3]];
    expect(at(5, 80)[0]).toBe(at(5, 80)[1]);
    expect(at(60, 62)[0]).toBe(at(60, 62)[1]);
    expect(at(60, 10)[0]).not.toBe(at(60, 10)[1]);
    expect(r.report.flags).toContain("glass_review");
  });

  it("keeps the area one outline calls vehicle (consensus), and flags the disagreement", () => {
    const d = dashboard();
    const second = Uint8Array.from(d.vehicle);
    for (let y = 0; y < 35; y++) for (let x = 60; x < 110; x++) second[y * d.w + x] = 255; // second outline: right half of the glass is vehicle
    const r = interior.processInterior(d, { primary: d.vehicle, secondary: second }, "dashboard", STUDIO);
    const o = (x: number, y: number) => (y * d.w + x) * 3;
    expect(r.out[o(90, 10)]).toBe(d.rgb[o(90, 10)]); // disputed: preserved
    expect(r.out[o(30, 10)]).not.toBe(d.rgb[o(30, 10)]); // agreed: replaced
    expect(r.report.flags).toContain("outline_disagreement");
  });

  it("returns the photo unchanged when there is no visible external background", () => {
    const d = dashboard();
    const all = new Uint8Array(d.w * d.h).fill(255);
    const r = interior.processInterior(d, { primary: all, secondary: all }, "seats_front", STUDIO);
    expect(r.unchanged).toBe(true);
    expect(r.report.verdict).toBe("unchanged");
  });

  it("never edits close-ups (cluster, screen, engine, detail): unchanged and noted", () => {
    const d = dashboard();
    for (const t of ["instrument_cluster", "infotainment", "engine", "detail"]) {
      const r = interior.processInterior(d, { primary: d.vehicle, secondary: d.vehicle }, t, STUDIO);
      expect(r.unchanged).toBe(true);
      expect(r.report.flags).toContain("close_up_preserved");
    }
  });

  it("does not replace a screen-like rectangle that both outlines left out", () => {
    const d = dashboard();
    const v = Uint8Array.from(d.vehicle);
    for (let y = 56; y < 70; y++) for (let x = 51; x < 72; x++) v[y * d.w + x] = 0; // both outlines drop the screen
    const r = interior.processInterior(d, { primary: v, secondary: v }, "dashboard", STUDIO);
    const o = (60 + 62 * d.w) * 3;
    expect(r.out[o]).toBe(d.rgb[o]);
    expect(r.report.flags).toContain("possible_screen");
  });

  it("boundary pixels only swap the old background's share (decontamination), interior side kept", () => {
    const d = dashboard();
    const seg = Uint8Array.from(d.vehicle); for (let i = 0; i < seg.length; i++) if (d.vehicle[i] === 128) seg[i] = 200; // soft edge of a solid part
    const r = interior.processInterior(d, { primary: d.vehicle, secondary: seg }, "dashboard", STUDIO);
    expect(r.preservation.blended).toBeGreaterThan(0);
    expect(r.preservation.replaced).toBeGreaterThan(0);
  });

  it("puts the studio horizon just below the windshield for a cockpit view", () => {
    const d = dashboard();
    const acc = new Uint8Array(d.w * d.h); for (let i = 0; i < acc.length; i++) acc[i] = 255 - d.vehicle[i];
    const hz = interior.interiorHorizon(acc, d.w, d.h, "dashboard", 0.5);
    expect(hz).toBeGreaterThan(0.38); expect(hz).toBeLessThan(0.48);
    expect(interior.interiorHorizon(acc, d.w, d.h, "cargo", 0.55)).toBe(0.55);
  });

  it("v1.1: glass that Photoroom marks semi-transparent is fully replaced (no ghosting); solid parts and stickers stay", () => {
    const d = dashboard();
    const seg = Uint8Array.from(d.vehicle); for (let i = 0; i < seg.length; i++) if (d.vehicle[i] < 255) seg[i] = 100; // glass ~ 100
    for (let y = 5; y < 10; y++) for (let x = 20; x < 26; x++) seg[y * d.w + x] = 255; // sticker on the glass: solid
    const txt = Uint8Array.from(d.vehicle);
    for (let y = 12; y < 18; y++) for (let x = 60; x < 66; x++) txt[y * d.w + x] = 255; // person seen through glass, kept by the text outline
    const r = interior.processInterior(d, { primary: txt, secondary: seg }, "dashboard", STUDIO);
    const o = (x: number, y: number) => (y * d.w + x) * 3;
    const studioPx = r.out[o(40, 20)];
    expect(Math.abs(r.out[o(45, 25)] - studioPx)).toBeLessThan(25); // replaced like the rest of the glass, not a ghost mix
    expect(r.out[o(22, 7)]).toBe(d.rgb[o(22, 7)]);   // sticker kept
    expect(r.out[o(62, 15)]).not.toBe(d.rgb[o(62, 15)]); // island behind glass replaced
    expect(r.report.islandsFilled).toBeGreaterThan(0);
    expect(r.preservation.changed).toBe(0);
  });
  it("v1.3: a large smooth red area both outlines call outside (an open door's painted edge): the whole photo is kept and flagged", () => {
    const w = 160, h = 120, rgb = new Uint8Array(w * h * 3), vehicle = new Uint8Array(w * h).fill(255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 3;
      const opening = x >= 130; // the photo's right edge: painted door frame (red) wrongly marked outside by both
      const glass = y < 40 && x > 10 && x < 120;
      if (opening) { rgb[o] = 200; rgb[o + 1] = 25; rgb[o + 2] = 30; vehicle[i] = 0; }
      else if (glass) { const v = 180 + ((x * 7 + y * 3) % 40); rgb[o] = v; rgb[o + 1] = v - 10; rgb[o + 2] = v - 20; vehicle[i] = 0; }
      else { rgb[o] = 50; rgb[o + 1] = 48; rgb[o + 2] = 46; }
    }
    const r = interior.processInterior({ rgb, w, h }, { primary: vehicle, secondary: vehicle }, "seats_front", STUDIO);
    expect(r.report.flags).toContain("possible_body_panel");
    // v1.3: no half-edited photo: the whole original is kept (the windshield too) and flagged for review
    expect(r.unchanged).toBe(true);
    expect(r.report.flags).toContain("left_unchanged_for_safety");
    expect(r.report.verdict).toBe("flagged");
  });
  it("v1.3: an object completely surrounded by replaced glass is kept and flagged object_in_window", () => {
    const d = dashboard();
    const prim = Uint8Array.from(d.vehicle);
    for (let y = 12; y < 20; y++) for (let x = 55; x < 65; x++) prim[y * d.w + x] = 255; // sticker / ornament on the glass
    const r = interior.processInterior(d, { primary: prim, secondary: prim }, "dashboard", STUDIO);
    expect(r.report.flags).toContain("object_in_window");
    expect(r.out[(15 * d.w + 60) * 3]).toBe(d.rgb[(15 * d.w + 60) * 3]);
  });
});

describe("v1.4 seamless vehicle surface (regression: trunk carpet replaced in Honda City #57)", () => {
  // 80x60 image: bottom half is one textured carpet; the outline calls the lower 20 rows "outside"
  const w = 80, h = 60;
  const make = (fill: (x: number, y: number) => number) => {
    const rgb = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = fill(x, y); rgb.set([v, v, v], (y * w + x) * 3); }
    return rgb;
  };
  const lab = new Int32Array(w * h), outside = new Uint8Array(w * h);
  for (let y = 40; y < h; y++) for (let x = 0; x < w; x++) { lab[y * w + x] = 1; outside[y * w + x] = 255; }
  it("carpet continuing across the outline edge is seamless", async () => {
    // @ts-expect-error plain JS module
    const { seamlessShare } = await import("../src/photo-engine/interior.mjs");
    const rgb = make((x, y) => 110 + ((x * 7 + y * 13) % 9));
    expect(seamlessShare(rgb, lab, 1, outside, w, h)).toBeGreaterThan(0.8);
  });
  it("scenery behind a window frame is not", async () => {
    // @ts-expect-error plain JS module
    const { seamlessShare } = await import("../src/photo-engine/interior.mjs");
    const rgb = make((x, y) => (y >= 40 ? 190 + ((x * 5) % 30) : 35));
    expect(seamlessShare(rgb, lab, 1, outside, w, h)).toBeLessThan(0.2);
  });
  it("blown-out glass next to bright trim does not count as a shared surface", async () => {
    // @ts-expect-error plain JS module
    const { seamlessShare } = await import("../src/photo-engine/interior.mjs");
    const rgb = make(() => 245);
    expect(seamlessShare(rgb, lab, 1, outside, w, h)).toBe(0);
  });
});

describe("v1.4 dark cabin trim inside an 'outside' region (regression: Innova I21 rear door card, Creta open door)", () => {
  it("measures the largest very dark patch inside a region", async () => {
    // @ts-expect-error plain JS module
    const { darkBlob } = await import("../src/photo-engine/interior.mjs");
    const w = 100, h = 100, rgb = new Uint8Array(w * h * 3).fill(200), lab = new Int32Array(w * h).fill(1);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) rgb.fill(20, (y * w + x) * 3, (y * w + x) * 3 + 3);
    expect(darkBlob(rgb, lab, 1, w, h, [0, 0, w - 1, h - 1])).toBeGreaterThan(0.12);
    expect(darkBlob(new Uint8Array(w * h * 3).fill(200), lab, 1, w, h, [0, 0, w - 1, h - 1])).toBe(0);
  });
});

describe("v1.5 dark-area guard (Innova I64: door top replaced by studio)", () => {
  it("measures the area to replace and refuses it when it is mostly dark", () => {
    const n = 100 * 100, acc = new Uint8Array(n);
    for (let i = 0; i < 3000; i++) acc[i] = 255;
    const dark = new Uint8Array(n * 3).fill(70), bright = new Uint8Array(n * 3).fill(220);
    expect(interior.darkReplacement(dark, acc, n)).toMatchObject({ median: 70, darkShare: 1 });
    expect(interior.darkReplacement(bright, acc, n)).toBeNull();
  });
  it("returns the whole original when both outlines call dark trim 'outside'", () => {
    const w = 120, h = 90, n = w * h, rgb = new Uint8Array(n * 3).fill(60), outside = new Uint8Array(n).fill(255);
    for (let y = 0; y < 30; y++) for (let x = 0; x < w; x++) outside[y * w + x] = 0; // top band "outside" but dark
    const r = interior.processInterior({ rgb, w, h }, { primary: outside, secondary: outside }, "door_panel", STUDIO, { seamShare: 2, darkShare: 2 }); // earlier guards off
    expect(r.unchanged).toBe(true);
    expect(r.report.flags).toContain("dark_area_kept");
  });
  it("still replaces a bright windshield", () => {
    const { rgb, vehicle, w, h } = dashboard();
    const r = interior.processInterior({ rgb, w, h }, { primary: vehicle, secondary: vehicle }, "dashboard", STUDIO, {});
    expect(r.report.flags).not.toContain("dark_area_kept");
  });
});

describe("independent outline comparison (local ISNet check)", () => {
  it("flags an area only the used outline keeps (another vehicle attached) and one only the independent model keeps", async () => {
    // @ts-expect-error plain JS module
    const { compareOutlines } = await import("../src/photo-engine/independent.mjs");
    const w = 120, h = 80, used = new Uint8Array(w * h), ind = new Uint8Array(w * h);
    for (let y = 30; y < 70; y++) for (let x = 20; x < 80; x++) { used[y * w + x] = 255; ind[y * w + x] = 255; } // the car, both agree
    for (let y = 40; y < 70; y++) for (let x = 80; x < 110; x++) used[y * w + x] = 255;                        // other car kept by the used outline
    const a = compareOutlines(used, ind, w, h);
    expect(a.flags).toContain("independent_extra_area");
    expect(a.extraShare).toBeGreaterThan(0.2);
    const b = compareOutlines(ind, used, w, h);
    expect(b.flags).toContain("independent_missing_area");
    const same = compareOutlines(ind, ind, w, h);
    expect(same.flags).toEqual([]);
    expect(same.iou).toBe(1);
  });
  it("ignores thin edge slivers where two outlines always differ slightly", async () => {
    // @ts-expect-error plain JS module
    const { compareOutlines } = await import("../src/photo-engine/independent.mjs");
    const w = 300, h = 200, used = new Uint8Array(w * h), ind = new Uint8Array(w * h);
    for (let y = 50; y < 150; y++) for (let x = 50; x < 250; x++) { ind[y * w + x] = 255; used[y * w + x] = 255; }
    for (let y = 48; y < 50; y++) for (let x = 50; x < 250; x++) used[y * w + x] = 255; // 2-px rim
    expect(compareOutlines(used, ind, w, h).flags).toEqual([]);
  });
});

describe("interiors in the customer's environment", () => {
  it("shows the environment's own scene through the glass and still keeps every vehicle pixel", () => {
    const d = dashboard();
    // a green "landscape" scene, 200x150, horizon in the middle
    const sw = 200, sh = 150, data = new Uint8Array(sw * sh * 3);
    for (let i = 0; i < sw * sh; i++) { data[i * 3] = 40; data[i * 3 + 1] = 160; data[i * 3 + 2] = 60; }
    const r = interior.processInterior(d, { primary: d.vehicle, secondary: d.vehicle }, "dashboard", STUDIO, { scene: { data, w: sw, h: sh, horizon: 0.5 } });
    expect(r.preservation.changed).toBe(0);
    const o = (10 * d.w + 60) * 3;
    expect(r.out[o + 1]).toBeGreaterThan(r.out[o] + 40);        // green scenery through the windshield, not grey studio
    expect(r.out[(80 * d.w + 5) * 3]).toBe(d.rgb[(80 * d.w + 5) * 3]);
  });
});
