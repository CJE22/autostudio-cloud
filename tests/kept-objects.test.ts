import { describe, expect, it } from "vitest";
import sharp from "sharp";
import fs from "fs"; import os from "os"; import path from "path";
import { approvalBlockers } from "@/lib/photo/approval";
// @ts-expect-error untyped engine module
import { keptObjects } from "@/photo-engine/detect.mjs";

const W = 600, H = 400;
async function img(file: string, draw: (x: number, y: number) => [number, number, number]) {
  const b = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [r, g, bl] = draw(x, y); const i = (y * W + x) * 3; b[i] = r; b[i + 1] = g; b[i + 2] = bl; }
  await sharp(b, { raw: { width: W, height: H, channels: 3 } }).png().toFile(file);
}
const car = (x: number, y: number) => x >= 150 && x < 450 && y >= 150 && y < 330;                // the vehicle
const stand = (x: number, y: number) => x >= 120 && x < 150 && y >= 120 && y < 360;              // a stand touching it
const stripes = (x: number, y: number): [number, number, number] => ((x >> 2) + (y >> 2)) % 2 ? [90, 90, 95] : [160, 160, 170];

describe("kept objects (stands, signs, parts of neighbouring vehicles)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kept-"));
  const o = path.join(dir, "o.png"), m = path.join(dir, "m.png"), r1 = path.join(dir, "r1.png"), r2 = path.join(dir, "r2.png"), r3 = path.join(dir, "r3.png");
  it("finds a textured stand kept beside the vehicle, and nothing on a clean result", async () => {
    // original: busy background, a striped stand touching the car
    await img(o, (x, y) => car(x, y) ? [200, 30, 30] : stand(x, y) ? stripes(x, y) : [(x * 7) % 255, (y * 5) % 255, 120]);
    await img(m, (x, y) => car(x, y) ? [255, 255, 255] : [0, 0, 0]);
    // result with the stand kept on a new plain wall
    await img(r1, (x, y) => car(x, y) ? [200, 30, 30] : stand(x, y) ? stripes(x, y) : [235, 235, 235]);
    // clean result: the same car on the plain wall
    await img(r2, (x, y) => car(x, y) ? [200, 30, 30] : [235, 235, 235]);
    const bad = await keptObjects({ originalPath: o, resultPath: r1, vehicleMaskPath: m });
    const good = await keptObjects({ originalPath: o, resultPath: r2, vehicleMaskPath: m });
    expect(bad.objects.length).toBe(1);
    expect(bad.objects[0].where).toContain("left");
    expect(good.objects.length).toBe(0);
  });
  it("ignores a plain area that only happens to match the original (no detail, no cut edge)", async () => {
    await img(o, (x, y) => car(x, y) ? [200, 30, 30] : [40, 40, 40]);           // dark plain garage
    await img(r3, (x, y) => car(x, y) ? [200, 30, 30] : [42, 41, 40]);          // dark plain studio: matches by chance
    const r = await keptObjects({ originalPath: o, resultPath: r3, vehicleMaskPath: m });
    expect(r.objects.length).toBe(0);
  });
});

describe("approving a flagged photo", () => {
  const checks = { flags: [{ code: "kept_object", severity: "critical", label: "Object kept from the original photo at the middle left" }] };
  it("needs the explicit check when the rule is on", () => {
    expect(approvalBlockers({ flaws: [], checks, missing: [], confirmed: false, holdRule: true }).join()).toContain("I checked the flagged area");
    expect(approvalBlockers({ flaws: [], checks, missing: [], confirmed: false, holdRule: true, flagsChecked: true })).toEqual([]);
  });
  it("changes nothing while the rule is off or being tested", () => {
    expect(approvalBlockers({ flaws: [], checks, missing: [], confirmed: false })).toEqual([]);
  });
  it("warnings never need it", () => {
    expect(approvalBlockers({ flaws: [], checks: { flags: [{ code: "kept_foreground", severity: "warning" }] }, missing: [], confirmed: false, holdRule: true })).toEqual([]);
  });
});
