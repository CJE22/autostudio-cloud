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

// RF-DETR-Seg medium (Roboflow, Apache-2.0), converted to ONNX with scripts/segbench/export.py (432 x 432 input).
// Post-processing mirrors transformers' post_process_instance_segmentation: sigmoid scores over queries x classes in
// descending order, mask logits resized bilinearly, logit > 0, painted without overlap. The subject is the large,
// central vehicle (car, bus, truck), chosen without looking at Photoroom's outline.
const VEHICLE = new Set([3, 6, 8]);
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
async function rfdetrSeg({ originalPath, modelPath, outPath, threshold = 0.35 }) {
  const t0 = Date.now(), S = 432;
  const meta = await sharp(originalPath, { failOn: "none" }).rotate().metadata();
  const w0 = meta.autoOrient?.width ?? meta.width, h0 = meta.autoOrient?.height ?? meta.height;
  const k = Math.min(1, 1600 / Math.max(w0, h0)), W = Math.round(w0 * k), H = Math.round(h0 * k);
  const { data } = await sharp(originalPath, { failOn: "none" }).rotate().resize(S, S, { fit: "fill", kernel: "linear" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const x = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) x[c * S * S + i] = (data[i * 3 + c] / 255 - MEAN[c]) / STD[c];
  const s = await session(modelPath);
  const out = await s.run({ pixel_values: new cached.ort.Tensor("float32", x, [1, 3, S, S]) });
  const lg = out.logits.data, mk = out.pred_masks.data, [, Q, C] = out.logits.dims, M = out.pred_masks.dims[2];
  const cand = [];
  for (let i = 0; i < Q * C; i++) { const p = 1 / (1 + Math.exp(-lg[i])); if (p > threshold) cand.push([i, p]); }
  cand.sort((a, b) => b[1] - a[1]);
  const taken = new Uint8Array(W * H), inst = [];
  const sx = new Float32Array(W), sy = new Float32Array(H);
  for (let X = 0; X < W; X++) sx[X] = Math.min(M - 1, Math.max(0, (X + 0.5) * M / W - 0.5));
  for (let Y = 0; Y < H; Y++) sy[Y] = Math.min(M - 1, Math.max(0, (Y + 0.5) * M / H - 0.5));
  for (const [idx, score] of cand) {
    const q = Math.floor(idx / C), cls = idx % C, base = q * M * M;
    const paint = new Uint8Array(W * H);
    let n = 0, x1 = W, y1 = H, x2 = -1, y2 = -1;
    for (let Y = 0; Y < H; Y++) {
      const fy = sy[Y], yA = Math.floor(fy), yB = Math.min(M - 1, yA + 1), wy = fy - yA;
      for (let X = 0; X < W; X++) {
        const j = Y * W + X; if (taken[j]) continue;
        const fx = sx[X], xA = Math.floor(fx), xB = Math.min(M - 1, xA + 1), wx = fx - xA;
        const v = (mk[base + yA * M + xA] * (1 - wx) + mk[base + yA * M + xB] * wx) * (1 - wy) + (mk[base + yB * M + xA] * (1 - wx) + mk[base + yB * M + xB] * wx) * wy;
        if (v > 0) { taken[j] = 1; n++; paint[j] = 1; if (X < x1) x1 = X; if (X > x2) x2 = X; if (Y < y1) y1 = Y; if (Y > y2) y2 = Y; }
      }
    }
    if (n) inst.push({ cls, score, paint, box: [x1, y1, x2, y2], vehicle: VEHICLE.has(cls) });
  }
  const sc = (d) => { const [a, b, c, e] = d.box; const area = (c - a) * (e - b) / (W * H), cx = ((a + c) / 2 - W / 2) / W, cy = ((b + e) / 2 - H / 2) / H;
    return area * (1 - 1.2 * Math.abs(cx)) * (1 - 0.8 * Math.abs(cy)) * d.score; };
  const main = inst.filter((d) => d.vehicle).sort((a, b) => sc(b) - sc(a))[0];
  const m = Buffer.alloc(W * H), o = Buffer.alloc(W * H);
  for (const d of inst) for (let i = 0; i < m.length; i++) if (d.paint[i]) { if (d === main) m[i] = 255; else o[i] = 255; }
  await sharp(m, { raw: { width: W, height: H, channels: 1 } }).resize(w0, h0, { fit: "fill", kernel: "nearest" }).png().toFile(outPath);
  // everything else the model recognised (other vehicles, people, signs...): used to find foreign objects kept in the outline
  await sharp(o, { raw: { width: W, height: H, channels: 1 } }).resize(w0, h0, { fit: "fill", kernel: "nearest" }).png().toFile(outPath.replace(/\.png$/, "-others.png"));
  return { ms: Date.now() - t0, w: w0, h: h0, vehicles: inst.filter((d) => d.vehicle).length, objects: inst.length, subjectScore: main?.score ?? null, rssMb: Math.round(process.memoryUsage().rss / 1e6) };
}

/** Runs an independent salient-object model on the original and writes an 8-bit mask (white = object) at the original's size. */
export async function independentOutline({ originalPath, modelPath, outPath, model = "isnet-general-use" }) {
  if (model === "rfdetr-seg-medium") return rfdetrSeg({ originalPath, modelPath, outPath });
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
    return { ms: Date.now() - t0, w, h, rssMb: Math.round(process.memoryUsage().rss / 1e6) };
  }
  let mn = Infinity, mx = -Infinity; for (const v of y) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const m = Buffer.alloc(SIZE * SIZE); for (let i = 0; i < m.length; i++) m[i] = Math.round(((y[i] - mn) / (mx - mn || 1)) * 255);
  await sharp(m, { raw: { width: SIZE, height: SIZE, channels: 1 } }).resize(w, h, { fit: "fill", kernel: "linear" }).png().toFile(outPath);
  return { ms: Date.now() - t0, w, h, rssMb: Math.round(process.memoryUsage().rss / 1e6) };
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

function dilate(bin, w, h, r) { const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (bin[y * w + x])
    for (let dy = -r; dy <= r; dy++) { const ny = y + dy; if (ny < 0 || ny >= h) continue; for (let dx = -r; dx <= r; dx++) { const nx = x + dx; if (nx >= 0 && nx < w) out[ny * w + nx] = 1; } }
  return out; }
function erode(bin, w, h, r) { const inv = new Uint8Array(w * h); for (let i = 0; i < inv.length; i++) inv[i] = bin[i] ? 0 : 1;
  const d = dilate(inv, w, h, r); for (let i = 0; i < d.length; i++) d[i] = d[i] ? 0 : 1; return d; }
function largest(bin, w, h) { // largest component with its bounding box
  const lab = new Int32Array(w * h).fill(-1), q = new Int32Array(w * h); let best = { n: 0, box: null };
  for (let i = 0; i < w * h; i++) { if (!bin[i] || lab[i] >= 0) continue;
    let head = 0, tail = 0, n = 0, x1 = w, y1 = h, x2 = 0, y2 = 0; q[tail++] = i; lab[i] = 1;
    while (head < tail) { const p = q[head++]; n++; const x = p % w, y = (p / w) | 0; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      for (const k of [p + 1, p - 1, p + w, p - w]) { if (k < 0 || k >= w * h || (k === p + 1 && x === w - 1) || (k === p - 1 && x === 0)) continue; if (bin[k] && lab[k] < 0) { lab[k] = 1; q[tail++] = k; } } }
    if (n > best.n) best = { n, box: [x1, y1, x2, y2] }; }
  return best; }

/** Region-by-region inspection (pure). A high overall agreement cannot hide a missing part: each region of the vehicle
 *  is judged against its own size. Never changes a mask; every finding is a reason for a person to look.
 *  U: outline used (Photoroom), I: independent subject outline, O: other recognised objects, G: grey original. */
export function regionAudit(U0, I0, O0, G, w, h, { regionShare = 0.006, foreignShare = 0.004 } = {}) {
  const n = w * h, bin = (a) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = a[i] >= 128 ? 1 : 0; return b; };
  const rc = Math.max(2, Math.round(w / 150));
  const U = erode(dilate(bin(U0), w, h, rc), w, h, rc); // fills watermark text and pin-holes, not real gaps
  const I = bin(I0), O = O0 ? bin(O0) : new Uint8Array(n);
  let u = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < n; i++) if (U[i]) { u++; const x = i % w, y = (i / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (!u) return { findings: [{ region: "vehicle", code: "no_outline", severity: "critical", share: 1, box: null }] };
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  // the outer silhouette (holes such as see-through windows filled): a part is "missing" only outside it; glass is judged elsewhere
  const Uf = new Uint8Array(n).fill(1); { const q = new Int32Array(n); let head = 0, tail = 0;
    const seed = (i) => { if (Uf[i] && !U[i]) { Uf[i] = 0; q[tail++] = i; } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); } for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (head < tail) { const p = q[head++], x = p % w; if (x > 0) seed(p - 1); if (x < w - 1) seed(p + 1); if (p >= w) seed(p - w); if (p < n - w) seed(p + w); } }
  const topY = new Int32Array(w).fill(h); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) if (U[y * w + x]) { topY[x] = y; break; }
  // wheels: columns where the outline reaches the ground line
  const low = new Int32Array(w).fill(-1); for (let x = x0; x <= x1; x++) for (let y = y1; y >= y0; y--) if (U[y * w + x]) { low[x] = y; break; }
  const wheelCol = new Uint8Array(w); { let x = x0; while (x <= x1) { if (low[x] >= y1 - 0.03 * bh) { let e = x; while (e + 1 <= x1 && low[e + 1] >= y1 - 0.03 * bh) e++;
    for (let k = Math.max(0, Math.round(x - 0.03 * bw)); k <= Math.min(w - 1, Math.round(e + 0.03 * bw)); k++) wheelCol[k] = 1; x = e + 1; } else x++; } }
  const region = (x, y) => y < y0 + 0.28 * bh ? "roof" : (y > y1 - 0.25 * bh && wheelCol[x]) ? "wheels" : (x < x0 + 0.12 * bw ? "end_left" : x > x1 - 0.12 * bw ? "end_right" : "body");
  const r = Math.max(1, Math.round(Math.max(w, h) / 300));
  const findings = [], push = (reg, code, comp, sev) => findings.push({ region: reg, code, severity: sev, share: +(comp.n / u).toFixed(4),
    box: comp.box && [+(comp.box[0] / w).toFixed(3), +(comp.box[1] / h).toFixed(3), +(comp.box[2] / w).toFixed(3), +(comp.box[3] / h).toFixed(3)] });
  for (const reg of ["roof", "wheels", "end_left", "end_right", "body"]) {
    const miss = new Uint8Array(n), extra = new Uint8Array(n);
    for (let y = Math.max(0, y0 - Math.round(0.08 * bh)); y <= Math.min(h - 1, y1 + Math.round(0.05 * bh)); y++) for (let x = Math.max(0, x0 - Math.round(0.08 * bw)); x <= Math.min(w - 1, x1 + Math.round(0.08 * bw)); x++) {
      const i = y * w + x; if (region(x, Math.min(Math.max(y, y0), y1)) !== reg) continue; if (I[i] && !Uf[i]) miss[i] = 1; if (U[i] && !I[i]) extra[i] = 1; }
    const lim = reg === "body" ? 0.03 : regionShare;
    const m = largest(open(miss, w, h, r), w, h), e = largest(open(extra, w, h, r), w, h);
    if (m.n / u >= lim) push(reg, reg === "wheels" ? "wheel_area_missing" : reg === "roof" ? "roof_area_missing" : `${reg === "body" ? "body" : "end"}_area_missing`, m, "warning");
    if (e.n / u >= lim) push(reg, "background_kept", e, "warning");
  }
  // foreign objects recognised by the model (other vehicles, people, signs...) inside the outline used
  const fo = new Uint8Array(n); for (let i = 0; i < n; i++) fo[i] = U[i] && O[i] && !I[i] ? 1 : 0;
  const f = largest(open(fo, w, h, r), w, h); if (f.n / u >= foreignShare) push("surroundings", "foreign_object_in_outline", f, "critical");
  // thin parts (antenna, rail, mirror stalk): strong thin edges just above the roof line, touching the outline, not kept
  if (G) { const top = Math.max(1, Math.round(y0 - 0.07 * bh)), thin = new Uint8Array(n);
    for (let y = top; y < Math.min(h - 1, y0 + Math.round(0.3 * bh)); y++) for (let x = Math.max(1, x0); x < Math.min(w - 1, x1); x++) { const i = y * w + x; if (U[i]) continue;
      const gx = G[i + 1] - G[i - 1], gy = G[i + w] - G[i - w]; if (gx * gx + gy * gy > 3600) thin[i] = 1; }
    const lab = new Int32Array(n).fill(-1), q = new Int32Array(n);
    for (let i = 0; i < n; i++) { if (!thin[i] || lab[i] >= 0) continue; let head = 0, tail = 0, cnt = 0, far = 0, touch = false, xa = w, xb = 0, ya = h, yb = 0; q[tail++] = i; lab[i] = 1;
      while (head < tail) { const p = q[head++]; cnt++; const x = p % w, y = (p / w) | 0; if (x < xa) xa = x; if (x > xb) xb = x; if (y < ya) ya = y; if (y > yb) yb = y;
        if (U[p + w] || U[p - 1] || U[p + 1]) touch = true;
        if (topY[x] < h && y < topY[x] - 0.03 * bh) far++;
        for (const k of [p + 1, p - 1, p + w, p - w, p + w + 1, p + w - 1, p - w + 1, p - w - 1]) if (k >= 0 && k < n && thin[k] && lab[k] < 0) { lab[k] = 1; q[tail++] = k; } }
      // must rise clearly above the outline's own top line at that place (not an edge along the roof or a reflection)
      if (touch && far >= 0.02 * bh && yb - ya >= 0.03 * bh && xb - xa <= 0.02 * bw) push("roof", "thin_part_review", { n: cnt, box: [xa, ya, xb, yb] }, "warning"); }
  }
  return { findings, vehicleBox: [x0 / w, y0 / h, x1 / w, y1 / h] };
}

