import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS engine module
import { regionAudit } from "../src/photo-engine/independent.mjs";

const W = 200, H = 120;
const rect = (m: Uint8Array, x0: number, y0: number, x1: number, y1: number, v = 255) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * W + x] = v; };
const car = () => { const m = new Uint8Array(W * H); rect(m, 40, 50, 160, 95); rect(m, 70, 30, 130, 50); return m; };

describe("region-by-region inspection", () => {
  it("agreement gives no findings", () => {
    expect(regionAudit(car(), car(), null, null, W, H).findings).toEqual([]);
  });
  it("a missing roof part is found even though overall agreement is high", () => {
    const used = car(); rect(used, 95, 30, 110, 40, 0); // a notch cut out of the roof line (roof box / rail), open to the outside
    const f = regionAudit(used, car(), null, null, W, H).findings;
    expect(f.some((x: { code: string }) => x.code === "roof_area_missing")).toBe(true);
  });
  it("a see-through window (hole inside the outline) is not reported as a missing part", () => {
    const used = car(); rect(used, 80, 33, 100, 46, 0);
    expect(regionAudit(used, car(), null, null, W, H).findings.filter((x: { code: string }) => x.code.endsWith("missing"))).toEqual([]);
  });
  it("another recognised object kept inside the outline is critical", () => {
    const used = car(); rect(used, 160, 55, 190, 95); const others = new Uint8Array(W * H); rect(others, 158, 50, 195, 100);
    const f = regionAudit(used, car(), others, null, W, H).findings;
    expect(f.find((x: { code: string }) => x.code === "foreign_object_in_outline")?.severity).toBe("critical");
  });
});

import { checkGallery } from "../src/lib/photo/gallery";
describe("gallery shadow consistency", () => {
  const m = { width: 0.7, height: 0.4, ground: 0.8, horizon: 0.6, left: 0.15, right: 0.15, top: 0.3 };
  const item = (dx: number, softness = 0.4, intensity = 0.6) => ({ m, studio: "s", shadowStyle: "medium", angle: "a", shadow: { dx, dy: 0, spread: 1.1, intensity, softness } });
  it("one studio light: no shadow finding", () => {
    expect(checkGallery([item(0), item(0.03), item(-0.02)]).some((c) => c.code.startsWith("shadow_"))).toBe(false);
  });
  it("shadows falling to different sides are reported", () => {
    expect(checkGallery([item(-0.1), item(0.12)]).some((c) => c.code === "shadow_direction_varies")).toBe(true);
  });
});
