// Flaw F-11: a vehicle parked behind, joined to the outline at the photo edge, is not a cut-off vehicle.
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import * as engine from "../src/photo-engine/engine.mjs";

function scene(neighbourOnly: boolean) {
  const w = 400, h = 240, alpha = new Uint8Array(w * h), rgb = new Uint8Array(w * h * 3).fill(128);
  const fill = (x0: number, y0: number, x1: number, y1: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) alpha[y * w + x] = 255; };
  if (neighbourOnly) { fill(60, 90, 360, 200); fill(0, 60, 80, 120); }   // car in frame + a car behind, upper-left, touching the edge
  else fill(0, 90, 330, 200);                                              // car whose bumper runs out of the left edge
  return { alpha, rgb, w, h };
}

describe("screening: neighbour vs cut off", () => {
  it("a joined vehicle behind (contact only above the bumper line) asks for a look, not a retake", () => {
    const r = engine.screenPhoto(scene(true));
    expect(r.issues.map((i: { code: string }) => i.code)).toContain("neighbour_left");
    expect(r.issues.some((i: { code: string }) => i.code === "cut_off_left")).toBe(false);
  });
  it("a vehicle running out of the frame low down is still a retake", () => {
    const r = engine.screenPhoto(scene(false));
    expect(r.issues.map((i: { code: string }) => i.code)).toContain("cut_off_left");
    expect(r.verdict).toBe("retake");
  });
});
