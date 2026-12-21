// $0, local: re-runs the interior engine on every photo in fixtures/interior-baseline.json and reports what changed.
// Usage: node scripts/regression-interior.mjs <storage folder>   (e.g. data/storage)
import fs from "node:fs";
import path from "node:path";
const root = process.argv[2] ?? "data/storage";
const { loadRgb, loadMask } = await import("../src/photo-engine/engine.mjs");
const I = await import("../src/photo-engine/interior.mjs");
const base = JSON.parse(fs.readFileSync(new URL("../fixtures/interior-baseline.json", import.meta.url), "utf8"));
const studio = { wall: [206, 207, 208], wallTop: [218, 219, 220], floorNear: [198, 199, 201], floorFar: [172, 173, 175], cove: 0.025, grain: 1.0, pool: 0.04, shadow: 0.8, horizonAbove: 0.62, texture: { wall: 6, floor: 3, scale: 0.02 } };
let changed = 0, missing = 0;
for (const p of base.photos) {
  const f = (x) => path.join(root, x);
  if (![p.original, p.primary, p.secondary].every((x) => fs.existsSync(f(x)))) { missing++; continue; }
  const img = await loadRgb(f(p.original));
  const r = I.processInterior(img, { primary: (await loadMask(f(p.primary), img.w, img.h)).alpha, secondary: (await loadMask(f(p.secondary), img.w, img.h)).alpha }, p.type, studio, {});
  const now = { verdict: r.report.verdict, outsideShare: r.report.outsideShare };
  if (now.verdict !== p.expect.verdict || Math.abs(now.outsideShare - p.expect.outsideShare) > 0.0005) {
    changed++; console.log(`CHANGED ${p.code} [${p.set}] ${JSON.stringify(p.expect)} -> ${JSON.stringify(now)} [${r.report.flags.join(",")}]`);
  }
}
console.log(`${base.photos.length} photos, ${changed} changed, ${missing} missing files. Engine ${I.INTERIOR_ENGINE}; baseline ${base.engine}.`);
console.log("Every change must be looked at: a change on a 'validation' photo or on a previously good photo is a regression until shown otherwise.");
