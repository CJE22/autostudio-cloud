// Local object detection for quality control ($0, runs on this PC): RF-DETR-Seg medium (the same ONNX model as the
// independent outline). Used to (1) find vehicles in a generated background that are not the original vehicle, and
// (2) find objects in front of the vehicle before anything is sent to Photoroom.
//
// The model sees a 432 x 432 picture, so a small or distant car in a 4000-pixel photo covers only a few model pixels.
// To find those, the photo is also examined in overlapping tiles (each tile is enlarged to 432 x 432) and the
// detections are merged. Tests (docs/flaw-log.md, 29 Dec 2026) measured what this finds and what it still misses: it
// is a screen, never proof that a background is clean.
import sharp from "sharp";

const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225], S = 432;
// COCO ids used by the model's head (91-id scheme): 1 person, 2 bicycle, 3 car, 4 motorcycle, 6 bus, 8 truck
export const VEHICLE_CLASSES = new Set([3, 4, 6, 8]);
export const CLASS_NAMES = { 1: "person", 2: "bicycle", 3: "car", 4: "motorcycle", 6: "bus", 8: "truck", 15: "bench", 27: "backpack", 28: "umbrella",
  31: "handbag", 44: "bottle", 62: "chair", 63: "couch", 64: "potted plant", 67: "dining table", 72: "tv", 84: "book", 85: "clock", 86: "vase", 13: "stop sign", 10: "traffic light", 11: "fire hydrant", 14: "parking meter" };

/** Widens (or, with a high level, narrows) a 0/255 mask: blur, then threshold. Done in two steps on purpose: within one
 *  sharp pipeline the threshold is applied BEFORE the blur, which silently left masks unwidened (found 29 Dec 2026). */
export async function growMask(buf, W, H, sigma, level = 8) {
  const b = await sharp(Buffer.from(buf), { raw: { width: W, height: H, channels: 1 } }).blur(Math.max(0.3, sigma)).extractChannel(0).raw().toBuffer();
  const out = Buffer.alloc(W * H); for (let i = 0; i < W * H; i++) out[i] = b[i] >= level ? 255 : 0; return out;
}

let cached = null;
async function session(modelPath) {
  if (cached?.path === modelPath) return cached;
  const ort = await import("onnxruntime-node");
  const s = await ort.InferenceSession.create(modelPath, { executionProviders: ["cpu"], intraOpNumThreads: 2, enableCpuMemArena: false, enableMemPattern: false });
  cached = { path: modelPath, session: s, ort };
  return cached;
}

/** Runs the model on one region (x, y, w, h) of an RGB raster (W x H). Returns instances with boxes in raster pixels and
 *  a mask cropped to the box. */
async function runRegion(modelPath, rgb, W, H, region, threshold, flipped = false) {
  const { session: s, ort } = await session(modelPath);
  const [rx, ry, rw, rh] = region;
  const crop = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).extract({ left: rx, top: ry, width: rw, height: rh })
    .resize(S, S, { fit: "fill", kernel: "linear" }).raw().toBuffer();
  const x = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) x[c * S * S + i] = (crop[i * 3 + c] / 255 - MEAN[c]) / STD[c];
  const out = await s.run({ pixel_values: new ort.Tensor("float32", x, [1, 3, S, S]) });
  const lg = out.logits.data, mk = out.pred_masks.data, [, Q, C] = out.logits.dims, M = out.pred_masks.dims[2];
  const best = new Map();   // query -> best class above threshold
  for (let i = 0; i < Q * C; i++) {
    const p = 1 / (1 + Math.exp(-lg[i])); if (p <= threshold) continue;
    const q = Math.floor(i / C), cls = i % C;
    if (!best.has(q) || best.get(q).score < p) best.set(q, { cls, score: p });
  }
  const res = [];
  for (const [q, { cls, score }] of best) {
    // mask logits (M x M over the region) -> region pixels (nearest, mask > 0)
    let x1 = M, y1 = M, x2 = -1, y2 = -1, n = 0;
    const base = q * M * M;
    for (let j = 0; j < M * M; j++) if (mk[base + j] > 0) { n++; const u = j % M, v = Math.floor(j / M); if (u < x1) x1 = u; if (u > x2) x2 = u; if (v < y1) y1 = v; if (v > y2) y2 = v; }
    if (!n) continue;
    let box = [rx + x1 * rw / M, ry + y1 * rh / M, rx + (x2 + 1) * rw / M, ry + (y2 + 1) * rh / M];
    if (flipped) box = [box[0], H - box[3], box[2], H - box[1]];   // detections on the upside-down picture, mapped back
    const mask = { M, data: mk.slice(base, base + M * M), region, flipped, H };
    res.push({ cls, score, box, mask, maskPixels: n * (rw / M) * (rh / M) });
  }
  return res;
}

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const inter = (a, b) => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);

