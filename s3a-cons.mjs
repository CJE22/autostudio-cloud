// Stage 3a gallery consistency (floor/wall colour spread) per gallery and arm, from staged results
import fs from "node:fs";
import { backgroundStats, galleryConsistency } from "./src/photo-engine/detect.mjs";
import { independentOutline } from "./src/photo-engine/independent.mjs";
const U = "/mnt/user-data/uploads/Documents/AutoStudioCloud/data/storage/";
const C = JSON.parse(fs.readFileSync("/home/claude/s3a/cands.json", "utf8")), O = JSON.parse(fs.readFileSync("/home/claude/s3a/orig.json", "utf8"));
const RF = "/home/claude/rfseg/rfdetr-seg-medium-432.onnx";
fs.mkdirSync("/home/claude/s3a/masks", { recursive: true });
const groups = {};
for (const [k, arm, pid, p] of C) { const f = U + p.split("storage\\")[1].replace(/\\/g, "/"); if (!fs.existsSync(f)) continue; (groups[`${k}/${arm}`] ??= []).push({ pid, f }); }
const out = {};
for (const [g, items] of Object.entries(groups)) {
  const stats = [];
  for (const it of items) {
    const m = `/home/claude/s3a/masks/${it.pid}.png`;
    if (!fs.existsSync(m)) await independentOutline({ originalPath: U + O[it.pid], modelPath: RF, outPath: m, model: "rfdetr-seg-medium" });
    stats.push({ photoId: it.pid, ...(await backgroundStats({ resultPath: it.f, vehicleMaskPath: m })) });
  }
  out[g] = { n: items.length, consistency: galleryConsistency(stats), stats };
  console.log(g, items.length, JSON.stringify(out[g].consistency).slice(0, 200));
}
fs.writeFileSync("/home/claude/s3a/consistency.json", JSON.stringify(out, null, 1));
