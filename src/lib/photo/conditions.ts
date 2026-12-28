// Photography conditions of an original photo, measured locally (no paid API, nothing leaves the computer).
//
// What was measured (28 Dec 2026, 47 hand-labelled library photos):
//  - indoor vs outdoor: SigLIP zero-shot with the SCENE prompts was right on 47 of 47 (the old measurements: 43 of 47).
//  - sun vs overcast: no reflection, shadow or glint measure separated them (all near chance). The vehicle's own
//    reflections mix sky, buildings and chrome, and many lot photos are taken in hazy or partly sunny light, so even a
//    person's label is uncertain. Two scene measures did carry signal: how saturated the background is, and how much
//    of the upper background is flat grey/white sky. Used cautiously (deciding only when both agree, otherwise
//    "uncertain"), they decided 12 of 17 outdoor photos and were right on 11; the thresholds were set on those same
//    17 photos, so this is not yet a validated accuracy. "Uncertain" never picks a weather: you choose by eye.
import fs from "node:fs";
import sharp from "sharp";

export type OutdoorLight = { light: "sun" | "overcast" | "uncertain"; reason: string; bgSaturation: number; greySky: number };

/** Pure decision from the two scene measures (0..1). */
export function outdoorLight(bgSaturation: number, greySky: number): OutdoorLight {
  const base = { bgSaturation: +bgSaturation.toFixed(3), greySky: +greySky.toFixed(3) };
  if (bgSaturation >= 0.19 && greySky < 0.12) return { light: "sun", reason: "saturated colours and little grey sky", ...base };
  if (greySky >= 0.3 || bgSaturation <= 0.13) return { light: "overcast", reason: greySky >= 0.3 ? "large flat grey or white sky" : "muted, low-saturation scene", ...base };
  return { light: "uncertain", reason: "the measures disagree or sit in the middle (often hazy or partly sunny): choose the weather by eye", ...base };
}

/** Measures background saturation and grey-sky share. `maskFile` is the vehicle outline (white = vehicle); without
 *  one, the centre of the frame is treated as the vehicle. Works on a 1600-px copy. */
export async function measureOutdoorLight(file: string, maskFile: string | null): Promise<OutdoorLight> {
  const { data, info } = await sharp(file, { failOn: "none" }).rotate().resize(1600, 1600, { fit: "inside" }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  let vehicle: Uint8Array;
  if (maskFile && fs.existsSync(maskFile)) {
    vehicle = new Uint8Array(await sharp(maskFile).resize(W, H, { fit: "fill" }).greyscale().blur(6).threshold(20).raw().toBuffer());
  } else {
    vehicle = new Uint8Array(W * H);
    for (let y = Math.floor(H * 0.3); y < Math.floor(H * 0.95); y++) for (let x = Math.floor(W * 0.2); x < Math.floor(W * 0.8); x++) vehicle[y * W + x] = 255;
  }
  let satSum = 0, bgN = 0, topN = 0, grey = 0;
  const topLimit = Math.floor(H * 0.35);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (vehicle[i] > 127) continue;
    const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const s = mx ? (mx - mn) / mx : 0;   // HSV saturation, as OpenCV computes it
    satSum += s; bgN++;
    if (y < topLimit) { topN++; if (s * 255 < 25 && mx > 170) grey++; }
  }
  return outdoorLight(bgN ? satSum / bgN : 0, topN ? grey / topN : 0);
}