/** Tiles: the whole picture plus a cols x rows grid with 25 % overlap. */
export function tileGrid(W, H, cols, rows) {
  const out = [[0, 0, W, H]];
  if (cols * rows <= 1) return out;
  const tw = Math.round(W / (cols - (cols - 1) * 0.25)), th = Math.round(H / (rows - (rows - 1) * 0.25));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = cols === 1 ? 0 : Math.round(c * (W - tw) / (cols - 1)), y = rows === 1 ? 0 : Math.round(r * (H - th) / (rows - 1));
    out.push([x, y, Math.min(tw, W - x), Math.min(th, H - y)]);
  }
  return out;
}

/** Detects objects in an image file. `tiles` = [cols, rows] (default 3 x 2). Returns instances in the coordinates of a
 *  working copy `width` x `height` (at most 1600 px on the long side), with each instance's mask rasterised on demand. */
/** `augment`: also look at the picture upside down (a car mirrored in a glossy floor or wet ground appears the right
 *  way up), in 4 x 3 tiles. */
/** Share of a region covered by a 0/1 mask (W x H), optionally mirrored top to bottom. */
function coverage(mask, W, H, [x, y, w, h], flipped = false) {
  let n = 0, c = 0;
  for (let yy = y; yy < y + h; yy += 2) { const sy = flipped ? H - 1 - yy : yy; for (let xx = x; xx < x + w; xx += 2) { n++; if (mask[sy * W + xx]) c++; } }
  return n ? c / n : 0;
}
export const SKIP_COVERED = 0.85;

export async function detectInstances({ imagePath, modelPath, tiles = [3, 2], threshold = 0.3, augment = false, skipMaskPath = null }) {
  const t0 = Date.now();
  const img = sharp(imagePath, { failOn: "none" }).rotate();
  const meta = await img.metadata();
  const w0 = meta.autoOrient?.width ?? meta.width, h0 = meta.autoOrient?.height ?? meta.height;
  const k = Math.min(1, 1600 / Math.max(w0, h0)), W = Math.round(w0 * k), H = Math.round(h0 * k);
  const rgb = await sharp(imagePath, { failOn: "none" }).rotate().resize(W, H, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const regions = tileGrid(W, H, tiles[0], tiles[1]);
  // speed (31 Dec 2026): a tile almost entirely covered by the vehicle itself cannot show a background vehicle, so it is
  // not searched; the whole picture is always searched. Findings are compared with and without this on real results.
  const skipMask = skipMaskPath ? await loadMask(skipMaskPath, W, H, { dilate: 6 }) : null;
  let all = [], skipped = 0;
  for (const [i, r] of regions.entries()) {
    if (i > 0 && skipMask && coverage(skipMask, W, H, r) >= SKIP_COVERED) { skipped++; continue; }
    for (const d of await runRegion(modelPath, rgb, W, H, r, threshold)) all.push({ ...d, tile: i, region: r, pass: "plain" });
  }
  if (augment) {
    // measured 29 Dec 2026 (synthetic challenge set): the upside-down pass found 2 more of 5 mirrored cars with no
    // false alarms; a contrast-boosted pass added nothing and was dropped
    const flip = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).flip().raw().toBuffer();
    for (const [i, r] of tileGrid(W, H, 4, 3).entries()) {
      if (i > 0 && skipMask && coverage(skipMask, W, H, r, true) >= SKIP_COVERED) { skipped++; continue; }
      for (const d of await runRegion(modelPath, flip, W, H, r, threshold, true)) all.push({ ...d, tile: i, region: [r[0], H - r[1] - r[3], r[2], r[3]], pass: "upside-down" });
    }
  }
  // merge duplicates across tiles: same class group, heavy overlap (IoU > 0.5, or one mostly inside the other)
  all.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const d of all) {
    const veh = VEHICLE_CLASSES.has(d.cls);
    // containment only counts between similar sizes: a small distant car inside the big vehicle's box is not a duplicate
    const dup = kept.find((k2) => VEHICLE_CLASSES.has(k2.cls) === veh && (k2.cls === d.cls || veh) &&
      (inter(k2.box, d.box) / (area(k2.box) + area(d.box) - inter(k2.box, d.box)) > 0.5 ||
       (inter(k2.box, d.box) / Math.min(area(k2.box), area(d.box)) > 0.7 && Math.max(area(k2.box), area(d.box)) / Math.max(1, Math.min(area(k2.box), area(d.box))) < 3)));
    if (dup) { dup.seenIn = (dup.seenIn ?? 1) + 1; continue; }
    kept.push(d);
  }
  return { W, H, w0, h0, ms: Date.now() - t0, regions: regions.length, skipped, instances: kept.map((d) => ({ cls: d.cls, name: CLASS_NAMES[d.cls] ?? `class ${d.cls}`, score: d.score, box: d.box.map((v) => Math.round(v)), tile: d.tile, region: d.region, pass: d.pass, seenIn: d.seenIn ?? 1, mask: d.mask, maskPixels: d.maskPixels })) };
}

