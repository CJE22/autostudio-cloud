// Independent second outline (local, $0): ISNet general-use (ONNX) run on this PC. It is NEVER used to cut a vehicle:
// tests showed it misses genuine parts (raised tailgates, lower bumpers) on some photos. It is used only to find
// places where Photoroom's outline and an independent model disagree (another vehicle attached, an obstruction, a
// part left out), which sends the photo to a person. See docs/flaw-log.md (50).
import fs from "node:fs";
import os from "node:os";
import sharp from "sharp";

const SIZE = 1024;
let cached = null; // { path, session }

async function session(modelPath) {
  if (cached?.path === modelPath) return cached.session;
  const ort = await import("onnxruntime-node");
  const s = await ort.InferenceSession.create(modelPath, { executionProviders: ["cpu"], intraOpNumThreads: 2, enableCpuMemArena: false, enableMemPattern: false });
  cached = { path: modelPath, session: s, ort };
  return s;
}

// Per-model input/output conventions. ISNet: x/255-0.5, min-max output. BiRefNet: ImageNet mean/std, sigmoid of the
// last output (logits).
const SPECS = {
  "isnet-general-use": { norm: (v, c) => v / 255 - 0.5, out: "minmax", pick: "first" },
  "birefnet-general-lite": { norm: (v, c) => (v / 255 - [0.485, 0.456, 0.406][c]) / [0.229, 0.224, 0.225][c], out: "sigmoid", pick: "last" },
  "birefnet-general": { norm: (v, c) => (v / 255 - [0.485, 0.456, 0.406][c]) / [0.229, 0.224, 0.225][c], out: "sigmoid", pick: "last" },
};

/** Runs an independent salient-object model on the original and writes an 8-bit mask (white = object) at the original's size. */
export async function independentOutline({ originalPath, modelPath, outPath, model = "isnet-general-use" }) {
  const spec = SPECS[model] ?? SPECS["isnet-general-use"];
  // BiRefNet needs several GB of native memory (outside Node's own limit). Refuse rather than risk the app process.
  const needGb = model.startsWith("birefnet") ? (model === "birefnet-general" ? 8 : 3.5) : 1;
  if (cached?.path !== modelPath && os.freemem() / 1e9 < needGb) throw new Error(`Not enough free memory for ${model} (${(os.freemem() / 1e9).toFixed(1)} GB free, ${needGb} GB needed): nothing was checked.`);
  const t0 = Date.now();
  if (!fs.existsSync(modelPath)) throw new Error(`Independent outline model not found: ${modelPath}`);
  const meta = await sharp(originalPath, { failOn: "none" }).rotate().metadata();
  const w = meta.autoOrient?.width ?? meta.width, h = meta.autoOrient?.height ?? meta.height;
  const { data } = await sharp(originalPath, { failOn: "none" }).rotate().resize(SIZE, SIZE, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const x = new Float32Array(3 * SIZE * SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) for (let c = 0; c < 3; c++) x[c * SIZE * SIZE + i] = spec.norm(data[i * 3 + c], c);
  const s = await session(modelPath);
  const out = await s.run({ [s.inputNames[0]]: new cached.ort.Tensor("float32", x, [1, 3, SIZE, SIZE]) });
  const y = out[spec.pick === "last" ? s.outputNames[s.outputNames.length - 1] : s.outputNames[0]].data;
  if (spec.out === "sigmoid") {
    const m = Buffer.alloc(SIZE * SIZE); for (let i = 0; i < m.length; i++) m[i] = Math.round(255 / (1 + Math.exp(-y[i])));
    await sharp(m, { raw: { width: SIZE, height: SIZE, channels: 1 } }).resize(w, h, { fit: "fill", kernel: "linear" }).png().toFile(outPath);
    return { ms: Date.now() - t0, w, h };
  }
  let mn = Infinity, mx = -Infinity; for (const v of y) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const m = Buffer.alloc(SIZE * SIZE); for (let i = 0; i < m.length; i++) m[i] = Math.round(((y[i] - mn) / (mx - mn || 1)) * 255);
  await sharp(m, { raw: { width: SIZE, height: SIZE, channels: 1 } }).resize(w, h, { fit: "fill", kernel: "linear" }).png().toFile(outPath);
  return { ms: Date.now() - t0, w, h };
}

function components(bin, w, h) {
  const lab = new Int32Array(w * h).fill(-1), sizes = [];
  const q = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!bin[i] || lab[i] >= 0) continue;
    const id = sizes.length; let head = 0, tail = 0, n = 0; q[tail++] = i; lab[i] = id;
    while (head < tail) { const p = q[head++]; n++; const x = p % w, y = (p / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx; if (bin[k] && lab[k] < 0) { lab[k] = id; q[tail++] = k; } } }
    sizes.push(n);
  }
  return sizes;
}

/** Opening by a small square (removes thin edge slivers where two outlines always differ slightly). */
function open(bin, w, h, r) {
  const er = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let ok = 1;
    for (let dy = -r; dy <= r && ok; dy++) for (let dx = -r; dx <= r; dx++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h || !bin[ny * w + nx]) { ok = 0; break; } }
    er[y * w + x] = ok; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (er[y * w + x])
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < w && ny < h) out[ny * w + nx] = 1; }
  return out;
}

/** Compares the outline used for the photo with the independent one, at a working size (pure; no files).
 *  extraShare: largest area only the used outline keeps (an attached object?), relative to the vehicle;
 *  missingShare: largest area only the independent model keeps (a part left out? an obstruction?). */
export function compareOutlines(used, independent, w, h, { threshold = 0.03 } = {}) {
  const n = w * h, U = new Uint8Array(n), I = new Uint8Array(n);
  let u = 0, inter = 0, uni = 0;
  for (let i = 0; i < n; i++) { U[i] = used[i] >= 128 ? 1 : 0; I[i] = independent[i] >= 128 ? 1 : 0; u += U[i]; if (U[i] && I[i]) inter++; if (U[i] || I[i]) uni++; }
  const r = Math.max(1, Math.round(Math.max(w, h) / 300));
  const extra = new Uint8Array(n), missing = new Uint8Array(n);
  for (let i = 0; i < n; i++) { extra[i] = U[i] && !I[i] ? 1 : 0; missing[i] = I[i] && !U[i] ? 1 : 0; }
  const big = (b) => Math.max(0, ...components(open(b, w, h, r), w, h));
  const extraShare = u ? big(extra) / u : 0, missingShare = u ? big(missing) / u : 0;
  const flags = [];
  if (extraShare >= threshold) flags.push("independent_extra_area");
  if (missingShare >= threshold) flags.push("independent_missing_area");
  return { iou: +(inter / (uni || 1)).toFixed(3), extraShare: +extraShare.toFixed(3), missingShare: +missingShare.toFixed(3), flags };
}

/** Files in: the outline used and the independent outline; compared at 600 px wide. */
export async function crossCheck({ usedPath, independentPath }) {
  const W = 600;
  const load = async (p) => { const im = sharp(p, { failOn: "none" }); const m = await im.metadata();
    const a = m.channels === 4 || m.hasAlpha ? im.extractChannel(3) : im.greyscale();
    return a.resize(W, null, { fit: "fill", kernel: "linear" }).raw().toBuffer({ resolveWithObject: true }); };
  const u = await load(usedPath), i0 = await load(independentPath);
  const h = u.info.height, i = i0.info.height === h ? i0.data : (await sharp(i0.data, { raw: { width: W, height: i0.info.height, channels: 1 } }).resize(W, h, { fit: "fill" }).raw().toBuffer());
  return compareOutlines(u.data, i, W, h);
}
