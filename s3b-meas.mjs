import fs from "node:fs";
import { measureCompatibility } from "./src/photo-engine/compatibility.mjs";
const U = "/mnt/user-data/uploads/Documents/AutoStudioCloud/data/storage/";
const O = JSON.parse(fs.readFileSync("/home/claude/s3a/orig.json", "utf8"));
const G = JSON.parse(fs.readFileSync("/tmp/gals.json", "utf8"));
const out = {};
for (const g of G) for (const [id, name] of g.photos) {
  const m = `/home/claude/s3a/masks/${id}.png`; if (!fs.existsSync(m)) { console.log("no mask", id); continue; }
  const r = await measureCompatibility({ originalPath: U + O[id], vehicleMaskPath: m });
  out[id] = r; console.log(g.vehicle.slice(0, 14).padEnd(15), name.slice(0, 18).padEnd(19), r.highlights?.pattern?.slice(0, 22), JSON.stringify(r.highlights?.stats ?? {}).slice(0, 90), "paint", r.paint?.name, r.paint?.lightness?.toFixed?.(2));
}
fs.writeFileSync("/home/claude/s3a/meas.json", JSON.stringify(out));
