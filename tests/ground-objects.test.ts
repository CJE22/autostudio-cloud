import { describe, expect, it } from "vitest";
import sharp from "sharp";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error plain JS module
import { keptObjects } from "@/photo-engine/detect.mjs";

// A 600x400 scene: a grey "car" block with a soft contact shadow. The result replaces the background with a new floor
// but keeps the original pixels under the car (as the background remover does). Variant B also keeps a yellow and
// black wheel stop lying in that shadow, which must be found; variant A (shadow only) must stay clean.
async function scene(withStop: boolean) {
  const W = 600, H = 400, o = Buffer.alloc(W * H * 3), r = Buffer.alloc(W * H * 3), m = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, car = x >= 150 && x < 450 && y >= 120 && y < 300;
    let c = [150 + ((x * 7 + y * 13) % 40), 140, 130];                  // textured original background
    // soft contact shadow fading into the floor: darkest at the tyres, gone 30 px lower and past the ends
    const fy = y < 300 ? 0 : Math.min(1, (y - 300) / 30), fx = x < 150 ? Math.min(1, (150 - x) / 30) : x >= 450 ? Math.min(1, (x - 449) / 30) : 0;
    const f = 0.35 + 0.65 * Math.max(fy, fx), shadowBand = y >= 290 && f < 0.97;
    if (shadowBand) c = c.map((v) => Math.round(v * f));
    if (withStop && x >= 160 && x < 200 && y >= 298 && y < 318) c = ((x >> 3) & 1) ? [230, 200, 20] : [20, 20, 20];
    if (car) { c = [90, 95, 100]; m[i] = 255; }
    o.set(c, i * 3);
    r.set(car || shadowBand ? c : [200, 200, 205], i * 3);             // new plain floor elsewhere
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "go-"));
  const raw = (b: Buffer, ch: 1 | 3) => sharp(b, { raw: { width: W, height: H, channels: ch } }).png();
  await raw(o, 3).toFile(path.join(dir, "o.png")); await raw(r, 3).toFile(path.join(dir, "r.png")); await raw(m, 1).toFile(path.join(dir, "m.png"));
  return keptObjects({ originalPath: path.join(dir, "o.png"), resultPath: path.join(dir, "r.png"), vehicleMaskPath: path.join(dir, "m.png") });
}

describe("objects beneath the vehicle (kept with the contact shadow)", () => {
  it("finds a wheel stop lying in the kept shadow and leaves a plain shadow alone", async () => {
    const clean = await scene(false), stop = await scene(true);
    expect(clean.objects.filter((o: { ground?: boolean }) => o.ground)).toHaveLength(0);
    const g = stop.objects.filter((o: { ground?: boolean }) => o.ground);
    expect(g.length).toBeGreaterThan(0);
    expect(g[0].where).toMatch(/beneath or beside/);
  });
});
