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