/** Rasterises an instance mask into a W x H Uint8Array (1 = object). */
export function rasterise(inst, W, H) {
  const out = new Uint8Array(W * H), { M, data, region: [rx, ry, rw, rh], flipped } = inst.mask;
  for (let y = Math.max(0, Math.floor(ry)); y < Math.min(H, ry + rh); y++) {
    const v = Math.min(M - 1, Math.floor((y - ry) * M / rh));
    for (let x = Math.max(0, Math.floor(rx)); x < Math.min(W, rx + rw); x++) {
      const u = Math.min(M - 1, Math.floor((x - rx) * M / rw));
      if (data[v * M + u] > 0) out[(flipped ? H - 1 - y : y) * W + x] = 1;
    }
  }
  return out;
}

/** Loads a vehicle mask (white = vehicle) at W x H as a Uint8Array (1 = vehicle). */
export async function loadMask(file, W, H, { dilate = 0 } = {}) {
  const g = await sharp(file).resize(W, H, { fit: "fill" }).greyscale().extractChannel(0).raw().toBuffer();
  for (let i = 0; i < g.length; i++) g[i] = g[i] > 127 ? 255 : 0;
  const d = dilate > 0 ? await growMask(g, W, H, dilate, 8) : g;
  const out = new Uint8Array(W * H); for (let i = 0; i < out.length; i++) out[i] = d[i] > 127 ? 1 : 0; return out;
}

/** True when a detection from a sub-tile covers (nearly) the whole tile: it touches all four of the tile's edges. */
export function fillsTile(box, region, tile) {
  if (!region || !tile) return false;
  const [rx, ry, rw, rh] = region, tol = 0.03;
  return box[0] <= rx + tol * rw && box[1] <= ry + tol * rh && box[2] >= rx + rw - tol * rw && box[3] >= ry + rh - tol * rh;
}

/** Background check of a generated photo: vehicles (and people) outside the original vehicle's outline.
 *  An instance counts as "the original vehicle" when most of it lies inside the (slightly widened) outline. */
