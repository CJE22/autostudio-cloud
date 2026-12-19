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
    const r = interior.processInterior(d, { primary: d.vehicle, secondary: d.vehicle }, "dashboard", STUDIO);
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
});
