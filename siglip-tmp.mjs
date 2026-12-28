import fs from "node:fs";
import * as S from "/home/claude/autostudio-cloud/src/photo-engine/siglip.mjs";
const tf = await import("@huggingface/transformers");
tf.env.localModelPath = "/home/claude/siglip-local/"; tf.env.allowLocalModels = true; tf.env.allowRemoteModels = false;
const repo = "Xenova/siglip-base-patch16-224"; const opts = { dtype: "q8", session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 } };
const processor = await tf.AutoProcessor.from_pretrained(repo);
const vision = await tf.SiglipVisionModel.from_pretrained(repo, opts);
const tokenizer = await tf.AutoTokenizer.from_pretrained(repo);
const textModel = await tf.SiglipTextModel.from_pretrained(repo, opts);
const sharp = (await import("sharp")).default;
// condition prompts (several descriptions per class; averaged)
S.PROMPTS && Object.keys(S.PROMPTS).forEach((k) => delete S.PROMPTS[k]);
Object.assign(S.PROMPTS, {
  indoor: ["a car on display inside a shopping mall", "a car inside a showroom", "a car parked in an indoor parking garage", "a photo taken indoors under artificial light"],
  outdoor: ["a car parked outside on a street", "a car in an outdoor parking lot", "a photo taken outdoors in daylight", "a car outside with sky and trees"],
  sunny: ["a car in bright direct sunlight with hard shadows", "a sunny day with strong sunlight and dark shadows", "harsh midday sun on a parked car"],
  overcast: ["a car on a cloudy overcast day with soft light", "a grey overcast sky and soft shadows", "diffuse daylight on a cloudy day"],
  spotlights: ["a car under many small ceiling spotlights", "a mall ceiling with many round downlights", "dozens of small bright lights reflected on a car's paint"],
  tubes: ["a car under long fluorescent tube lights", "linear LED strip lights on the ceiling", "long straight light reflections on a car"],
  softbox: ["a car lit by large soft light panels", "a bright evenly lit room with diffuse light", "soft even studio lighting on a car"],
  trees: ["trees and green leaves reflected on a car", "a car parked near trees and greenery", "a car in front of bushes and trees"],
});
const T = {};
for (const [type, list] of Object.entries(S.PROMPTS)) { const inputs = tokenizer(list, { padding: "max_length", truncation: true }); const { pooler_output } = await textModel(inputs);
  const d = pooler_output.dims[1], data = pooler_output.data, avg = new Float32Array(d);
  for (let r = 0; r < list.length; r++) { const v = S.normalize(data.slice(r * d, (r + 1) * d)); for (let k = 0; k < d; k++) avg[k] += v[k] / list.length; }
  T[type] = Array.from(S.normalize(avg)); }
const sample = JSON.parse(fs.readFileSync("/home/claude/cond/sample.json", "utf8"));
const out = {};
for (const p of sample) {
  const { data, info } = await sharp(`/home/claude/cond/small/${p.id}.jpg`).resize(512, 512, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { pooler_output } = await vision(await processor(new tf.RawImage(new Uint8ClampedArray(data), info.width, info.height, 3)));
  const v = Array.from(S.normalize(pooler_output.data));
  const sim = {}; for (const [k, t] of Object.entries(T)) { let s = 0; for (let i = 0; i < t.length; i++) s += t[i] * v[i]; sim[k] = s; }
  out[p.id] = { sim, emb: Array.from(v) };
}
fs.writeFileSync("/home/claude/cond/siglip.json", JSON.stringify(out));
console.log("done", Object.keys(out).length);
