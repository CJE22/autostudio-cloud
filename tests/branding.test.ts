// Branding: local only, logo never redrawn, vehicle never covered.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-brand-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;
import { brandedCopy, saveLogo, logoPath, vehicleBox } from "@/lib/photo/brand";

const BG = "#ececec";
let photo: Buffer; let logo: string;
// a "vehicle" (dark block) on a flat light grey studio, 1600x1200; vehicle from x 300-1300, y 500-1000
beforeAll(async () => {
  photo = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: BG } })
    .composite([{ input: await sharp({ create: { width: 1000, height: 500, channels: 3, background: "#203040" } }).png().toBuffer(), left: 300, top: 500 }]).jpeg({ quality: 95 }).toBuffer();
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120"><rect width="400" height="120" fill="#e11d48"/></svg>');
  await saveLogo("c1", svg, "logo.svg"); logo = logoPath("c1");
});
const region = async (buf: Buffer, left: number, top: number, w: number, h: number) =>
  (await sharp(buf).extract({ left, top, width: w, height: h }).raw().toBuffer());
const same = (a: Buffer, b: Buffer) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m < 12; };

describe("branding", () => {
  it("finds the vehicle on the flat studio colour", async () => {
    const b = (await vehicleBox(photo, BG, 1600, 1200))!;
    expect(b.x0).toBeLessThanOrEqual(304); expect(b.x1).toBeGreaterThanOrEqual(1296); expect(b.y0).toBeLessThanOrEqual(504); expect(b.y1).toBeGreaterThanOrEqual(996);
  });
  it("wall logo goes above the vehicle and leaves the vehicle untouched", async () => {
    const out = await brandedCopy(photo, { style: "wall", position: "center", size: 25, opacity: 100 }, logo, BG);
    expect(out.applied).toBe(true);
    expect(same(await region(out.buf, 300, 500, 1000, 500), await region(photo, 300, 500, 1000, 500))).toBe(true);
    expect(same(await region(out.buf, 600, 50, 400, 300), await region(photo, 600, 50, 400, 300))).toBe(false); // logo is on the wall
  });
  it("corner logo that would touch the vehicle is made smaller or left off, never placed on it", async () => {
    const tight = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: BG } })
      .composite([{ input: await sharp({ create: { width: 1560, height: 1160, channels: 3, background: "#203040" } }).png().toBuffer(), left: 20, top: 20 }]).jpeg().toBuffer();
    const out = await brandedCopy(tight, { style: "corner", position: "tr", size: 30, opacity: 100 }, logo, BG);
    expect(out.applied).toBe(false); expect(out.note).toMatch(/left off/);
  });
  it("banner and frame add space instead of covering the photo; interiors never get an overlay logo", async () => {
    for (const style of ["banner", "frame"] as const) {
      const out = await brandedCopy(photo, { style, primary: "#1d4ed8", phone: "(555) 555-0123" }, logo, null);
      const m = await sharp(out.buf).metadata();
      expect(m.height!).toBeGreaterThan(1200); expect(out.applied).toBe(true);
    }
    const inter = await brandedCopy(photo, { style: "wall" }, logo, null);
    expect(inter.applied).toBe(false);
  });
  it("keeps the dealer's logo file as supplied and refuses other formats", async () => {
    expect(fs.existsSync(path.join(TMP, "storage", "branding", "c1", "logo-original.svg"))).toBe(true);
    await expect(saveLogo("c1", Buffer.from("x"), "logo.gif")).rejects.toThrow(/PNG, SVG or JPEG/);
  });
});
