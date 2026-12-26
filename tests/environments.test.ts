// Signature environments: fixed templates, vehicle pixels composited unchanged, plates required for scene environments.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-env-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;
import { composeEnvironment, placeCutout } from "@/lib/photo/env-compose";
import { ENVIRONMENTS, platePath } from "@/lib/photo/environments";

let padded: string;
beforeAll(async () => {
  // a padded cutout: transparent canvas with an opaque "vehicle" (patterned so changes would show)
  const car = await sharp({ create: { width: 800, height: 400, channels: 4, background: { r: 180, g: 30, b: 40, alpha: 1 } } })
    .composite([{ input: await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 20, g: 200, b: 90, alpha: 1 } } }).png().toBuffer(), left: 300, top: 150 }]).png().toBuffer();
  padded = path.join(TMP, "pad.png");
  await sharp({ create: { width: 1400, height: 1000, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: car, left: 300, top: 300 }]).png().toFile(padded);
});

describe("signature environments", () => {
  it("six templates: three drawn studios and three scene plates", () => {
    expect(ENVIRONMENTS.map((e) => e.name)).toEqual(["Classic Gray Studio", "Premium White Booth", "Luxury Charcoal", "Traditional Showroom", "Professional Outdoor Lot", "Natural Landscape"]);
    expect(ENVIRONMENTS.filter((e) => e.kind === "studio")).toHaveLength(3);
  });
  it("places the vehicle unchanged into each studio, at the same position in all of them", async () => {
    const place = await placeCutout(padded, 3000);
    const ref = await sharp(place.scaled).extract({ left: Math.round((place.box.x0 - place.left) + 40), top: Math.round((place.box.y0 - place.top) + 40), width: 50, height: 50 }).removeAlpha().raw().toBuffer();
    for (const key of ["env:classic-gray", "env:premium-white", "env:luxury-charcoal"]) {
      const r = await composeEnvironment(padded, 3000, key);
      expect(r.box).toEqual(place.box);
      const got = await sharp(r.buf).extract({ left: r.box.x0 + 40, top: r.box.y0 + 40, width: 50, height: 50 }).raw().toBuffer();
      let m = 0; for (let i = 0; i < got.length; i++) m = Math.max(m, Math.abs(got[i] - ref[i]));
      expect(m).toBeLessThan(10);                                 // JPEG rounding only
    }
  });
  it("scene environments need their generated empty scene first, then use it", async () => {
    await expect(composeEnvironment(padded, 3000, "env:showroom")).rejects.toThrow(/not been generated/);
    fs.mkdirSync(path.dirname(platePath("env:showroom")), { recursive: true });
    await sharp({ create: { width: 1365, height: 1024, channels: 3, background: "#d8cfc2" } }).png().toFile(platePath("env:showroom"));
    const r = await composeEnvironment(padded, 3000, "env:showroom");
    expect(r.size.W).toBe(2400);
  });
});
