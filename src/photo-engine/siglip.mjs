// Optional local photo-type recognition with Google SigLIP base (Apache-2.0), run entirely on this computer.
//
// Model: google/siglip-base-patch16-224, ONNX conversion Xenova/siglip-base-patch16-224 pinned to commit
// 4649052661e53c7000355844105f8a1792088239 (8-bit "quantized" files: vision 99.5 MB, text 111.5 MB). Downloaded once
// from huggingface.co into data/models; after that nothing is sent anywhere. Photos never leave the computer.
//
// Two ways of naming a photo's type from its image embedding:
//  - zero-shot: compare with text descriptions of each type (works on day one);
//  - examples: compare with photos whose type YOU confirmed (gets better as you confirm more photos).
// The pure functions at the bottom are unit tested; the model functions need the downloaded files.

export const SIGLIP = {
  name: "siglip-base-patch16-224",
  repo: "Xenova/siglip-base-patch16-224",
  revision: "4649052661e53c7000355844105f8a1792088239",
  dtype: "q8",
  files: { vision: 99499129, text: 111475220 },
};

/** Several descriptions per type; their embeddings are averaged. */
export const PROMPTS = {
  exterior: ["a photo of the outside of a car", "a car parked in a showroom, seen from outside", "the exterior of an SUV from the front, side or rear", "a full view of a car's body and wheels"],
  mixed: ["a car seen from outside with its doors open showing the interior", "an SUV seen from behind with the tailgate open showing the trunk", "a car with the hood open seen from the front", "the interior of a car seen through its open door from outside"],
  dashboard: ["a photo of a car dashboard and windshield from inside", "the cockpit of a car with steering wheel and dashboard", "inside a car looking forward through the windshield"],
  seats_front: ["the front seats of a car", "a car's driver seat and passenger seat", "a headrest of a car seat"],
  seats_rear: ["the rear seats of a car", "the back seat row of a car", "the second row seats inside a car"],
  steering_console: ["a close photo of a car steering wheel", "the centre console and gear shifter of a car", "the gear lever between the front seats"],
  instrument_cluster: ["a car instrument cluster with speedometer", "a car odometer and gauges", "a digital driver display behind the steering wheel"],
  infotainment: ["a car infotainment touch screen", "a navigation screen in a car dashboard", "a car radio and media display"],
  door_panel: ["the inside panel of a car door", "a car door trim with window switches", "an open car door seen from the side showing the inner door"],
  cargo: ["the open trunk of a car", "the cargo area of an SUV with the tailgate open", "a car boot with luggage space"],
  sunroof: ["a car sunroof seen from inside", "a panoramic glass roof of a car", "looking up at a car roof with a sunroof"],
  engine: ["a car engine bay under the open hood", "the engine compartment of a car", "an engine under the bonnet"],
  detail: ["a close-up of a car wheel and tyre", "a close-up of a car badge or headlight", "a close-up detail of a car's paint or trim", "a car key"],
  interior_other: ["the interior of a car", "the inside of a car cabin", "a car roof lining and interior lights"],
};

/** Scene of the photo (indoor or outdoor), measured 28 Dec 2026: 47 of 47 library photos right. */
export const SCENE_PROMPTS = {
  // revision 2 (30 Dec 2026): Stage 3a read outdoor dealership forecourts as indoor (glass showroom fronts, canopies)
  indoor: ["a car on display inside a shopping mall", "a car inside a showroom", "a car parked in an indoor parking garage", "a photo taken indoors under artificial light",
    "a car under a ceiling with lights, inside a building"],
  outdoor: ["a car parked outside on a street", "a car in an outdoor parking lot", "a photo taken outdoors in daylight", "a car outside with sky and trees",
    "a car parked outside in front of a car dealership building with glass windows", "a car on an outdoor dealership forecourt in sunshine, with shadows on the ground"],
};

let state = null;

/** Loads the models (downloads them once when allowed). Returns timings. */
export async function load({ cacheDir, allowDownload, threads }) {
  if (state) return { cached: true };
  const t0 = Date.now();
  const tf = await import("@huggingface/transformers");
  tf.env.cacheDir = cacheDir;
  tf.env.allowLocalModels = false;
  tf.env.allowRemoteModels = !!allowDownload;
  const opts = { revision: SIGLIP.revision, dtype: SIGLIP.dtype, session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 } };
  const processor = await tf.AutoProcessor.from_pretrained(SIGLIP.repo, { revision: SIGLIP.revision });
  const vision = await tf.SiglipVisionModel.from_pretrained(SIGLIP.repo, opts);
  state = { tf, processor, vision, cacheDir, opts };
  return { cached: false, ms: Date.now() - t0 };
}