export async function backgroundCheck({ resultPath, vehicleMaskPath, modelPath, tiles = [3, 2], threshold = 0.3, minPixels = 120, augment = false, skipCovered = false }) {
  const det = await detectInstances({ imagePath: resultPath, modelPath, tiles, threshold, augment, skipMaskPath: skipCovered ? vehicleMaskPath : null });
  const { W, H } = det;
  const veh = await loadMask(vehicleMaskPath, W, H, { dilate: 6 });
  let vx1 = W, vx2 = 0, vy1 = H, vy2 = 0;
  for (let i = 0; i < W * H; i++) if (veh[i]) { const x = i % W, y = (i / W) | 0; if (x < vx1) vx1 = x; if (x > vx2) vx2 = x; if (y < vy1) vy1 = y; if (y > vy2) vy2 = y; }
  const found = [];
  for (const d of det.instances) {
    const isVeh = VEHICLE_CLASSES.has(d.cls), isPerson = d.cls === 1;
    if (!isVeh && !isPerson) continue;
    const m = rasterise(d, W, H);
    let n = 0, inside = 0;
    for (let i = 0; i < m.length; i++) if (m[i]) { n++; if (veh[i]) inside++; }
    if (n < minPixels) continue;
    const outside = n - inside, share = inside / n;
    if (share > 0.6) continue;              // the original vehicle (or a part of it)
    // a large object seen only in a tile and not in the whole picture is usually a fragment (a shadow, a floor
    // reflection of the original car); large genuine extras are seen in the whole picture (measured 29 Dec 2026)
    if (d.tile !== 0 && outside / (W * H) > 0.04 && d.score < 0.5) continue;
    // the vehicle's OWN mirror image in a glossy floor (wanted in a showroom) sits right below it: not another vehicle
    const bw = Math.max(1, d.box[2] - d.box[0]), bh = Math.max(1, d.box[3] - d.box[1]), vh = Math.max(1, vy2 - vy1);
    const ovX = Math.max(0, Math.min(d.box[2], vx2) - Math.max(d.box[0], vx1)) / bw;
    const ovArea = ovX * bw * Math.max(0, Math.min(d.box[3], vy2) - Math.max(d.box[1], vy1)) / (bw * bh);
    if (d.pass === "upside-down") {
      if (ovX > 0.5 && d.box[1] >= vy2 - 0.2 * vh) continue;
      // the upside-down pass also "finds" the lower half of the vehicle itself (seen on 2 of 12 independent photos
      // without other vehicles): a find from that pass that largely overlaps the vehicle's box is not counted
      if (ovArea > 0.3) continue;
    }
    // a vehicle-shaped thing directly below the vehicle, under its own span, is most likely its reflection in a glossy
    // floor: reported for a person to look at, never an automatic rejection
    const reflection = isVeh && ovX > 0.5 && (d.box[1] + d.box[3]) / 2 > vy2 - 0.1 * vh;
    // augmented passes find more but also imagine more: their finds must be more confident unless seen twice
    if (d.pass !== "plain" && d.score < 0.45 && (d.seenIn ?? 1) < 2) continue;
    // diagnosis only (2 Jan 2027): a box that fills its whole search tile is usually a cut-off fragment (empty floor, the
    // vehicle's own rear window); the find still counts exactly as before, the flag just says so for the person reviewing
    found.push({ kind: reflection ? "reflection" : isVeh ? "vehicle" : "person", fillsTile: fillsTile(d.box, d.region, d.tile), name: d.name, score: +d.score.toFixed(3), box: d.box, pixels: outside, insideShare: +share.toFixed(2), tile: d.tile, pass: d.pass, seenIn: d.seenIn,
      size: outside / (W * H) });
  }
  return { ms: det.ms, regions: det.regions, skipped: det.skipped, W, H, found, detected: det.instances.map((d) => ({ name: d.name, score: +d.score.toFixed(3), box: d.box })) };
}

/** Kept foreground: areas outside the vehicle where the generated photo still shows the ORIGINAL pixels, i.e. things
 *  the background remover kept with the vehicle (a table, a stand, brochures). Large connected areas are reported. */
