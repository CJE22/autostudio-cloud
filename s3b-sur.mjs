import fs from "node:fs"; import sharp from "sharp";
import { measureSurroundings } from "./src/photo-engine/compatibility.mjs";
import { growMask } from "./src/photo-engine/detect.mjs";
const U = "/mnt/user-data/uploads/Documents/AutoStudioCloud/data/storage/";
const O = JSON.parse(fs.readFileSync("/home/claude/s3a/orig.json", "utf8")), G = JSON.parse(fs.readFileSync("/tmp/gals.json", "utf8"));
const list = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], "utf8")) : G.flatMap((g) => g.photos.map(([id, n]) => ({ id, label: g.vehicle.slice(0, 14), file: U + O[id], mask: `/home/claude/s3a/masks/${id}.png` })));
const out = {};
for (const it of list) {
  const { data, info } = await sharp(it.file, { failOn: "none" }).rotate().resize(1200, 1200, { fit: "inside" }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const mk = await sharp(it.mask).resize(W, H, { fit: "fill" }).greyscale().extractChannel(0).raw().toBuffer(); for (let i = 0; i < mk.length; i++) mk[i] = mk[i] > 127 ? 255 : 0;
  const s = measureSurroundings(data, W, H, await growMask(mk, W, H, 6, 8)); out[it.id] = s;
  console.log(String(it.label).padEnd(15), JSON.stringify(s));
}
fs.writeFileSync(process.argv[3] ?? "/home/claude/s3a/sur.json", JSON.stringify(out));