/** Text embeddings of the prompts, averaged per type (computed once, then the text model is released). */
export async function promptEmbeddings(set = "types") {
  const SET = set === "scene" ? SCENE_PROMPTS : PROMPTS;
  const { tf, opts } = state;
  const tokenizer = await tf.AutoTokenizer.from_pretrained(SIGLIP.repo, { revision: SIGLIP.revision });
  const text = await tf.SiglipTextModel.from_pretrained(SIGLIP.repo, opts);
  const out = {};
  for (const [type, list] of Object.entries(SET)) {
    const inputs = tokenizer(list, { padding: "max_length", truncation: true });
    const { pooler_output } = await text(inputs);
    const d = pooler_output.dims[1], data = pooler_output.data, avg = new Float32Array(d);
    for (let r = 0; r < list.length; r++) { const v = normalize(data.slice(r * d, (r + 1) * d)); for (let k = 0; k < d; k++) avg[k] += v[k] / list.length; }
    out[type] = Array.from(normalize(avg));
  }
  await text.dispose?.();
  return out;
}

/** Image embedding (unit length) of one photo file. */
export async function embed(path) {
  const { tf, processor, vision } = state;
  // decode with sharp ourselves: tolerant of slightly damaged JPEGs (some camera files carry extra bytes) and EXIF rotation
  const sharp = (await import("sharp")).default;
  const { data, info } = await sharp(path, { failOn: "none" }).rotate().resize(512, 512, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const image = new tf.RawImage(new Uint8ClampedArray(data), info.width, info.height, 3);
  const inputs = await processor(image);
  const { pooler_output } = await vision(inputs);
  return Array.from(normalize(pooler_output.data));
}

export async function unload() { if (state) { await state.vision.dispose?.(); state = null; } }

// ---------------------------------------------------------------------------------------------------------------
// pure functions (tested)

export function normalize(v) {
  let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1; const o = new Float32Array(v.length); for (let i = 0; i < v.length; i++) o[i] = v[i] / s; return o;
}
export function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

/** Zero-shot: softmax over cosine similarity with each type's prompt embedding. */
export function zeroShot(emb, prompts, temperature = 100) {
  const types = Object.keys(prompts), sims = types.map((t) => dot(emb, prompts[t]) * temperature);
  const mx = Math.max(...sims), ex = sims.map((s) => Math.exp(s - mx)), sum = ex.reduce((a, b) => a + b, 0);
  const probs = Object.fromEntries(types.map((t, i) => [t, ex[i] / sum]));
  const best = types[sims.indexOf(Math.max(...sims))];
  return { type: best, confidence: probs[best], probs };
}

/** Examples: weighted vote of the k most similar confirmed photos (excluding the same photo and, optionally, photos of
 *  the same vehicle, to measure how it does on vehicles it has never seen). */
export function nearest(emb, examples, { k = 7, exclude = null, excludeGroup = null } = {}) {
  const scored = [];
  for (const e of examples) {
    if (e.id === exclude || (excludeGroup && e.group === excludeGroup)) continue;
    scored.push({ type: e.type, s: dot(emb, e.emb) });
  }
  scored.sort((a, b) => b.s - a.s);
  const top = scored.slice(0, k), votes = {};
  let total = 0;
  for (const t of top) { const w = Math.exp((t.s - (top[0]?.s ?? 0)) * 30); votes[t.type] = (votes[t.type] ?? 0) + w; total += w; }
  const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  return best ? { type: best[0], confidence: best[1] / total, top: top[0]?.s ?? 0, votes } : null;
}

/** Combined suggestion. Agreement of both methods is required for a high confidence. */
export function combine(zs, nn) {
  if (!nn) return { type: zs.type, confidence: Math.min(zs.confidence, 0.7), source: "zero-shot" };
  if (zs.type === nn.type) return { type: zs.type, confidence: Math.min(0.97, Math.max(zs.confidence, nn.confidence)), source: "both agree" };
  return nn.confidence >= zs.confidence ? { type: nn.type, confidence: Math.min(nn.confidence, 0.6), source: "examples (zero-shot disagrees)" }
    : { type: zs.type, confidence: Math.min(zs.confidence, 0.6), source: "zero-shot (examples disagree)" };
}