export async function keptForeground({ originalPath, resultPath, vehicleMaskPath }) {
  const meta = await sharp(resultPath).metadata();
  const k = Math.min(1, 1200 / Math.max(meta.width, meta.height)), W = Math.round(meta.width * k), H = Math.round(meta.height * k);
  const a = await sharp(originalPath, { failOn: "none" }).rotate().resize(W, H, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const b = await sharp(resultPath).resize(W, H, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const veh = await loadMask(vehicleMaskPath, W, H, { dilate: 10 });
  let vn = 0, vx1 = W, vx2 = 0, vy1 = H, vy2 = 0;
  for (let i = 0; i < W * H; i++) if (veh[i]) { vn++; const x = i % W, y = (i / W) | 0; if (x < vx1) vx1 = x; if (x > vx2) vx2 = x; if (y < vy1) vy1 = y; if (y > vy2) vy2 = y; }
  const vh = vy2 - vy1;
  const same = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (!veh[i]) { const d = Math.abs(a[i * 3] - b[i * 3]) + Math.abs(a[i * 3 + 1] - b[i * 3 + 1]) + Math.abs(a[i * 3 + 2] - b[i * 3 + 2]); if (d < 18) same[i] = 1; }
  // clean speckle (flat areas that happen to match), keep solid regions
  const solid = await growMask(Buffer.from(same.map((v) => v * 255)), W, H, 3, 200);
  const seen = new Uint8Array(W * H), regions = [], st = [];
  for (let s0 = 0; s0 < W * H; s0++) {
    if (solid[s0] < 128 || seen[s0]) continue;
    let n = 0, x1 = W, y1 = H, x2 = 0, y2 = 0, edge = 0, shadowZone = 0; st.push(s0); seen[s0] = 1;
    while (st.length) { const i = st.pop(); n++; const x = i % W, y = (i / W) | 0; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      if (x > 0 && x < W - 1 && y > 0 && y < H - 1) { const L = (j) => a[j * 3] + a[j * 3 + 1] + a[j * 3 + 2]; if (Math.abs(L(i + 1) - L(i - 1)) + Math.abs(L(i + W) - L(i - W)) > 60) edge++; }
      if (y >= vy2 - 0.04 * vh && y <= vy2 + 0.08 * vh && x >= vx1 && x <= vx2) shadowZone++;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < W * H && solid[j] >= 128 && !seen[j]) { seen[j] = 1; st.push(j); } }
    // ignore flat areas that only happen to match (plain walls, white ceilings) and the contact-shadow zone right under
    // the vehicle, which the background remover keeps on purpose
    if (n >= 0.01 * vn && edge / n >= 0.04 && shadowZone / n < 0.6) regions.push({ share: +(n / vn).toFixed(3), detail: +(edge / n).toFixed(3), box: [x1, y1, x2, y2].map((v) => Math.round(v / k)) });
  }
  const total = regions.reduce((s, r) => s + r.share, 0);
  return { keptShare: +total.toFixed(3), regions: regions.sort((p, q) => q.share - p.share).slice(0, 5) };
}

/** Kept objects (31 Dec 2026): things beside or in front of the vehicle that the background remover kept from the
 *  ORIGINAL photo: a display stand, a sign board, part of a neighbouring vehicle. Unlike keptForeground (large areas
 *  only), this finds thin and small objects too: a region outside the vehicle's outline that still shows the original
 *  pixels, touches the vehicle, has detail of its own, and ends in a sharp cut edge against the new background.
 *  Chance matches (a plain dark wall that happens to look like the dark original) have no detail and no cut edge.
 *  Tuned on Stage 3a + Phase 3b (92 results: the Mazda 6 stand, a sign board fused to a Hilux, the SUV roof behind a
 *  Camry, the pickup beside a Musso were found, no clean result was); tested on results never used for tuning. */
// bigShare/bigDetail (added 31 Dec 2026 after the first independent check): a LARGE area of original detail is an object
// even where its outline blends into the new floor (Stage 1 Gray Studio: a table with brochures, cut edge 0.44)
export const KEPT_OBJECT = { minShare: 0.004, minDetail: 0.05, minCutEdge: 0.5, maxShadow: 0.6, bigShare: 0.05, bigDetail: 0.1 };
export async function keptObjects({ originalPath, resultPath, vehicleMaskPath }) {
  const meta = await sharp(resultPath).metadata();
  const k = Math.min(1, 1200 / Math.max(meta.width, meta.height)), W = Math.round(meta.width * k), H = Math.round(meta.height * k);
  const a = await sharp(originalPath, { failOn: "none" }).rotate().resize(W, H, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const b = await sharp(resultPath).resize(W, H, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const veh = await loadMask(vehicleMaskPath, W, H);
  let vn = 0, vx1 = W, vx2 = 0, vy1 = H, vy2 = 0;
  for (let i = 0; i < W * H; i++) if (veh[i]) { vn++; const x = i % W, y = (i / W) | 0; if (x < vx1) vx1 = x; if (x > vx2) vx2 = x; if (y < vy1) vy1 = y; if (y > vy2) vy2 = y; }
  if (!vn) return { regions: [], objects: [] };
  const vh = vy2 - vy1 + 1, vw = vx2 - vx1 + 1;
  const U8 = (m) => Buffer.from(m.map((v) => (v ? 255 : 0)));
  const same = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) same[i] = Math.abs(a[i * 3] - b[i * 3]) + Math.abs(a[i * 3 + 1] - b[i * 3 + 1]) + Math.abs(a[i * 3 + 2] - b[i * 3 + 2]) < 24 ? 1 : 0;
  const s1 = await growMask(await growMask(U8(same), W, H, 0.8, 200), W, H, 0.8, 8);   // 1 px opening
  const near = await growMask(U8(veh), W, H, Math.max(2, 0.006 * vh), 8);            // outline tolerance
  const touch = await growMask(near, W, H, 1.2, 8);
  const out = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) out[i] = s1[i] >= 128 && near[i] < 128 ? 1 : 0;
  const L = (buf, j) => buf[j * 3] + buf[j * 3 + 1] + buf[j * 3 + 2];
  const seen = new Uint8Array(W * H), st = [], regions = [];
  for (let s0 = 0; s0 < W * H; s0++) {
    if (!out[s0] || seen[s0]) continue;
    const px = []; st.push(s0); seen[s0] = 1;
    while (st.length) { const i = st.pop(); px.push(i); const x = i % W;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < W * H && out[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    if (px.length < 0.0015 * vn) continue;
    let x1 = W, y1 = H, x2 = 0, y2 = 0, tv = 0, shadow = 0, det = 0, bnd = 0, cut = 0;
    for (const i of px) { const x = i % W, y = (i / W) | 0; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      if (touch[i] >= 128) tv++;
      if (y >= vy2 - 0.04 * vh && y <= vy2 + 0.08 * vh && x >= vx1 - 0.03 * vw && x <= vx2 + 0.03 * vw) shadow++;
      if (x > 1 && x < W - 2 && y > 1 && y < H - 2) {
        if (Math.abs(L(a, i + 1) - L(a, i - 1)) + Math.abs(L(a, i + W) - L(a, i - W)) > 60) det++;
        // boundary against the new background (not against the vehicle): is there a cut edge in the result?
        if ([i - 1, i + 1, i - W, i + W].some((j) => !out[j] && near[j] < 128)) { bnd++;
          if (Math.max(Math.abs(L(b, i + 2) - L(b, i - 2)), Math.abs(L(b, i + 2 * W) - L(b, i - 2 * W))) > 45) cut++; } } }
    const cx = (x1 + x2) / 2 / W, cy = (y1 + y2) / 2 / H;
    const where = `${cy < 0.33 ? "top" : cy > 0.66 ? "bottom" : "middle"} ${cx < 0.33 ? "left" : cx > 0.66 ? "right" : "centre"}`.replace("middle centre", "centre");
    regions.push({ share: +(px.length / vn).toFixed(4), touchesVehicle: tv > 0, shadow: +(shadow / px.length).toFixed(2), detail: +(det / px.length).toFixed(3),
      cutEdge: +(cut / Math.max(1, bnd)).toFixed(2), heightRel: +((y2 - y1 + 1) / vh).toFixed(2), where, box: [x1, y1, x2, y2].map((v) => Math.round(v / k)),
      boxRel: [x1 / W, y1 / H, (x2 + 1) / W, (y2 + 1) / H].map((v) => +v.toFixed(4)) });
  }
  regions.sort((p, q) => q.share - p.share);
  const c = KEPT_OBJECT;
  const objects = regions.filter((r) => r.touchesVehicle && r.shadow < c.maxShadow && r.share >= c.minShare && r.detail >= c.minDetail && (r.cutEdge >= c.minCutEdge || (r.share >= c.bigShare && r.detail >= c.bigDetail)));
  // beneath and around the vehicle (2 Jan 2027): the background remover keeps the contact shadow on purpose, and an
  // object lying in it (a parking wheel stop in an underground garage) merged with that smooth shadow into one large
  // region whose average detail was far too low, so it was missed. Look inside the ground band for compact groups of
  // ORIGINAL pixels that are strongly textured or strongly coloured: shadows are smooth and grey.
  const overlaps = (p, q) => p.box[0] <= q.box[2] && q.box[0] <= p.box[2] && p.box[1] <= q.box[3] && q.box[1] <= p.box[3];
  const ground = groundObjects({ a, same: s1, near, W, H, vn, vx1, vx2, vy2, vh, vw, k }).filter((g) => !objects.some((o) => overlaps(o, g)));   // reported once
  return { regions: regions.slice(0, 8), objects: [...objects, ...ground] };
}

/** Objects in the ground band under and beside the vehicle (wheel stops, kerbs, debris kept with the contact shadow).
 *  Measured on 35 showroom results (2 Jan 2027): both results with a kept wheel stop found (share .0006/.0009, density
 *  .17/.10, colour .17/.12), none of the 33 others (tyre edges, tile seams and shadows stay below share .0004 or
 *  density .08 with no colour). A small sample: found objects add a hold for a person, nothing is ever cleared. */
export const GROUND_OBJECT = { grad: 90, sat: 70, minShare: 0.0004, minHeight: 0.03, minDensity: 0.1, minColour: 0.1 };
export function groundObjects({ a, same, near, W, H, vn, vx1, vx2, vy2, vh, vw, k }) {
  const g0 = GROUND_OBJECT, L = (j) => a[j * 3] + a[j * 3 + 1] + a[j * 3 + 2];
  const colourful = (i) => { const mx = Math.max(a[i * 3], a[i * 3 + 1], a[i * 3 + 2]), mn = Math.min(a[i * 3], a[i * 3 + 1], a[i * 3 + 2]); return mx - mn > g0.sat && mx > 80; };
  const cand = new Uint8Array(W * H);
  const zy1 = vy2 - 0.15 * vh, zy2 = vy2 + 0.12 * vh, zx1 = vx1 - 0.05 * vw, zx2 = vx2 + 0.05 * vw;
  for (let y = Math.max(2, zy1 | 0); y < Math.min(H - 2, zy2); y++) for (let x = Math.max(2, zx1 | 0); x < Math.min(W - 2, zx2); x++) {
    const i = y * W + x; if (same[i] < 128 || near[i] >= 128) continue;
    if (Math.abs(L(i + 1) - L(i - 1)) + Math.abs(L(i + W) - L(i - W)) > g0.grad || colourful(i)) cand[i] = 1;
  }
  // join neighbouring candidate pixels (box dilation, radius r) before counting groups
  const r = Math.max(2, Math.round(0.008 * vh)), joined = new Uint8Array(W * H), rowAcc = new Uint16Array(W * H);
  for (let y = 0; y < H; y++) { let run = 0; for (let x = 0; x < W; x++) { const i = y * W + x; run = cand[i] ? r : Math.max(0, run - 1); rowAcc[i] = run; }
    run = 0; for (let x = W - 1; x >= 0; x--) { const i = y * W + x; run = cand[i] ? r : Math.max(0, run - 1); if (run) rowAcc[i] = 1; else rowAcc[i] = rowAcc[i] ? 1 : 0; } }
  for (let x = 0; x < W; x++) { let run = 0; for (let y = 0; y < H; y++) { const i = y * W + x; run = rowAcc[i] ? r : Math.max(0, run - 1); if (run) joined[i] = 1; }
    run = 0; for (let y = H - 1; y >= 0; y--) { const i = y * W + x; run = rowAcc[i] ? r : Math.max(0, run - 1); if (run) joined[i] = 1; } }
  const seen = new Uint8Array(W * H), st = [], out = [];
  for (let s0 = 0; s0 < W * H; s0++) {
    if (!joined[s0] || seen[s0]) continue;
    let c = 0, col = 0, x1 = W, y1 = H, x2 = 0, y2 = 0; st.push(s0); seen[s0] = 1;
    while (st.length) { const i = st.pop(); if (cand[i]) { c++; if (colourful(i)) col++; }
      const x = i % W, y = (i / W) | 0; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < W * H && joined[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    const share = c / vn, dens = c / ((x2 - x1 + 1) * (y2 - y1 + 1)), colour = col / Math.max(1, c), h = (y2 - y1 + 1) / vh;
    if (share >= g0.minShare && h >= g0.minHeight && (dens >= g0.minDensity || colour >= g0.minColour)) {
      const cx = (x1 + x2) / 2 / W;
      out.push({ share: +share.toFixed(4), touchesVehicle: true, shadow: 1, detail: +dens.toFixed(3), cutEdge: 0, heightRel: +h.toFixed(3), colour: +colour.toFixed(2), ground: true,
        where: `bottom ${cx < 0.33 ? "left" : cx > 0.66 ? "right" : "centre"}, beneath or beside the vehicle`, box: [x1, y1, x2, y2].map((v) => Math.round(v / k)),
        boxRel: [x1 / W, y1 / H, (x2 + 1) / W, (y2 + 1) / H].map((v) => +v.toFixed(4)) });
    }
  }
  return out;
}

/** Background statistics of one generated photo (outside the vehicle): floor and wall colour (Lab) and texture. */
export async function backgroundStats({ resultPath, vehicleMaskPath }) {
  const { data, info } = await sharp(resultPath).resize(800, 800, { fit: "inside" }).removeAlpha().toColourspace("lab").raw({ depth: "float" }).toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, lab = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
  const veh = await loadMask(vehicleMaskPath, W, H, { dilate: 6 });
  let y1 = H, y2 = 0; for (let i = 0; i < W * H; i++) if (veh[i]) { const y = (i / W) | 0; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  const acc = (pred) => { let n = 0, L = 0, A = 0, B = 0, L2 = 0; for (let i = 0; i < W * H; i++) { if (veh[i]) continue; const y = (i / W) | 0; if (!pred(y)) continue;
    n++; L += lab[i * 3]; A += lab[i * 3 + 1]; B += lab[i * 3 + 2]; L2 += lab[i * 3] ** 2; }
    if (n < 200) return null; L /= n; A /= n; B /= n; return { L: +L.toFixed(1), a: +A.toFixed(1), b: +B.toFixed(1), texture: +Math.sqrt(Math.max(0, L2 / n - L * L)).toFixed(1) }; };
  const vh = y2 - y1;
  return { floor: acc((y) => y > y2 - 0.1 * vh), walls: acc((y) => y < y1 + 0.35 * vh) };
}

/** Gallery consistency: pairwise colour differences (CIE76 dE) of floors and walls across one vehicle's photos. A
 *  photo whose median difference to the others is large is reported. Indicator only: a person judges the gallery. */
export function galleryConsistency(stats, { limit = 12 } = {}) {
  const dE = (p, q) => (p && q ? Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b) : null);
  const rows = stats.map((s, i) => {
    const f = [], w = [];
    stats.forEach((t, j) => { if (i === j) return; const a = dE(s.floor, t.floor), b = dE(s.walls, t.walls); if (a != null) f.push(a); if (b != null) w.push(b); });
    const med = (v) => (v.length ? [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)] : null);
    const mf = med(f), mw = med(w);
    const out = [];
    if (mf != null && mf > limit) out.push(`floor colour differs from the rest of the gallery (dE ${mf.toFixed(0)})`);
    if (mw != null && mw > limit) out.push(`wall colour differs from the rest of the gallery (dE ${mw.toFixed(0)})`);
    return { id: s.id, floorDE: mf == null ? null : +mf.toFixed(1), wallDE: mw == null ? null : +mw.toFixed(1), flags: out };
  });
  const all = rows.flatMap((r) => [r.floorDE, r.wallDE]).filter((v) => v != null);
  return { rows, maxMedianDE: all.length ? Math.max(...all) : null, consistent: rows.every((r) => !r.flags.length) };
}