/** Files in: used outline, independent subject outline (+ "-others" mask if present) and the original; at 800 px wide. */
export async function regionCheck({ usedPath, independentPath, originalPath }) {
  const W = 800;
  const load = async (p, alpha = true) => { const im = sharp(p, { failOn: "none" }); const m = await im.metadata();
    const a = alpha && (m.channels === 4 || m.hasAlpha) ? im.extractChannel(3) : im.greyscale();
    return a.resize(W, null, { fit: "fill", kernel: "linear" }).raw().toBuffer({ resolveWithObject: true }); };
  const u = await load(usedPath); const h = u.info.height;
  const fit = async (p, alpha) => { if (!p || !fs.existsSync(p)) return null; const r = await load(p, alpha);
    return r.info.height === h ? r.data : sharp(r.data, { raw: { width: W, height: r.info.height, channels: 1 } }).resize(W, h, { fit: "fill" }).raw().toBuffer(); };
  const I = await fit(independentPath, true), O = await fit(independentPath.replace(/\.png$/, "-others.png"), true);
  const G = originalPath ? await (await sharp(originalPath, { failOn: "none" }).rotate()).greyscale().resize(W, h, { fit: "fill" }).raw().toBuffer() : null;
  return regionAudit(u.data, I, O, G, W, h);
}
