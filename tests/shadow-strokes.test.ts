import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import { removeShadowStrokes } from "../src/photo-engine/engine.mjs";

describe("v5.3 shadow strokes (Tundra smudge)", () => {
  it("smooths sharp dark marks far from the vehicle, keeps soft shadow and contact shadow", () => {
    const w = 400, h = 300, v = new Uint8Array(w * h), dark = new Uint8Array(w * h);
    for (let y = 80; y < 200; y++) for (let x = 100; x < 300; x++) v[y * w + x] = 255;      // vehicle
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) dark[y * w + x] = Math.max(0, 60 - Math.abs(y - 210)); // soft shadow band
    for (let y = 200; y < 204; y++) for (let x = 120; x < 140; x++) dark[y * w + x] = 200;   // contact shadow at the tyre
    for (let y = 260; y < 264; y++) for (let x = 20; x < 60; x++) dark[y * w + x] = 180;     // watermark stroke far away
    const soft = dark[230 * w + 200];
    const r = removeShadowStrokes(dark, w, h, v, w, h, 0, 0);
    expect(r.pixels).toBeGreaterThan(100);
    expect(dark[262 * w + 40]).toBeLessThan(60);
    expect(dark[201 * w + 130]).toBe(200);
    expect(dark[230 * w + 200]).toBe(soft);
  });
});

// @ts-expect-error plain JS module
import { groundObject } from "../src/photo-engine/engine.mjs";
describe("v5.3 ground object (Avante wheel stopper)", () => {
  const w = 300, h = 200;
  const car = () => { const v = new Uint8Array(w * h); for (let y = 40; y < 170; y++) for (let x = 60; x < 240; x++) v[y * w + x] = 255; return v; };
  it("flags a low object sticking out beside the body", () => {
    const v = car(); for (let y = 160; y < 180; y++) for (let x = 30; x < 70; x++) v[y * w + x] = 255;
    expect(groundObject(v, w, h).found).toBe(true);
  });
  it("does not flag a plain vehicle", () => { expect(groundObject(car(), w, h).found).toBe(false); });
});
// @ts-expect-error plain JS module
import { fillEnclosedHoles } from "../src/photo-engine/engine.mjs";
describe("mixed view: openings protected", () => {
  it("keeps everything enclosed by the outline (seats seen through an open door), not the outside", () => {
    const w = 60, h = 40, v = new Uint8Array(w * h);
    for (let y = 5; y < 35; y++) for (let x = 5; x < 55; x++) v[y * w + x] = 255;
    for (let y = 10; y < 25; y++) for (let x = 20; x < 35; x++) v[y * w + x] = 0; // opening left out by the outline
    expect(fillEnclosedHoles(v, w, h)).toBe(15 * 15);
    expect(v[15 * w + 25]).toBe(255);
    expect(v[0]).toBe(0);
  });
});

describe("v5.4 fillIrregularHoles (regression: Honda City #51/#60/#89 cabin through glass cut into white blotches)", () => {
  const W = 120, H = 80;
  const body = () => { const v = new Uint8Array(W * H); for (let y = 10; y < 70; y++) for (let x = 10; x < 110; x++) v[y * W + x] = 255; return v; };
  it("keeps a clean rectangular see-through window open", async () => {
    // @ts-expect-error plain JS module
    const { fillIrregularHoles } = await import("../src/photo-engine/engine.mjs");
    const v = body(); for (let y = 20; y < 40; y++) for (let x = 20; x < 50; x++) v[y * W + x] = 0;
    const r = fillIrregularHoles(v, W, H);
    expect(r.keptOpen).toBe(600); expect(r.filled).toBe(0); expect(v[30 * W + 30]).toBe(0);
  });
  it("gives a ragged, torn hole back to the vehicle (original pixels kept)", async () => {
    // @ts-expect-error plain JS module
    const { fillIrregularHoles } = await import("../src/photo-engine/engine.mjs");
    const v = body();
    // an L/comb-shaped tear: low solidity
    for (let y = 20; y < 50; y++) for (let x = 60; x < 64; x++) v[y * W + x] = 0;
    for (let x = 60; x < 100; x++) for (let y = 46; y < 50; y++) v[y * W + x] = 0;
    for (let k = 0; k < 4; k++) for (let y = 30; y < 46; y++) for (let x = 70 + k * 8; x < 72 + k * 8; x++) v[y * W + x] = 0;
    const r = fillIrregularHoles(v, W, H);
    expect(r.filled).toBeGreaterThan(0); expect(r.keptOpen).toBe(0); expect(v[48 * W + 80]).toBe(255);
  });
  it("never touches the surroundings outside the vehicle", async () => {
    // @ts-expect-error plain JS module
    const { fillIrregularHoles } = await import("../src/photo-engine/engine.mjs");
    const v = body(); fillIrregularHoles(v, W, H);
    expect(v[0]).toBe(0); expect(v[75 * W + 60]).toBe(0);
  });
});
