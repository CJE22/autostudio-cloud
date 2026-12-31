// equivalence + speed: background check with and without skipping vehicle-covered tiles, on real Stage 3a results
import fs from "node:fs";
import { backgroundCheck } from "./src/photo-engine/detect.mjs";
const R = "/mnt/user-data/uploads/Documents/AutoStudioCloud/data/storage/";
const C = JSON.parse(fs.readFileSync("/home/claude/s3a/cands.json", "utf8"));
const RF = "/home/claude/rfseg/rfdetr-seg-medium-432.onnx";
const pick = C.filter(([, , pid, p]) => fs.existsSync(R + p.split("storage\\")[1].replace(/\\/g, "/"))).filter((_, i) => i % 3 === 0).slice(0, Number(process.argv[2] ?? 16));
let ta = 0, tb = 0, same = 0, diff = [];
for (const [k, arm, pid, p] of pick) {
  const f = R + p.split("storage\\")[1].replace(/\\/g, "/"), mask = `/home/claude/s3a/masks/${pid}.png`;
  let t = Date.now(); const a = await backgroundCheck({ resultPath: f, vehicleMaskPath: mask, modelPath: RF, tiles: [6, 4], threshold: 0.3, augment: true }); ta += Date.now() - t;
  t = Date.now(); const b = await backgroundCheck({ resultPath: f, vehicleMaskPath: mask, modelPath: RF, tiles: [6, 4], threshold: 0.3, augment: true, skipCovered: true }); tb += Date.now() - t;
  const ka = a.found.filter((x) => x.kind === "vehicle" && x.score >= 0.4).length, kb = b.found.filter((x) => x.kind === "vehicle" && x.score >= 0.4).length;
  const wa = a.found.length, wb = b.found.length;
  if (ka === kb && wa === wb) same++; else diff.push([k, arm, pid.slice(0, 8), ka, kb, wa, wb]);
  console.log(k, arm, pid.slice(0, 8), "skipped", b.skipped, "confident", ka, kb, "all", wa, wb);
}
console.log(JSON.stringify({ n: pick.length, same, diff, secA: (ta / pick.length / 1000).toFixed(1), secB: (tb / pick.length / 1000).toFixed(1) }));
