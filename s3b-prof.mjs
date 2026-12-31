import { backgroundCheck, keptForeground, backgroundStats } from "./src/photo-engine/detect.mjs";
const R = "/mnt/user-data/uploads/Documents/AutoStudioCloud/data/storage/";
const items = [["results/2fd28ef6-2901-4a37-9b2e-f7ada53c95d8/scene-s3a-avante-auto-hero/result.jpg", "2fd28ef6-2901-4a37-9b2e-f7ada53c95d8", "originals"], ["results/266d3d85-fe52-4858-a308-f1a291976320/scene-s3a-bronco-auto-hero/result.jpg", "266d3d85-fe52-4858-a308-f1a291976320"]];
import fs from "node:fs"; const O = JSON.parse(fs.readFileSync("/home/claude/s3a/orig.json", "utf8"));
const RF = "/home/claude/rfseg/rfdetr-seg-medium-432.onnx";
for (const [res, id] of items) {
  const mask = `/home/claude/s3a/masks/${id}.png`;
  let t = Date.now(); const a = await backgroundCheck({ resultPath: R + res, vehicleMaskPath: mask, modelPath: RF, tiles: [6, 4], threshold: 0.3, augment: true }); const tb = Date.now() - t;
  t = Date.now(); const k = await keptForeground({ originalPath: R + O[id], resultPath: R + res, vehicleMaskPath: mask }); const tk = Date.now() - t;
  t = Date.now(); await backgroundStats({ resultPath: R + res, vehicleMaskPath: mask }); const ts = Date.now() - t;
  console.log(id.slice(0, 8), "bgcheck", tb, "regions", a.regions, "kept", tk, "stats", ts, "found", a.found.length);
}
