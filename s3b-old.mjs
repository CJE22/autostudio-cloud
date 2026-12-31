import fs from "node:fs";
import { measureCompatibility, recommend } from "./src/photo-engine/compatibility.mjs";
const { COLLECTIONS } = await import("./src/lib/photo/collections.ts");
const lst = JSON.parse(fs.readFileSync("/home/claude/s3a/indep_list.json", "utf8"));
for (const it of lst) {
  const m = await measureCompatibility({ originalPath: it.file, vehicleMaskPath: it.mask });
  const r = recommend(m, "indoor", COLLECTIONS.filter((c) => SCENE(c)));
  console.log(it.label.padEnd(26), "old:", `${r.best.collection}/${r.best.variant}`, r.best.score, m.highlights.pattern.slice(0, 20));
}
function SCENE(c) { return ["showroom", "charcoal", "gray-studio", "white-booth"].includes(c.key); }
