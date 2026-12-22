// AutoStudio Cloud photo engine (deterministic, no AI, no generative steps).
//
// Takes an original photo + a vehicle mask (from Photoroom, or corrected by hand) and builds a studio photograph:
//   - every pixel the mask marks as fully vehicle (alpha = 255) is copied unchanged from the original;
//   - partly-covered edge pixels are blended with the new background (normal alpha compositing);
//   - the studio (wall, floor, cove, light pool, floor reflection, shadows) is drawn around the vehicle and matched to
//     the camera: the floor horizon and the ground line come from where the tyres touch the ground in the photo;
//   - the vehicle is never scaled, sharpened, recoloured, relit or retouched. Framing is done by cropping/extending
//     the canvas around it, never by resizing it.
// It also measures the result (pixel preservation, cut-off, leftover objects, see-through glass, edge halo, ground
// contact) and writes detail crops for visual inspection.
//
// Plain JavaScript so it can run in a worker thread in development and production alike.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

sharp.cache(false);

export const ENGINE_VERSION = "studio-compositor-1.0";
/** Mask values at or above this are vehicle: those pixels are copied unchanged from the original. */
export const PROTECT = 250;

// ----------------------------------------------------------------------------------------------- loading
export async function loadRgb(file) {
  const { data, info } = await sharp(file).rotate().removeAlpha().toColorspace("srgb").raw().toBuffer({ resolveWithObject: true });
  return { rgb: new Uint8Array(data.buffer, data.byteOffset, data.length), w: info.width, h: info.height };
}

/** Loads a mask as one alpha channel. A cutout PNG (RGBA) uses its alpha; a grayscale mask uses its gray level. */
export async function loadMask(file, w, h) {
  const meta = await sharp(file).metadata();
  let img = sharp(file);
  const resized = meta.width !== w || meta.height !== h;
  if (resized) img = img.resize(w, h, { fit: "fill", kernel: "lanczos3" });
  const a = meta.hasAlpha && meta.channels === 4
    ? await img.ensureAlpha().extractChannel(3).raw().toBuffer()
    : await img.toColorspace("b-w").extractChannel(0).raw().toBuffer();
  return { alpha: new Uint8Array(a.buffer, a.byteOffset, a.length), resized, maskW: meta.width, maskH: meta.height };
}

// ----------------------------------------------------------------------------------------------- small helpers
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

function rng(seed) { // deterministic grain
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296) - 0.5; };
}

/** Smooth multi-octave value noise on a W×H canvas, values about -1..1 (computed coarse, interpolated). */
function valueNoise(W, H, cell, octaves, seed, stretchY = 1) {
  const out = new Float32Array(W * H);
  let amp = 1, total = 0, c = cell;
  for (let o = 0; o < octaves; o++) {
    const gw = Math.ceil(W / c) + 2, gh = Math.ceil(H / (c * stretchY)) + 2, r = rng(seed + o * 7919);
    const grid = new Float32Array(gw * gh); for (let i = 0; i < grid.length; i++) grid[i] = r() * 2;
    const cy = c * stretchY;
    for (let y = 0; y < H; y++) {
      const fy = y / cy, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < W; x++) {
        const fx = x / c, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
        const a = grid[y0 * gw + x0], b = grid[y0 * gw + x0 + 1], d = grid[(y0 + 1) * gw + x0], e = grid[(y0 + 1) * gw + x0 + 1];
        out[y * W + x] += amp * ((a * (1 - sx) + b * sx) * (1 - sy) + (d * (1 - sx) + e * sx) * sy);
      }
    }
    total += amp; amp *= 0.5; c = Math.max(2, c / 2);
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/** Separable blur by three box passes (≈ gaussian) on a Float32 map, with independent X/Y radii. */
function blur(map, w, h, sx, sy) {
  const tmp = new Float32Array(map.length);
  const pass = (src, dst, r, horiz) => {
    if (r < 1) { dst.set(src); return; }
    const n = horiz ? w : h, m = horiz ? h : w, inv = 1 / (2 * r + 1);
    for (let j = 0; j < m; j++) {
      let acc = 0;
      const at = (i) => src[horiz ? j * w + clamp(i, 0, n - 1) : clamp(i, 0, n - 1) * w + j];
      for (let i = -r; i <= r; i++) acc += at(i);
      for (let i = 0; i < n; i++) {
        dst[horiz ? j * w + i : i * w + j] = acc * inv;
        acc += at(i + r + 1) - at(i - r);
      }
    }
  };
  const rx = Math.round(sx * 0.866), ry = Math.round(sy * 0.866); // 3 box passes of radius r ≈ gaussian sigma r*1.15
  for (let k = 0; k < 3; k++) { pass(map, tmp, rx, true); pass(tmp, map, ry, false); }
  return map;
}

async function resizeMap(map, w, h, W, H) { // float [0,1] map -> resized float map
  const u8 = new Uint8Array(w * h);
  for (let i = 0; i < u8.length; i++) u8[i] = clamp(Math.round(map[i] * 255), 0, 255);
  const out = await sharp(Buffer.from(u8.buffer, u8.byteOffset, u8.length), { raw: { width: w, height: h, channels: 1 } }).resize(W, H, { fit: "fill", kernel: "cubic" }).extractChannel(0).raw().toBuffer();
  const f = new Float32Array(W * H);
  for (let i = 0; i < f.length; i++) f[i] = out[i] / 255;
  return f;
}

// ----------------------------------------------------------------------------------------------- mask analysis
/**
 * Geometry and risk measurements from the mask (and the original, for tyre detection).
 * All coordinates are in original-image pixels.
 */
export function analyzeMask(alpha, rgb, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, solid = 0, partial = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = alpha[y * w + x];
    if (a > 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (a >= PROTECT) solid++; else if (a > 0) partial++;
  }
  if (x1 < 0) return { empty: true };
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;

  // lower outline per column
  const bottom = new Int32Array(w).fill(-1);
  for (let x = x0; x <= x1; x++) for (let y = y1; y >= y0; y--) if (alpha[y * w + x] > 128) { bottom[x] = y; break; }

  // tyre contacts. Candidates are the low points of the lower outline (local minima within ±4% of the length).
  // A candidate with dark pixels just above it is a tyre; bumpers, spoilers and skirts are lighter. Take the lowest
  // tyre, then the lowest tyre at least 30% of the length away; fall back to non-tyre low points only if needed.
  const tyreLuma = (fx, fy) => {
    const win = Math.max(3, Math.round(bh * 0.06)), half = Math.max(2, Math.round(bw * 0.012)), lum = [];
    for (let y = Math.max(0, fy - win); y <= fy; y++) for (let x = Math.max(0, fx - half); x <= Math.min(w - 1, fx + half); x++) {
      const i = y * w + x; if (alpha[i] > 128) lum.push(luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]));
    }
    lum.sort((p, q) => p - q);
    return lum.length ? lum[Math.floor(lum.length / 2)] : 255;
  };
  const rad = Math.max(3, Math.round(bw * 0.04)), cands = [];
  for (let x = x0; x <= x1; x++) {
    const b = bottom[x]; if (b < 0) continue;
    let isMin = true;
    for (let k = Math.max(x0, x - rad); k <= Math.min(x1, x + rad) && isMin; k++) if (bottom[k] > b) isMin = false;
    if (!isMin) continue;
    if (cands.length && x - cands[cands.length - 1].x0 <= rad && cands[cands.length - 1].y === b) { cands[cands.length - 1].x1 = x; continue; }
    cands.push({ x0: x, x1: x, y: b });
  }
  const scored = cands.map((c) => { const x = Math.round((c.x0 + c.x1) / 2); const l = tyreLuma(x, c.y); return { x, y: c.y, luma: Math.round(l), tyreLike: l < 95 }; })
    .sort((p, q) => (Number(q.tyreLike) - Number(p.tyreLike)) || (q.y - p.y));
  const feet = [];
  for (const c of scored) {
    if (feet.length === 2) break;
    if (c.y < y1 - bh * 0.35) continue; // too high to be a ground contact
    if (feet.every((f) => Math.abs(f.x - c.x) >= bw * 0.3)) feet.push(c);
  }
  feet.sort((p, q) => p.x - q.x);

  // border contact = the photo cuts the vehicle off
  const touch = { left: 0, right: 0, top: 0, bottom: 0 };
  for (let y = 0; y < h; y++) { if (alpha[y * w] > 128) touch.left++; if (alpha[y * w + w - 1] > 128) touch.right++; }
  for (let x = 0; x < w; x++) { if (alpha[x] > 128) touch.top++; if (alpha[(h - 1) * w + x] > 128) touch.bottom++; }
  const cutOff = Object.entries(touch).filter(([k, n]) => n > ((k === "left" || k === "right") ? h : w) * 0.004).map(([k]) => k);

  // low-resolution structure: components, enclosed holes, see-through glass
  const s = Math.min(1, 640 / Math.max(w, h)), sw = Math.max(1, Math.round(w * s)), sh = Math.max(1, Math.round(h * s));
  const small = new Uint8Array(sw * sh), semi = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const a = alpha[Math.min(h - 1, Math.floor(y / s)) * w + Math.min(w - 1, Math.floor(x / s))];
    small[y * sw + x] = a > 128 ? 1 : 0; semi[y * sw + x] = a >= 20 && a <= 235 ? 1 : 0;
  }
  const label = new Int32Array(sw * sh).fill(-1), sizes = [], boxes = [];
  const stack = [];
  for (let i = 0; i < small.length; i++) {
    if (!small[i] || label[i] >= 0) continue;
    const id = sizes.length; let n = 0, bx0 = sw, by0 = sh, bx1 = 0, by1 = 0;
    stack.push(i); label[i] = id;
    while (stack.length) {
      const j = stack.pop(); n++;
      const jx = j % sw, jy = (j - jx) / sw;
      if (jx < bx0) bx0 = jx; if (jx > bx1) bx1 = jx; if (jy < by0) by0 = jy; if (jy > by1) by1 = jy;
      for (const k of [j - 1, j + 1, j - sw, j + sw]) {
        if (k < 0 || k >= small.length || (k === j - 1 && jx === 0) || (k === j + 1 && jx === sw - 1)) continue;
        if (small[k] && label[k] < 0) { label[k] = id; stack.push(k); }
      }
    }
    sizes.push(n); boxes.push([bx0 / s, by0 / s, (bx1 + 1) / s, (by1 + 1) / s].map(Math.round));
  }
  const main = sizes.indexOf(Math.max(...sizes));
  const fragments = sizes.map((n, i) => ({ i, share: n / sizes[main], box: boxes[i] }))
    .filter((f) => f.i !== main && f.share > 0.003).sort((p, q) => q.share - p.share)
    .map(({ share, box }) => ({ share: +share.toFixed(4), box }));

  // flood the outside; whatever background is not reachable from the border lies inside the silhouette
  const outside = new Uint8Array(sw * sh);
  const q = [];
  for (let x = 0; x < sw; x++) { q.push(x, (sh - 1) * sw + x); }
  for (let y = 0; y < sh; y++) { q.push(y * sw, y * sw + sw - 1); }
  while (q.length) {
    const j = q.pop();
    if (j < 0 || j >= small.length || outside[j] || small[j]) continue;
    outside[j] = 1;
    const jx = j % sw;
    if (jx > 0) q.push(j - 1); if (jx < sw - 1) q.push(j + 1); q.push(j - sw, j + sw);
  }
  let filled = 0, holes = 0, semiInside = 0;
  for (let i = 0; i < small.length; i++) {
    if (outside[i]) continue;
    filled++;
    if (!small[i]) holes++;
    // interior semi-transparency (not the outline): at least 2 px from the outside region
    const ix = i % sw;
    if (semi[i] && ix > 1 && ix < sw - 2 && !outside[i - 1] && !outside[i + 1] && !outside[i - 2] && !outside[i + 2]
        && !outside[i - sw] && !outside[i + sw]) semiInside++;
  }
  return {
    empty: false, bbox: { x0, y0, x1, y1, bw, bh }, bottom, feet, cutOff, fragments,
    holeShare: filled ? holes / filled : 0, glassShare: filled ? semiInside / filled : 0,
    solidPixels: solid, partialPixels: partial, areaShare: (bw * bh) / (w * h),
  };
}

/** Ground line under the vehicle (y per column), from the tyre contacts; hugs the body outside the wheelbase. */
export function groundLine(geo, w) {
  const { bbox, bottom, feet } = geo;
  const g = new Float32Array(w);
  const bh = bbox.bh;
  if (feet.length >= 2) {
    const [a, b] = feet[0].x < feet[1].x ? feet : [feet[1], feet[0]];
    const k = (b.y - a.y) / Math.max(1, b.x - a.x);
    for (let x = 0; x < w; x++) g[x] = a.y + k * (x - a.x);
    for (let x = 0; x < w; x++) {
      if (bottom[x] < 0) continue;
      g[x] = x < a.x || x > b.x ? Math.min(g[x], bottom[x] + 0.03 * bh) : Math.min(g[x], bottom[x] + 0.15 * bh);
      g[x] = Math.max(g[x], bottom[x]);
    }
  } else {
    const gy = feet[0]?.y ?? bbox.y1;
    for (let x = 0; x < w; x++) g[x] = bottom[x] >= 0 ? Math.max(bottom[x], Math.min(gy, bottom[x] + 0.03 * bh)) : gy;
  }
  return g;
}

// ----------------------------------------------------------------------------------------------- framing
/** Canvas (in original coordinates) around the vehicle: 4:3, vehicle ~78% of the width, no scaling of the vehicle. */
export function planFrame(geo, w, h, opts = {}) {
  const { bbox, feet, cutOff } = geo;
  const fill = opts.fill ?? 0.78, aspect = opts.aspect ?? 4 / 3, groundAt = opts.groundAt ?? 0.84;
  const minMargin = opts.minMargin ?? 0.05; // share of the frame kept free around the vehicle on every uncut side
  // keep box: the vehicle plus detached parts close to it (antenna tips, roof boxes, mirrors, spare wheels)
  const keep = { x0: bbox.x0, y0: bbox.y0, x1: bbox.x1, y1: bbox.y1 };
  const nearX = bbox.bw * 0.03, nearY = bbox.bh * 0.03;
  for (const f of geo.fragments ?? []) {
    if (f.share > 0.25) continue; // a second vehicle is flagged, never framed in
    const [fx0, fy0, fx1, fy1] = f.box;
    if (fx1 < bbox.x0 - nearX || fx0 > bbox.x1 + nearX || fy1 < bbox.y0 - nearY || fy0 > bbox.y1 + nearY) continue;
    keep.x0 = Math.min(keep.x0, fx0); keep.y0 = Math.min(keep.y0, fy0);
    keep.x1 = Math.max(keep.x1, fx1); keep.y1 = Math.max(keep.y1, fy1);
  }
  const kw = keep.x1 - keep.x0, kh = keep.y1 - keep.y0;
  const gy = feet.length ? Math.max(...feet.map((f) => f.y)) : keep.y1;
  let W = Math.round(kw / fill), H = Math.round(W / aspect);
  const above = gy - keep.y0; // vehicle height above ground
  if (above > H * groundAt * 0.86) { H = Math.round(above / (groundAt * 0.86)); W = Math.round(H * aspect); }
  // headroom (v6): a tall vehicle (pickup, van, high camera) may not fill more than this share of the height
  if (opts.maxHeightShare && kh > H * opts.maxHeightShare) { H = Math.round(kh / opts.maxHeightShare); W = Math.round(H * aspect); }
  let ox = Math.round((keep.x0 + keep.x1) / 2 - W / 2), oy = Math.round(gy - H * groundAt);
  // hard guarantee: nothing of the vehicle is cropped and every uncut side keeps a margin;
  // grow the frame (keeping the aspect) until the keep box fits, then re-centre
  const also = opts.alsoShow; // e.g. the shadow: shown whole, with a small margin, but never used to size the vehicle
  for (let i = 0; i < 40; i++) {
    const mx = Math.round(W * minMargin), my = Math.round(H * minMargin);
    const okL = cutOff.includes("left") || keep.x0 - ox >= mx, okR = cutOff.includes("right") || ox + W - keep.x1 >= mx;
    const okT = cutOff.includes("top") || keep.y0 - oy >= my, okB = cutOff.includes("bottom") || oy + H - keep.y1 >= my;
    const am = Math.round(W * 0.02);
    // the shadow's dark core is kept inside the frame, but never at the price of a small vehicle (>= 62% of the width)
    const okAlso = !also || (also.x0 - ox >= am && ox + W - also.x1 >= am && oy + H - also.y1 >= am) || kw / W < (opts.minVehicleShare ?? 0.62);
    if (okL && okR && okT && okB && okAlso) break;
    W = Math.round(W * 1.05); H = Math.round(W / aspect);
    ox = Math.round((keep.x0 + keep.x1) / 2 - W / 2);
    const needB = oy + H - keep.y1 < my; // keep the floor position unless the bottom margin itself is short
    oy = needB ? Math.round(keep.y1 + Math.round(H * minMargin) - H) : Math.round(gy - H * groundAt);
    if (keep.y0 - oy < Math.round(H * minMargin)) oy = Math.round(keep.y0 - H * minMargin);
  }
  // a cut-off side stays flush with the frame edge (the missing part is never invented)
  if (cutOff.includes("left")) ox = 0;
  if (cutOff.includes("right")) ox = w - W;
  if (cutOff.includes("bottom")) oy = h - H;
  if (cutOff.includes("top")) oy = 0;
  return { ox, oy, W, H, keep };
}

/** External shadow layer (original coordinates, darkness 0..255) mapped into the frame; 0 outside the photo. */
function externalShadow(frame, dark, w, h, ext) {
  // ext: { w, h, ox, oy } = the shadow canvas size and where the photo's (0,0) sits on it (padded requests)
  const cw = ext?.w ?? w, ch = ext?.h ?? h, cx = ext?.ox ?? 0, cy = ext?.oy ?? 0;
  const { ox, oy, W, H } = frame;
  const sh = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = x + ox + cx, sy = y + oy + cy;
    if (sx >= 0 && sy >= 0 && sx < cw && sy < ch) sh[y * W + x] = dark[sy * cw + sx] / 255;
  }
  // a shadow tail that runs past the frame fades out softly instead of ending in a straight line
  const f = Math.max(6, Math.min(W, H) * 0.04);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (!sh[i]) continue;
    const e = Math.min(x, y, W - 1 - x, H - 1 - y); if (e < f) sh[i] *= smooth(0, f, e);
  }
  return sh;
}

/** Bounding box (photo coordinates) of the visible part of a shadow layer. */
function shadowBox(dark, cw, ch, cx, cy, min = 40) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (dark[y * cw + x] >= min) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? undefined : { x0: x0 - cx, y0: y0 - cy, x1: x1 - cx, y1: y1 - cy };
}

/** Vehicle pixels (any visible coverage inside the vehicle's keep box) that fall outside the frame: must be 0. */
export function croppedByFrame(alpha, w, h, frame, minAlpha = 16) {
  const { ox, oy, W, H, keep } = frame;
  const k = keep ?? { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
  let n = 0;
  for (let y = Math.max(0, k.y0); y <= Math.min(h - 1, k.y1); y++) for (let x = Math.max(0, k.x0); x <= Math.min(w - 1, k.x1); x++) {
    if (alpha[y * w + x] < minAlpha) continue;
    if (x < ox || y < oy || x >= ox + W || y >= oy + H) n++;
  }
  return n;
}

// ----------------------------------------------------------------------------------------------- studio rendering
/** Empty studio for this camera, drawn on the canvas (canvas coordinates). Returns Float32 RGB [0..255]. */
export function renderStudio(frame, geo, g, params, seed = 7) {
  const { ox, oy, W, H } = frame, { bbox } = geo;
  const gy = (geo.feet.length ? geo.feet.reduce((s, f) => s + f.y, 0) / geo.feet.length : bbox.y1) - oy;
  let horizon = clamp(gy - (params.horizonAbove ?? 0.58) * bbox.bh, H * 0.18, H * 0.72);
  // gallery harmony: pull the studio horizon toward the set's common height, keeping part of this angle's own
  // camera-height difference (opts.horizonBlend 0..1, default 0.75)
  if (params.horizonFrac) { const b = params.horizonBlend ?? 0.75; horizon = clamp(horizon * (1 - b) + params.horizonFrac * H * b, H * 0.18, Math.min(H * 0.72, gy - bbox.bh * 0.15)); }
  const cx = (bbox.x0 + bbox.x1) / 2 - ox, bw = bbox.bw;
  const wall = params.wall, wallTop = params.wallTop ?? params.wall, fn = params.floorNear, ff = params.floorFar;
  const coveH = Math.max(2, (params.cove ?? 0.04) * H);
  const out = new Float32Array(W * H * 3), r = rng(seed);
  // optional surface texture (plaster wall, concrete floor), scaled to the vehicle so it looks the same at any resolution;
  // computed at reduced size for speed
  const tex = params.texture;
  let wallN = null, floorN = null, ts = 1, TW = W, TH = H;
  if (tex) {
    ts = Math.min(1, 1400 / Math.max(W, H)); TW = Math.max(2, Math.round(W * ts)); TH = Math.max(2, Math.round(H * ts));
    const cell = Math.max(4, bw * ts * (tex.scale ?? 0.08));
    wallN = valueNoise(TW, TH, cell, 4, seed + 11);
    floorN = valueNoise(TW, TH, cell * 0.7, 4, seed + 29, 0.35); // floor texture foreshortened
  }
  for (let y = 0; y < H; y++) {
    const tWall = y / Math.max(1, horizon); // wall: lighter at the top
    const tFloor = clamp((y - horizon) / Math.max(1, H - horizon), 0, 1); // floor: perspective gradient
    const pf = Math.pow(tFloor, 0.7);
    const blend = smooth(horizon - coveH, horizon + coveH, y); // the cove: wall bends into floor
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const dx = (x - cx) / (bw * 0.9), dyw = (y - horizon * 0.15) / H;
      const spot = Math.exp(-(dx * dx * 0.5 + dyw * dyw * 1.5)) * 0.06; // soft top-centre light on the wall
      const pdx = (x - cx) / (bw * 0.75), pdy = (y - gy) / (Math.max(8, (H - horizon) * 0.45));
      const pool = Math.exp(-(pdx * pdx + pdy * pdy)) * (params.pool ?? 0.1); // light pool around the car
      const grain = (params.grain ?? 1.2) * r();
      let tw = 0, tf = 0;
      if (wallN) { const ti = Math.min(TH - 1, Math.round(y * ts)) * TW + Math.min(TW - 1, Math.round(x * ts)); tw = wallN[ti] * (tex.wall ?? 0); tf = floorN[ti] * (tex.floor ?? 0) * (0.4 + 0.6 * pf); }
      for (let c = 0; c < 3; c++) {
        const wv = (wallTop[c] + (wall[c] - wallTop[c]) * clamp(tWall, 0, 1)) * (1 + spot) + tw;
        const fv = (ff[c] + (fn[c] - ff[c]) * pf) * (1 + pool) + tf;
        out[i + c] = wv * (1 - blend) + fv * blend + grain;
      }
    }
  }
  return { bg: out, horizon, gy };
}

/** Floor reflection: the vehicle mirrored about the ground line, faded and softened. Background layer only. */
async function addReflection(bg, frame, rgb, alpha, w, h, g, geo, gloss) {
  if (!gloss) return;
  const { ox, oy, W, H } = frame, bh = geo.bbox.bh;
  const refl = new Float32Array(W * H * 3), wgt = new Float32Array(W * H);
  const fade = 0.08 * bh;
  for (let x = Math.max(geo.bbox.x0, ox); x <= Math.min(geo.bbox.x1, ox + W - 1); x++) {
    const gl = g[x];
    for (let d = 1; d < Math.min(bh * 0.35, H); d++) {
      const sy = Math.round(gl - d), ty = Math.round(gl + d) - oy;
      if (sy < 0 || ty < 0 || ty >= H) continue;
      const a = alpha[sy * w + x] / 255;
      if (a <= 0) continue;
      const k = a * Math.exp(-d / fade), ti = ty * W + (x - ox), si = (sy * w + x) * 3;
      refl[ti * 3] = rgb[si] * k; refl[ti * 3 + 1] = rgb[si + 1] * k; refl[ti * 3 + 2] = rgb[si + 2] * k; wgt[ti] = k;
    }
  }
  const sig = Math.max(1, bh * 0.006);
  for (let c = 0; c < 3; c++) {
    const ch = new Float32Array(W * H);
    for (let i = 0; i < ch.length; i++) ch[i] = refl[i * 3 + c];
    blur(ch, W, H, sig, sig * 1.6);
    for (let i = 0; i < ch.length; i++) refl[i * 3 + c] = ch[i];
  }
  blur(wgt, W, H, sig, sig * 1.6);
  for (let i = 0; i < W * H; i++) {
    const k = wgt[i] * gloss;
    if (k <= 0) continue;
    for (let c = 0; c < 3; c++) {
      const reflected = wgt[i] > 1e-4 ? refl[i * 3 + c] / wgt[i] : 0;
      bg[i * 3 + c] = bg[i * 3 + c] * (1 - k) + reflected * k;
    }
  }
}

/** Shadow map in canvas coordinates: underbody/ground contact shadow, soft ambient occlusion, tyre contact patches. */
export async function shadowMap(frame, geo, g, strength) {
  const { ox, oy, W, H } = frame, { bbox, bottom } = geo, bw = bbox.bw, bh = bbox.bh;
  const s = Math.min(1, 900 / Math.max(W, H)), sw = Math.max(1, Math.round(W * s)), sh = Math.max(1, Math.round(H * s));
  const fp = new Float32Array(sw * sh);
  for (let x = bbox.x0; x <= bbox.x1; x++) {
    if (bottom[x] < 0) continue;
    const cx = Math.round((x - ox) * s); if (cx < 0 || cx >= sw) continue;
    const t0 = Math.round((bottom[x] - 0.01 * bh - oy) * s), t1 = Math.round((g[x] + 0.012 * bh - oy) * s);
    for (let y = Math.max(0, t0); y <= Math.min(sh - 1, t1); y++) fp[y * sw + cx] = 1;
  }
  const amb = blur(Float32Array.from(fp), sw, sh, 0.035 * bw * s, 0.014 * bw * s);
  const core = blur(Float32Array.from(fp), sw, sh, 0.008 * bw * s, 0.0035 * bw * s);
  const contact = new Float32Array(sw * sh);
  for (const f of geo.feet) {
    const fx = (f.x - ox) * s, fy = (f.y - oy) * s, rx = 0.05 * bw * s, ry = Math.max(1, 0.008 * bw * s);
    for (let y = Math.max(0, Math.floor(fy - 4 * ry)); y < Math.min(sh, fy + 4 * ry); y++)
      for (let x = Math.max(0, Math.floor(fx - 3 * rx)); x < Math.min(sw, fx + 3 * rx); x++) {
        const v = Math.exp(-(((x - fx) / rx) ** 2 + ((y - fy) / ry) ** 2));
        contact[y * sw + x] = Math.max(contact[y * sw + x], v * 0.75);
      }
  }
  const m = new Float32Array(sw * sh);
  for (let i = 0; i < m.length; i++) {
    const v = 1 - (1 - amb[i] * 0.55) * (1 - core[i] * 0.75) * (1 - contact[i]);
    m[i] = clamp(v * strength, 0, 0.94);
  }
  return sw === W && sh === H ? m : resizeMap(m, sw, sh, W, H);
}

// ----------------------------------------------------------------------------------------------- compositing
/** The original photo's own background colour near each pixel: average of fully uncovered pixels (alpha 0) in a
 *  window, on a grid reduced by f, sampled bilinearly. Returns { at(x, y, c) } giving -1 where none is near. */
export function localBackground(rgb, alpha, w, h, f = 4) {
  const gw = Math.ceil(w / f), gh = Math.ceil(h / f), sum = new Float32Array(gw * gh * 3), cnt = new Float32Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (alpha[i] !== 0) continue;
    const g = ((y / f) | 0) * gw + ((x / f) | 0); cnt[g]++; sum[g * 3] += rgb[i * 3]; sum[g * 3 + 1] += rgb[i * 3 + 1]; sum[g * 3 + 2] += rgb[i * 3 + 2]; }
  // spread into the vehicle's edge band: 3 passes of a 3x3 average over cells, keeping the known cells
  for (let pass = 0; pass < 3; pass++) {
    const s2 = Float32Array.from(sum), c2 = Float32Array.from(cnt);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) { const g = gy * gw + gx; if (cnt[g] > 0) continue;
      let n = 0, r = 0, gg = 0, b = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = gx + dx, yy = gy + dy; if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
        const k = yy * gw + xx; if (cnt[k] > 0) { n += cnt[k]; r += sum[k * 3]; gg += sum[k * 3 + 1]; b += sum[k * 3 + 2]; } }
      if (n) { c2[g] = n; s2[g * 3] = r; s2[g * 3 + 1] = gg; s2[g * 3 + 2] = b; } }
    sum.set(s2); cnt.set(c2);
  }
  return { at(x, y, c) { const g = Math.min(gh - 1, (y / f) | 0) * gw + Math.min(gw - 1, (x / f) | 0); return cnt[g] > 0 ? sum[g * 3 + c] / cnt[g] : -1; } };
}

/**
 * Builds the studio photograph. Returns the output buffer plus measurements.
 * @param {{rgb:Uint8Array,w:number,h:number}} img original pixels
 * @param {Uint8Array} alpha mask (same size)
 * @param {object} params background preset parameters
 */
export async function compose(img, alpha, params, opts = {}) {
  const { rgb, w, h } = img;
  const geo = analyzeMask(alpha, rgb, w, h);
  if (geo.empty) throw new Error("The mask contains no vehicle.");
  const g = groundLine(geo, w);
  const frame = planFrame(geo, w, h, opts);
  const { bg, horizon } = renderStudio(frame, geo, g, opts.horizonFrac ? { ...params, horizonFrac: opts.horizonFrac, horizonBlend: opts.horizonBlend } : params, opts.seed ?? 7);
  await addReflection(bg, frame, rgb, alpha, w, h, g, geo, params.gloss ?? 0);
  // shadow: our own, or an external shadow layer (e.g. Photoroom's AI shadow isolated from its cutout), given in
  // original-image coordinates as darkness 0..255
  const sh = opts.shadowDark ? externalShadow(frame, opts.shadowDark, w, h, opts.shadowCanvas) : await shadowMap(frame, geo, g, params.shadow ?? 0.8);
  // colour used for PARTLY covered pixels (edges, glass): the original by default, or a refined edge colour
  const edge = opts.edgeRgb ?? rgb;
  const { ox, oy, W, H } = frame;
  const out = new Uint8Array(W * H * 3);
  // edge decontamination (v5.1): a partly covered edge pixel is a mix of the vehicle and the OLD background; swap the
  // old background's share for the new one: out = C + (1 - a)(newBg - oldBg). oldBg = the original's own background
  // next to the edge (normalized average of fully uncovered pixels around it). Fully covered pixels are never touched.
  const oldBg = opts.decontaminate ? localBackground(rgb, alpha, w, h, Math.max(4, Math.round(Math.max(w, h) / 600))) : null;
  let preserved = 0, changed = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, o = i * 3, sx = x + ox, sy = y + oy;
    const shade = 1 - sh[i];
    const inside = sx >= 0 && sy >= 0 && sx < w && sy < h;
    const a = inside ? alpha[sy * w + sx] : 0;
    if (a >= PROTECT) { // vehicle pixel: copied as is
      const si = (sy * w + sx) * 3;
      out[o] = rgb[si]; out[o + 1] = rgb[si + 1]; out[o + 2] = rgb[si + 2];
      continue;
    }
    for (let c = 0; c < 3; c++) {
      const b = clamp(Math.round(bg[o + c] * shade), 0, 255);
      if (a === 0) { out[o + c] = b; continue; }
      if (oldBg && !opts.edgeRgb) { // original edge colour with the old background's share replaced by the new one
        const si = (sy * w + sx) * 3 + c, ob = oldBg.at(sx, sy, c);
        out[o + c] = ob < 0 ? Math.round((a * edge[si] + (255 - a) * b) / 255) : clamp(Math.round(rgb[si] + ((255 - a) / 255) * (b - ob)), 0, 255);
      } else out[o + c] = Math.round((a * edge[(sy * w + sx) * 3 + c] + (255 - a) * b) / 255);
    }
  }
  // verify: every fully-covered vehicle pixel that falls inside the frame is bit-identical to the original
  let inFrame = 0;
  for (let sy = Math.max(0, oy); sy < Math.min(h, oy + H); sy++) for (let sx = Math.max(0, ox); sx < Math.min(w, ox + W); sx++) {
    const ai = sy * w + sx;
    if (alpha[ai] < PROTECT) continue;
    inFrame++;
    const o = ((sy - oy) * W + (sx - ox)) * 3, si = ai * 3;
    if (out[o] === rgb[si] && out[o + 1] === rgb[si + 1] && out[o + 2] === rgb[si + 2]) preserved++; else changed++;
  }
  return { out, W, H, frame, geo, g, horizon, oldBg, preservation: { vehiclePixels: geo.solidPixels, inFrame, preserved, changed,
    outsideFrame: geo.solidPixels - inFrame, croppedByFrame: croppedByFrame(alpha, w, h, frame) } };
}

// ----------------------------------------------------------------------------------------------- inspection
export const FLAW_TYPES = {
  vehicle_cut_off: "Vehicle is cut off by the original photo",
  extra_objects: "Other objects kept with the vehicle (people, vehicles, signs, poles)",
  second_vehicle: "A second vehicle is part of the mask",
  see_through_glass: "Glass is partly transparent: the old background may show through the windows",
  upper_body_changed: "Local corrections removed part of the upper body (roof, rails, antenna, mirrors?)",
  tyre_changed: "Local corrections removed part of a tyre",
  holes: "Holes inside the vehicle outline (cut-out windows or missing parts)",
  edge_halo: "Edges carry colour from the old background (halo/fringe risk)",
  ground_contact_estimated: "Tyre contact could not be confirmed; shadow and floor position are estimated",
  low_resolution: "Result is below 1600 px wide (too small for most listing sites)",
  vehicle_small: "Vehicle covers a small part of the photo (low detail after framing)",
  mask_resized: "Mask size did not match the photo and was resized",
  uncertain_mask: "Photoroom reported an uncertain cutout",
  sandbox_watermark: "Made from a Photoroom sandbox result: test only, never deliverable",
  preservation_failed: "Vehicle pixels differ from the original",
  cropped_by_frame: "Part of the vehicle or its accessories falls outside the studio frame",
};

export function inspect({ geo, preservation, W, H, alpha, rgb, w, h, frame, bgFn, maskInfo, oldBg }) {
  const flags = [];
  const add = (code, severity, detail) => flags.push({ code, severity, label: FLAW_TYPES[code], detail });
  if (preservation.changed > 0) add("preservation_failed", "critical", `${preservation.changed} vehicle pixels changed`);
  if (preservation.croppedByFrame > 0) add("cropped_by_frame", "critical", `${preservation.croppedByFrame} mask pixels outside the frame`);
  if (geo.cutOff.length) add("vehicle_cut_off", "critical", `touches the ${geo.cutOff.join(", ")} edge`);
  const big = geo.fragments.filter((f) => f.share > 0.25);
  if (big.length) add("second_vehicle", "critical", `${big.length} large separate region(s)`);
  const small = geo.fragments.filter((f) => f.share <= 0.25);
  if (small.length) add("extra_objects", small.some((f) => f.share > 0.01) ? "critical" : "warning",
    `${small.length} separate region(s), largest ${(small[0].share * 100).toFixed(1)}% of the vehicle`);
  if (geo.glassShare > 0.03) add("see_through_glass", "warning", `${(geo.glassShare * 100).toFixed(1)}% of the outline is semi-transparent`);
  if (geo.holeShare > 0.01) add("holes", "warning", `${(geo.holeShare * 100).toFixed(1)}% of the outline is empty`);
  const halo = edgeHalo(alpha, rgb, w, h, frame, bgFn, oldBg);
  // with edge decontamination the score is the RESIDUAL (how far the old-background estimate is off), not the risk
  if (halo.score > 12) add("edge_halo", "warning", `score ${halo.score.toFixed(0)}${oldBg ? " (residual after decontamination)" : ""}: check the "worst edge" close-up`);
  if (geo.feet.length < 2 || geo.feet.some((f) => !f.tyreLike)) add("ground_contact_estimated", "warning",
    `${geo.feet.length} contact point(s) found${geo.feet.some((f) => !f.tyreLike) ? ", not clearly a tyre" : ""}`);
  if (W < 1600) add("low_resolution", "warning", `${W}×${H}`);
  if (geo.bbox.bw < w * 0.35) add("vehicle_small", "warning", `${Math.round((geo.bbox.bw / w) * 100)}% of photo width`);
  if (maskInfo?.resized) add("mask_resized", "warning", `mask ${maskInfo.maskW}×${maskInfo.maskH} vs photo ${w}×${h}`);
  if (maskInfo?.uncertainty != null && maskInfo.uncertainty > 0.3) add("uncertain_mask", "warning", `score ${maskInfo.uncertainty}`);
  if (maskInfo?.sandbox) add("sandbox_watermark", "warning", "Photoroom sandbox");
  const verdict = flags.some((f) => f.severity === "critical") ? "flagged_critical" : flags.length ? "flagged" : "no_automatic_findings";
  return { flags, verdict, halo };
}

/** Fringe risk: partly-covered edge pixels still contain the OLD background. Where the old background (nearest fully
 *  transparent pixel on the same row) differs from the new one, that leftover shows as a light or dark outline. */
function edgeHalo(alpha, rgb, w, h, frame, bgFn, oldBg = null) {
  let sum = 0, n = 0, best = { v: -1, x: 0, y: 0 };
  const cell = Math.max(24, Math.round(Math.max(w, h) / 40)), cells = new Map();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = alpha[y * w + x];
    if (a < 30 || a > 225) continue;
    let old = null;
    for (let d = 1; d < 40 && !old; d++) for (const sx of [x - d, x + d]) {
      if (sx >= 0 && sx < w && alpha[y * w + sx] === 0) { const j = (y * w + sx) * 3; old = [rgb[j], rgb[j + 1], rgb[j + 2]]; break; }
    }
    if (!old) continue;
    let d;
    if (oldBg && oldBg.at(x, y, 0) >= 0) { // residual: the old background actually next to the edge vs the estimate removed
      const e = [oldBg.at(x, y, 0), oldBg.at(x, y, 1), oldBg.at(x, y, 2)];
      d = Math.abs(luma(old[0], old[1], old[2]) - luma(e[0], e[1], e[2])) * (1 - a / 255);
    } else { const b = bgFn(x, y); d = Math.abs(luma(old[0], old[1], old[2]) - luma(b[0], b[1], b[2])) * (1 - a / 255); }
    sum += d; n++;
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    cells.set(key, (cells.get(key) ?? 0) + d);
  }
  for (const [k, v] of cells) if (v > best.v) { const [cx, cy] = k.split(",").map(Number); best = { v, x: cx * cell + cell / 2, y: cy * cell + cell / 2 }; }
  return { score: n ? sum / n : 0, edgePixels: n, worst: best.v > 0 ? { x: Math.round(best.x), y: Math.round(best.y) } : null };
}

// ----------------------------------------------------------------------------------------------- detail crops
/** Side-by-side original | result crops of the places most likely to show flaws. */
export async function detailCrops(img, out, W, H, frame, geo, halo, dir) {
  const { rgb, w, h } = img, { ox, oy } = frame, { bbox } = geo;
  const spots = [];
  geo.feet.forEach((f, i) => spots.push({ name: `tyre-${i + 1}`, x: f.x, y: f.y - bbox.bh * 0.12, size: bbox.bh * 0.45 }));
  spots.push({ name: "roofline-mirrors", x: bbox.x0 + bbox.bw * 0.35, y: bbox.y0 + bbox.bh * 0.25, size: bbox.bh * 0.55 });
  if (halo.worst) spots.push({ name: "worst-edge", x: halo.worst.x, y: halo.worst.y, size: bbox.bh * 0.3 });
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const s of spots) {
    const sz = Math.max(48, Math.round(s.size));
    const left = clamp(Math.round(s.x - sz / 2), 0, Math.max(0, w - sz)), top = clamp(Math.round(s.y - sz / 2), 0, Math.max(0, h - sz));
    const cw = Math.min(sz, w - left), chh = Math.min(sz, h - top);
    const a = await sharp(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.length), { raw: { width: w, height: h, channels: 3 } })
      .extract({ left, top, width: cw, height: chh }).resize(420, 420, { fit: "contain", background: "#ffffff" }).raw().toBuffer();
    const l2 = left - ox, t2 = top - oy;
    const okOut = l2 >= 0 && t2 >= 0 && l2 + cw <= W && t2 + chh <= H;
    const b = okOut
      ? await sharp(Buffer.from(out.buffer, out.byteOffset, out.length), { raw: { width: W, height: H, channels: 3 } })
        .extract({ left: l2, top: t2, width: cw, height: chh }).resize(420, 420, { fit: "contain", background: "#ffffff" }).raw().toBuffer()
      : Buffer.alloc(420 * 420 * 3, 255);
    const file = path.join(dir, `${s.name}.jpg`);
    await sharp({ create: { width: 850, height: 420, channels: 3, background: "#ffffff" } })
      .composite([{ input: a, raw: { width: 420, height: 420, channels: 3 }, left: 0, top: 0 },
        { input: b, raw: { width: 420, height: 420, channels: 3 }, left: 430, top: 0 }])
      .jpeg({ quality: 88 }).toFile(file);
    files.push({ name: s.name, file });
  }
  return files;
}

// ----------------------------------------------------------------------------------------------- full job
/**
 * originalPath + maskPath -> outDir/{result.jpg, preview.jpg, crops/*.jpg, report.json}
 */
export async function runComposite({ originalPath, maskPath, params, outDir, maskInfo = {}, opts = {} }) {
  const t0 = Date.now();
  const img = await loadRgb(originalPath);
  const m = await loadMask(maskPath, img.w, img.h);
  const o2 = { ...opts };
  if (opts.shadowDarkPath) {
    const metaFile = opts.shadowDarkPath.replace(/\.png$/, ".json");
    const ext = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, "utf8")) : null;
    if (ext) { // shadow canvas larger than the photo (padded request): load as is, no resize
      const b = await sharp(opts.shadowDarkPath).extractChannel(0).raw().toBuffer();
      o2.shadowDark = new Uint8Array(b.buffer, b.byteOffset, b.length); o2.shadowCanvas = ext;
    } else o2.shadowDark = (await loadMask(opts.shadowDarkPath, img.w, img.h)).alpha;
    // gallery harmony: one studio light for the whole set. Only the shadow drawn on the studio floor is scaled
    // (never the vehicle); gain limited to 0.7-1.5 so a shadow is evened out, not invented or erased.
    if (opts.shadowGain && opts.shadowGain !== 1) { const g = Math.min(1.5, Math.max(0.7, opts.shadowGain));
      const sd = new Uint8Array(o2.shadowDark.length); for (let i = 0; i < sd.length; i++) sd[i] = Math.min(255, Math.round(o2.shadowDark[i] * g)); o2.shadowDark = sd; }
    if (opts.showShadow !== false) o2.alsoShow = shadowBox(o2.shadowDark, ext?.w ?? img.w, ext?.h ?? img.h, ext?.ox ?? 0, ext?.oy ?? 0, 90);
  }
  if (opts.edgeRgbPath) o2.edgeRgb = (await loadRgb(opts.edgeRgbPath)).rgb;
  delete o2.shadowDarkPath; delete o2.edgeRgbPath; delete o2.shadowGain;
  const res = await compose(img, m.alpha, params, o2);
  const { out, W, H, frame } = res;
  // background colour at an original-image pixel (for the halo measure): re-render cheaply from the output where
  // available, else the frame's mean background
  const bgFn = (x, y) => {
    const cx = x - frame.ox, cy = y - frame.oy;
    if (cx >= 0 && cy >= 0 && cx < W && cy < H) {
      // sample the nearest pure-background output pixel to the left/right on this row
      for (let d = 1; d < 40; d++) for (const s of [cx - d, cx + d]) {
        if (s < 0 || s >= W) continue;
        const sx = s + frame.ox;
        if (sx < 0 || sx >= img.w || m.alpha[y * img.w + sx] === 0) { const o = (cy * W + s) * 3; return [out[o], out[o + 1], out[o + 2]]; }
      }
    }
    return params.wall;
  };
  const insp = inspect({ ...res, alpha: m.alpha, rgb: img.rgb, w: img.w, h: img.h, bgFn, maskInfo: { ...maskInfo, ...m } });
  fs.mkdirSync(outDir, { recursive: true });
  const buf = Buffer.from(out.buffer, out.byteOffset, out.length);
  const resultFile = path.join(outDir, "result.jpg");
  await sharp(buf, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4", mozjpeg: false }).toFile(resultFile);
  const losslessFile = path.join(outDir, "result.png");
  await sharp(buf, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 6 }).toFile(losslessFile);
  const crops = await detailCrops(img, out, W, H, frame, res.geo, insp.halo, path.join(outDir, "crops"));
  const report = {
    engine: ENGINE_VERSION, ms: Date.now() - t0, original: { w: img.w, h: img.h }, output: { w: W, h: H }, frame,
    preservation: res.preservation, feet: res.geo.feet, cutOff: res.geo.cutOff, fragments: res.geo.fragments,
    glassShare: res.geo.glassShare, holeShare: res.geo.holeShare, horizon: Math.round(res.horizon),
    flags: insp.flags, verdict: insp.verdict, halo: { score: +insp.halo.score.toFixed(1), worst: insp.halo.worst },
    crops: crops.map((c) => ({ name: c.name, file: path.basename(c.file) })),
    files: { result: "result.jpg", lossless: "result.png" },
  };
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 1));
  return report;
}

/** Empty studio for a photo (used as the background for Photoroom's own compositing, for comparison). */
export async function renderEmptyStudioFor({ originalPath, maskPath, params, outFile }) {
  const img = await loadRgb(originalPath);
  const m = await loadMask(maskPath, img.w, img.h);
  const geo = analyzeMask(m.alpha, img.rgb, img.w, img.h);
  const g = groundLine(geo, img.w);
  const frame = { ox: 0, oy: 0, W: img.w, H: img.h };
  const { bg } = renderStudio(frame, geo, g, params);
  const u8 = new Uint8Array(bg.length);
  for (let i = 0; i < bg.length; i++) u8[i] = clamp(Math.round(bg[i]), 0, 255);
  await sharp(Buffer.from(u8.buffer), { raw: { width: img.w, height: img.h, channels: 3 } }).jpeg({ quality: 92 }).toFile(outFile);
  return outFile;
}

/** For a third-party composite (same size as the original): how much the vehicle pixels changed. */
export async function measurePreservation({ originalPath, maskPath, resultPath }) {
  const img = await loadRgb(originalPath);
  const m = await loadMask(maskPath, img.w, img.h);
  const meta = await sharp(resultPath).metadata();
  if (meta.width !== img.w || meta.height !== img.h) return { comparable: false, reason: `result is ${meta.width}×${meta.height}, original ${img.w}×${img.h}` };
  const r = await loadRgb(resultPath);
  let n = 0, changed = 0, sumDiff = 0, maxDiff = 0;
  for (let i = 0; i < m.alpha.length; i++) {
    if (m.alpha[i] < PROTECT) continue;
    n++;
    const d = Math.max(Math.abs(r.rgb[i * 3] - img.rgb[i * 3]), Math.abs(r.rgb[i * 3 + 1] - img.rgb[i * 3 + 1]), Math.abs(r.rgb[i * 3 + 2] - img.rgb[i * 3 + 2]));
    sumDiff += d; if (d > maxDiff) maxDiff = d; if (d > 3) changed++;
  }
  return { comparable: true, vehiclePixels: n, changedOver3: changed, changedShare: n ? changed / n : 0, meanDiff: n ? sumDiff / n : 0, maxDiff };
}


// ----------------------------------------------------------------------------------------------- v4 corrections
const srgbLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
function lab(r, g, b) {
  const R = srgbLin(r), G = srgbLin(g), B = srgbLin(b);
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
/** Square max-filter (dilation) of a 0/1 map, radius r, separable. */
function dilate(m, w, h, r) {
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { let last = -1e9; for (let x = 0; x < w; x++) { if (m[y * w + x]) last = x; t[y * w + x] = x - last <= r ? 1 : 0; }
    last = 1e9; for (let x = w - 1; x >= 0; x--) { if (m[y * w + x]) last = x; if (last - x <= r) t[y * w + x] = 1; } }
  for (let x = 0; x < w; x++) { let last = -1e9; for (let y = 0; y < h; y++) { if (t[y * w + x]) last = y; o[y * w + x] = y - last <= r ? 1 : 0; }
    last = 1e9; for (let y = h - 1; y >= 0; y--) { if (t[y * w + x]) last = y; if (last - y <= r) o[y * w + x] = 1; } }
  return o;
}
/**
 * Independent completeness check of the vehicle outline: parts that a second, independent segmentation calls
 * "vehicle" but our outline leaves out (mirrors, antennas, roof racks, spare wheels, tow bars...). Boundary
 * disagreements (within r px of our outline), see-through glass (enclosed by the outline), the ground below the
 * tyres and anything far outside the vehicle are ignored. Pixel preservation inside a mask cannot show this.
 */
export function missingParts(v, ref, w, h, bbox, feet) {
  const r = Math.max(3, Math.round(bbox.bw * 0.004));
  const vb = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) vb[i] = v[i] >= 128 ? 1 : 0;
  const near = dilate(vb, w, h, r), outside = enclosed(v, w, h);
  const gy = feet?.length ? Math.max(...feet.map((f) => f.y)) - bbox.bh * 0.01 : bbox.y1;
  const mx = bbox.bw * 0.04, my = bbox.bh * 0.04;
  const cand = new Uint8Array(w * h);
  for (let y = Math.max(0, Math.round(bbox.y0 - my)); y < Math.min(h, Math.round(Math.min(gy, bbox.y1 + my))); y++)
    for (let x = Math.max(0, Math.round(bbox.x0 - mx)); x < Math.min(w, Math.round(bbox.x1 + mx)); x++) {
      const i = y * w + x;
      if (ref[i] >= 128 && !near[i] && outside[i]) cand[i] = 1;
    }
  const minPx = Math.max(30, Math.round(bbox.bw * bbox.bh * 0.0004));
  const seen = new Uint8Array(w * h), parts = [];
  for (let i = 0; i < w * h; i++) {
    if (!cand[i] || seen[i]) continue;
    let n = 0, x0 = w, y0 = h, x1 = 0, y1 = 0; const q = [i]; seen[i] = 1;
    while (q.length) {
      const j = q.pop(), x = j % w, y = (j / w) | 0; n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const k of [j - 1, j + 1, j - w, j + w]) if (k >= 0 && k < w * h && cand[k] && !seen[k] && Math.abs((k % w) - x) <= 1) { seen[k] = 1; q.push(k); }
    }
    if (n >= minPx) parts.push({ px: n, box: [x0, y0, x1, y1] });
  }
  parts.sort((a, b) => b.px - a.px);
  return { parts: parts.slice(0, 12), cand, r, minPx };
}

/** Pixels enclosed by the vehicle outline (glass, holes), not reachable from the photo border through non-vehicle pixels. */
function enclosed(v, w, h) {
  const out = new Uint8Array(w * h), q = [];
  for (let x = 0; x < w; x++) q.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) q.push(y * w, y * w + w - 1);
  while (q.length) {
    const j = q.pop(); if (out[j] || v[j] >= 40) continue; out[j] = 1;
    const x = j % w; if (x > 0) q.push(j - 1); if (x < w - 1) q.push(j + 1); if (j >= w) q.push(j - w); if (j < w * (h - 1)) q.push(j + w);
  }
  return out; // 1 = reachable from outside
}

/** GLASS: where Photoroom marked a pixel INSIDE the vehicle outline as partly transparent (see-through glass), use
 *  Photoroom's own foreground colour for it (its estimate of the glass without the scene behind), so the studio shows
 *  through instead of the old street. Opaque pixels (tint, stickers, seals, interior, reflections Photoroom kept)
 *  are never touched. Applied only when a second, independent Photoroom pass agrees on the glass; otherwise the
 *  original is kept and the photo is flagged for review. */
export function glassCorrection(A, Palpha, v, w, h) {
  const outside = enclosed(v, w, h);
  const glass = new Uint8Array(w * h);
  let n = 0, agree = 0, diffSum = 0;
  for (let i = 0; i < w * h; i++) {
    const a = A[i * 4 + 3];
    if (outside[i] || a >= 250 || a < 8) continue;
    glass[i] = 1; n++;
    if (Palpha) { const d = Math.abs(a - Palpha[i]); diffSum += d; if (d <= 40) agree++; }
  }
  const stats = { glassPixels: n, secondPass: !!Palpha, agreement: Palpha && n ? +(agree / n).toFixed(3) : null, meanAlphaDiff: Palpha && n ? +(diffSum / n).toFixed(1) : null };
  const confident = n >= 200 && !!Palpha && stats.agreement >= 0.8 && stats.meanAlphaDiff <= 30;
  return { glass, confident, stats };
}

/** UNDER-CAR GROUND: ground the segmentation kept with the vehicle (typically the dark, shaded ground between the
 *  sills and the road). Nothing is removed by position alone. A pixel is removed only if ALL hold:
 *   - an INDEPENDENT second segmentation (another AI model, `ref`) says it is not vehicle;
 *   - it is in the lower half of the vehicle, outside the tyre zones;
 *   - it has the colour of the real ground under this car (learned from ground Photoroom replaced with shadow, or
 *     from the ground just below the vehicle);
 *   - it belongs to a piece that touches that ground and is not too large.
 *  Without an independent segmentation nothing is removed (the photo is flagged when ground is suspected).
 *  Vehicle parts the second model keeps (mudflaps, exhausts, tyres, running boards, underbody) are never removed. */
export function fringeCorrection({ v, rgb, w, h, groundShadow, feet, bbox, ref }, opts = {}) {
  const bh = bbox.bh;
  const stats = { removed: 0, components: 0, applied: false, reason: "", independentCheck: !!ref };
  if (!ref) { stats.reason = "no independent segmentation: nothing removed"; return { removed: new Uint8Array(w * h), stats }; }
  // seeds: ground next to the vehicle's lower edge (Photoroom's solid shadow, or the ground just below the vehicle)
  let seeds = groundShadow;
  if (!seeds) {
    seeds = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) { let last = -1; for (let y = 0; y < h; y++) if (v[y * w + x] >= 128) last = y;
      if (last >= 0) for (let y = last + 1; y < Math.min(h, last + Math.round(bh * 0.04)); y++) seeds[y * w + x] = 1; }
  }
  const L = [], a1 = [], b1 = [];
  for (let i = 0; i < w * h; i += 2) if (seeds[i]) { const o = i * 3, c = lab(rgb[o], rgb[o + 1], rgb[o + 2]); L.push(c[0]); a1.push(c[1]); b1.push(c[2]); }
  stats.groundSamples = L.length;
  if (L.length < 150) { stats.reason = "not enough ground next to the vehicle to learn its colour"; return { removed: new Uint8Array(w * h), stats }; }
  const q = (arr, f) => { const s = [...arr].sort((p, r) => p - r); return s[Math.floor(s.length * f)]; };
  const mL = q(L, 0.5), ma = q(a1, 0.5), mb = q(b1, 0.5), Llo = q(L, 0.02);
  const tol = opts.maxTol ?? 22;
  const tyre = new Uint8Array(w * h);
  for (const f of feet ?? []) { const r = bh * 0.2, cy = f.y - bh * 0.1; for (let y = Math.max(0, Math.round(cy - r)); y < Math.min(h, cy + r); y++) for (let x = Math.max(0, Math.round(f.x - r)); x < Math.min(w, f.x + r); x++) if ((x - f.x) ** 2 + (y - cy) ** 2 < r * r) tyre[y * w + x] = 1; }
  const cand = new Uint8Array(w * h);
  const yMin = bbox.y0 + bh * 0.5;
  for (let y = Math.max(0, Math.round(yMin)); y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (v[i] < 128 || ref[i] >= 64 || tyre[i]) continue;
    const o = i * 3, c = lab(rgb[o], rgb[o + 1], rgb[o + 2]);
    // ground colour, or the same ground in deeper shade (darker, same hue)
    const dHue = Math.hypot(c[1] - ma, c[2] - mb);
    if (Math.hypot(c[0] - mL, c[1] - ma, c[2] - mb) <= tol || (c[0] >= Llo - 6 && c[0] <= mL + 6 && dHue <= tol * 0.6)) cand[i] = 1;
  }
  const removed = new Uint8Array(w * h), seen = new Uint8Array(w * h);
  let vehArea = 0; for (let i = 0; i < w * h; i++) if (v[i] >= 128) vehArea++;
  for (let i = 0; i < w * h; i++) {
    if (!cand[i] || seen[i]) continue;
    const comp = [], st = [i]; seen[i] = 1; let touches = false;
    while (st.length) {
      const j = st.pop(); comp.push(j); const x = j % w;
      for (const k of [j - 1, j + 1, j - w, j + w]) {
        if (k < 0 || k >= w * h || Math.abs((k % w) - x) > 1) continue;
        if (seeds[k] || v[k] < 16) touches = true;
        if (cand[k] && !seen[k]) { seen[k] = 1; st.push(k); }
      }
    }
    if (!touches || comp.length < 20 || comp.length > vehArea * 0.08) continue;
    stats.components++; for (const j of comp) { removed[j] = 1; stats.removed++; }
  }
  stats.removedShareOfVehicle = vehArea ? +(stats.removed / vehArea).toFixed(5) : 0;
  if (stats.removed > vehArea * 0.1) { stats.reason = "too much would be removed: not applied, flagged for review"; return { removed: new Uint8Array(w * h), stats }; }
  stats.applied = stats.removed > 0;
  return { removed, stats };
}

/** Independent check of a vehicle mask against a second segmentation (another AI model): agreement and where they differ. */
export function maskAgreement(v, ref, w, h) {
  let inter = 0, uni = 0, onlyA = 0, onlyB = 0, lowerOnlyA = 0;
  let y0 = h, y1 = 0; for (let i = 0; i < w * h; i++) if (v[i] >= 128) { const y = (i / w) | 0; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const mid = (y0 + y1) / 2;
  for (let i = 0; i < w * h; i++) {
    const a = v[i] >= 128, b = ref[i] >= 128;
    if (a && b) inter++; if (a || b) uni++;
    if (a && !b) { onlyA++; if (((i / w) | 0) > mid) lowerOnlyA++; }
    if (b && !a) onlyB++;
  }
  const area = inter + onlyA;
  return { iou: uni ? +(inter / uni).toFixed(4) : 0, extraInMaskPct: area ? +((onlyA / area) * 100).toFixed(2) : 0,
    extraInLowerHalfPct: area ? +((lowerOnlyA / area) * 100).toFixed(2) : 0, missingFromMaskPct: area ? +((onlyB / area) * 100).toFixed(2) : 0 };
}

// ----------------------------------------------------------------------------------------------- live-trial analysis
/** How a provider's result differs from the original over the vehicle, in plain categories:
 *  identical; minor (1-12 levels: compression / colour processing, invisible); edge blending (within 3 px of the
 *  outline or partly covered); and real modifications (larger changes inside the body, in clusters of 30+ px). */
export function classifyChanges(res, rgb, w, h, vehicle, edgeBand) {
  const n = w * h;
  let total = 0, same = 0, minor = 0, edge = 0;
  const big = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (vehicle[i] < 128) continue;
    total++;
    const o = i * 3;
    const d = Math.max(Math.abs(res[o] - rgb[o]), Math.abs(res[o + 1] - rgb[o + 1]), Math.abs(res[o + 2] - rgb[o + 2]));
    if (d === 0) same++;
    else if (edgeBand[i]) edge++;
    else if (d <= 12) minor++;
    else big[i] = 1;
  }
  // clusters of large interior changes
  const seen = new Uint8Array(n); const clusters = [];
  let modified = 0, scattered = 0;
  for (let i = 0; i < n; i++) {
    if (!big[i] || seen[i]) continue;
    const stack = [i]; seen[i] = 1; let cnt = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    while (stack.length) {
      const j = stack.pop(); cnt++;
      const x = j % w, y = (j - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const k of [j - 1, j + 1, j - w, j + w]) if (k >= 0 && k < n && big[k] && !seen[k] && Math.abs((k % w) - x) <= 1) { seen[k] = 1; stack.push(k); }
    }
    if (cnt >= 30) { modified += cnt; clusters.push({ px: cnt, box: [x0, y0, x1, y1] }); } else scattered += cnt;
  }
  clusters.sort((a, b) => b.px - a.px);
  const pct = (v) => (total ? +((v / total) * 100).toFixed(3) : 0);
  return { vehiclePixels: total, identicalPct: pct(same), minorPct: pct(minor + scattered), edgeBlendingPct: pct(edge),
    modifiedPct: pct(modified), modifiedRegions: clusters.length, largestRegions: clusters.slice(0, 5) };
}

/** Splits Photoroom's transparent "cutout + AI shadow" result into the vehicle and the shadow.
 *  Photoroom returns the vehicle's own pixels unchanged (or nearly) and renders the shadow as a neutral dark tone,
 *  so a covered pixel is SHADOW only if it is shadow-coloured AND clearly differs from the photo there, AND it is
 *  connected to the semi-transparent shadow on the floor. Everything that matches the photo stays vehicle: tyres,
 *  suspension, exhaust, mirrors, antennas, trim, glass. Works on a canvas that may be larger than the photo
 *  (padded request); outside the photo only shadow can exist. */
function splitCutout(A, cw, ch, rgb, w, h, cx, cy) {
  const n = cw * ch;
  const veh = new Uint8Array(n), dark = new Uint8Array(n), cand = new Uint8Array(n), edgeCol = new Uint8Array(n * 3);
  let outsideContent = 0;
  for (let i = 0; i < n; i++) {
    const a = A[i * 4 + 3];
    if (!a) continue;
    const x = i % cw, y = (i - x) / cw, px = x - cx, py = y - cy;
    const r = A[i * 4], g = A[i * 4 + 1], b = A[i * 4 + 2];
    const L = luma(r, g, b), spread = Math.max(r, g, b) - Math.min(r, g, b);
    const shadowColour = L < 75 && spread < 22;
    const inPhoto = px >= 0 && py >= 0 && px < w && py < h;
    if (!inPhoto) { if (shadowColour) cand[i] = 1; else outsideContent++; continue; }
    const o = (py * w + px) * 3;
    const d = Math.max(Math.abs(r - rgb[o]), Math.abs(g - rgb[o + 1]), Math.abs(b - rgb[o + 2]));
    if (shadowColour && d > 24) cand[i] = 1;
    else if (d > 16 && L < 140) cand[i] = 2; // not the photo's pixel either: shadow only if it touches the shadow
    else { veh[i] = a; edgeCol[i * 3] = r; edgeCol[i * 3 + 1] = g; edgeCol[i * 3 + 2] = b; }
  }
  // keep only shadow candidates connected to the semi-transparent floor shadow (or outside the photo)
  const isShadow = new Uint8Array(n), stack = [];
  for (let i = 0; i < n; i++) if (cand[i] === 1 && A[i * 4 + 3] < 250) { isShadow[i] = 1; stack.push(i); }
  while (stack.length) {
    const j = stack.pop(), x = j % cw;
    for (const k of [j - 1, j + 1, j - cw, j + cw]) {
      if (k < 0 || k >= n || isShadow[k] || !cand[k] || Math.abs((k % cw) - x) > 1) continue;
      isShadow[k] = 1; stack.push(k);
    }
  }
  let nShadow = 0, nReverted = 0, nOpaqueShadow = 0, nGrown = 0;
  for (let i = 0; i < n; i++) {
    if (!cand[i]) continue;
    const a = A[i * 4 + 3];
    if (isShadow[i]) {
      if (cand[i] === 2) nGrown++;
      const L = luma(A[i * 4], A[i * 4 + 1], A[i * 4 + 2]);
      dark[i] = Math.round(a * (1 - L / 255)); nShadow++; if (a >= 250) nOpaqueShadow++;
    } else { // isolated dark change inside the body: part of the vehicle, never removed
      veh[i] = a; nReverted++;
      edgeCol[i * 3] = A[i * 4]; edgeCol[i * 3 + 1] = A[i * 4 + 1]; edgeCol[i * 3 + 2] = A[i * 4 + 2];
    }
  }
  return { veh, dark, edgeCol, stats: { shadowPixels: nShadow, opaqueShadowUnderVehicle: nOpaqueShadow, shadowEdgePixels: nGrown, keptAsVehicle: nReverted, contentOutsidePhoto: outsideContent } };
}

/** Lit ground brightness next to the vehicle (for the v4 photo-shade option). */
function litGround(v, rgb, A, baseDark, w, h, bbox) {
  const lit = [];
  for (let y = Math.round(bbox.y1); y < Math.min(h, bbox.y1 + bbox.bh * 0.25); y++) for (let x = Math.max(0, bbox.x0); x <= Math.min(w - 1, bbox.x1); x += 3) {
    const i = y * w + x; if (v[i] || baseDark[i] || A[i * 4 + 3] > 0) continue; lit.push(luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]));
  }
  lit.sort((p, q) => p - q);
  return lit.length > 100 ? lit[Math.floor(lit.length * 0.6)] : 160;
}

/** Small ground fragments left behind by the ground correction: pixels our outline keeps but the independent outline
 *  rejects (ref < 64), in the lower half, not on a tyre, that touch removed ground and match its colour within a
 *  looser tolerance. Each fragment must be small (< 0.5% of the vehicle). */
export function groundSpeckles({ v, rgb, w, h, ref, removed, feet, bbox }) {
  const n = w * h, mask = new Uint8Array(n);
  const L = [], a1 = [], b1 = [];
  for (let i = 0; i < n; i += 3) if (removed[i]) { const c = lab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]); L.push(c[0]); a1.push(c[1]); b1.push(c[2]); }
  if (L.length < 100) return { mask, count: 0 };
  const med = (arr) => { const s = [...arr].sort((p, r) => p - r); return s[Math.floor(s.length / 2)]; };
  const mL = med(L), ma = med(a1), mb = med(b1);
  const tyre = new Uint8Array(n);
  for (const f of feet ?? []) { const r = bbox.bh * 0.2, cyy = f.y - bbox.bh * 0.1; for (let y = Math.max(0, Math.round(cyy - r)); y < Math.min(h, cyy + r); y++) for (let x = Math.max(0, Math.round(f.x - r)); x < Math.min(w, f.x + r); x++) if ((x - f.x) ** 2 + (y - cyy) ** 2 < r * r) tyre[y * w + x] = 1; }
  const yMin = Math.round(bbox.y0 + bbox.bh * 0.5);
  // cand 1: ground-coloured; 2: any colour (accepted only if the fragment is an island enclosed by removed ground)
  const cand = new Uint8Array(n);
  for (let y = Math.max(0, yMin); y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (v[i] < 128 || removed[i] || ref[i] >= 100) continue;
    const c = lab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]), dist = Math.hypot(c[0] - mL, c[1] - ma, c[2] - mb);
    if (ref[i] >= 64 && dist > 24) continue; // where the second model is unsure, only clearly ground-coloured pixels
    // around a tyre only clear ground: the second model firmly says "not vehicle" AND it has the ground's colour
    if (tyre[i]) { // (lit ground is lighter than the shaded ground sampled above: neutral and not tyre-dark also counts)
      if (ref[i] < 16 && (dist <= 22 || (Math.hypot(c[1], c[2]) < 12 && c[0] > 45))) cand[i] = 1;
      continue; }
    cand[i] = dist <= 36 ? 1 : 2;
  }
  let vehArea = 0; for (let i = 0; i < n; i++) if (v[i] >= 128) vehArea++;
  const seen = new Uint8Array(n); let count = 0;
  // the soft edge Photoroom drew around the ground it kept: partly covered pixels (alpha < 250) within 4 px of the
  // removed ground that the independent outline rejects. Its colour is the ground's edge, so no colour test.
  const near = dilate(removed, w, h, 4);
  for (let y = Math.max(0, yMin); y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!near[i] || removed[i] || v[i] === 0 || v[i] >= 250 || ref[i] >= 64 || tyre[i]) continue;
    mask[i] = 1; count++;
  }
  for (let i = 0; i < n; i++) {
    if (!cand[i] || seen[i]) continue;
    const comp = [], st = [i]; seen[i] = 1; let touches = false, enclosed = true, groundCol = 0;
    while (st.length) { const j = st.pop(); comp.push(j); if (cand[j] === 1) groundCol++; const x = j % w;
      for (const k of [j - 1, j + 1, j - w, j + w]) { if (k < 0 || k >= n || Math.abs((k % w) - x) > 1) continue;
        if (removed[k] || v[k] < 16) touches = true; else if (!cand[k]) enclosed = false;
        if (cand[k] && !seen[k]) { seen[k] = 1; st.push(k); } } }
    if (!touches || comp.length > vehArea * 0.005) continue;
    if (!enclosed && groundCol < comp.length * 0.6) continue; // attached to the car and not ground-coloured: keep
    count += comp.length; for (const j of comp) mask[j] = 1;
  }
  return { mask, count };
}

/** In each column, every vertical run of removed ground takes the shadow darkness found just below it (median of
 *  the next 6 px that are neither vehicle nor removed). Returns how many pixels were set. */
export function extendContactShadow(dark, cw, ch, holes, w, h, cx, cy, v = null) {
  let n = 0;
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!holes[y * w + x]) { y++; continue; }
      let y2 = y; while (y2 < h && holes[y2 * w + x]) y2++;
      const below = [];
      for (let k = y2; k < y2 + 60 && below.length < 6; k++) { // skip partly covered edge pixels, take clean floor shadow
        if (k < h && (holes[k * w + x] || (v && v[k * w + x] > 0))) continue;
        const ci = (k + cy) * cw + x + cx; if (ci >= 0 && ci < cw * ch) below.push(dark[ci]); }
      below.sort((a, b) => a - b);
      const val = below.length ? below[below.length >> 1] : 0;
      for (let k = y; k < y2; k++) { const ci = (k + cy) * cw + x + cx; if (ci >= 0 && ci < cw * ch && val > dark[ci]) { dark[ci] = val; n++; } }
      y = y2;
    }
  }
  return n;
}

/** Photoroom's own contact darkness (90th percentile of the shadow within 3% of the vehicle height below the car's
 *  lower edge, outside the removed ground), continued into the removed ground with a falloff by the distance below
 *  the vehicle's lower edge in that column. Only ever darkens the shadow layer. Returns the contact level used. */
export function contactOcclusion(dark, cw, ch, holes, v, w, h, cx, cy, bbox) {
  const lower = new Int32Array(w).fill(-1);
  for (let x = 0; x < w; x++) for (let y = h - 1; y >= 0; y--) if (v[y * w + x] >= 128) { lower[x] = y; break; }
  const band = Math.max(3, Math.round(bbox.bh * 0.03)), vals = [];
  for (let x = 0; x < w; x++) { if (lower[x] < 0) continue;
    for (let y = lower[x] + 1; y <= Math.min(h - 1, lower[x] + band); y++) { const i = y * w + x; if (holes[i]) continue;
      const ci = (y + cy) * cw + x + cx; if (ci >= 0 && ci < cw * ch && dark[ci] > 0) vals.push(dark[ci]); } }
  if (vals.length < 50) return 0;
  vals.sort((a, b) => a - b);
  const contact = vals[Math.floor(vals.length * 0.9)], fall = Math.max(4, bbox.bh * 0.06);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!holes[i]) continue;
    // distance below the body: the nearest vehicle pixel above in this column
    let d = 0; while (y - d - 1 >= 0 && d < fall && !(v[(y - d - 1) * w + x] >= 128)) d++;
    const f = 1 - smooth(0, fall, d), ci = (y + cy) * cw + x + cx;
    if (ci >= 0 && ci < cw * ch) dark[ci] = Math.max(dark[ci], Math.round(contact * f));
  }
  return contact;
}

/** Pinholes in the shadow layer (isolated pixels far lighter than their neighbours, left where the vehicle/ground
 *  split hesitated): set to the median of their 8 neighbours. Lower half of the vehicle and below only; two passes. */
export function fillPinholes(dark, cw, ch, v, w, h, cx, cy, bbox) {
  let n = 0; const y0 = Math.max(1, Math.round(bbox.y0 + bbox.bh * 0.5) + cy);
  for (let pass = 0; pass < 3; pass++) {
    const src = Uint8Array.from(dark);
    for (let y = y0; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) {
      const px = x - cx, py = y - cy;
      if (px >= 0 && py >= 0 && px < w && py < h && v[py * w + px] >= 128) continue;
      const i = y * cw + x, nb = [src[i - cw - 1], src[i - cw], src[i - cw + 1], src[i - 1], src[i + 1], src[i + cw - 1], src[i + cw], src[i + cw + 1]].sort((a, b) => a - b);
      const med = (nb[3] + nb[4]) >> 1;
      if (med >= 12 && src[i] < med * 0.6) { dark[i] = med; n++; }
    }
  }
  return n;
}

/** Fills the shadow inside "holes" (photo coordinates, offset cx/cy on the shadow canvas) with the surrounding shadow:
 *  normalized convolution on a reduced grid (box blur of value*weight / blur of weight), then a feathered blend at
 *  the hole's edge so there is no seam. Only the shadow layer changes. */
export function fillShadowHoles(dark, cw, ch, holes, w, h, cx, cy, radius, vehicle = null, useHoleValues = false) {
  const f = Math.max(1, Math.round(radius / 6)), gw = Math.ceil(cw / f), gh = Math.ceil(ch / f);
  const hole = new Uint8Array(cw * ch), skip = new Uint8Array(cw * ch); // skip: vehicle pixels carry no shadow information
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const ci = (y + cy) * cw + x + cx; if (ci < 0 || ci >= cw * ch) continue;
    if (holes[y * w + x]) hole[ci] = 1; else if (vehicle && vehicle[y * w + x] >= 128) skip[ci] = 1; }
  const val = new Float32Array(gw * gh), wt = new Float32Array(gw * gh), hg = new Float32Array(gw * gh);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const i = y * cw + x, g = ((y / f) | 0) * gw + ((x / f) | 0);
    if (hole[i] && !useHoleValues) hg[g] += 1; else if (!skip[i]) { if (hole[i]) hg[g] += 1; val[g] += dark[i]; wt[g] += 1; } }
  const r = Math.max(2, Math.round(radius / f));
  const blur = (a) => { // separable box blur, applied twice (close to gaussian)
    let src = a;
    for (let pass = 0; pass < 2; pass++) {
      const t = new Float32Array(gw * gh), o = new Float32Array(gw * gh);
      for (let y = 0; y < gh; y++) { let s = 0; for (let x = -r; x <= r; x++) s += src[y * gw + Math.min(gw - 1, Math.max(0, x))];
        for (let x = 0; x < gw; x++) { t[y * gw + x] = s; s += src[y * gw + Math.min(gw - 1, x + r + 1)] - src[y * gw + Math.max(0, x - r)]; } }
      for (let x = 0; x < gw; x++) { let s = 0; for (let y = -r; y <= r; y++) s += t[Math.min(gh - 1, Math.max(0, y)) * gw + x];
        for (let y = 0; y < gh; y++) { o[y * gw + x] = s; s += t[Math.min(gh - 1, y + r + 1) * gw + x] - t[Math.max(0, y - r) * gw + x]; } }
      src = o;
    }
    return src;
  };
  const bv = blur(val), bw2 = blur(wt), bh2 = blur(hg);
  const at = (arr, x, y) => { // bilinear sample of the grid
    const gx = Math.min(gw - 1.001, Math.max(0, x / f - 0.5)), gy = Math.min(gh - 1.001, Math.max(0, y / f - 0.5));
    const x0 = gx | 0, y0 = gy | 0, tx = gx - x0, ty = gy - y0, i = y0 * gw + x0;
    return arr[i] * (1 - tx) * (1 - ty) + arr[i + 1] * tx * (1 - ty) + arr[i + gw] * (1 - tx) * ty + arr[i + gw + 1] * tx * ty;
  };
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const i = y * cw + x, holeShare = at(bh2, x, y) / Math.max(1e-3, at(bh2, x, y) + at(bw2, x, y));
    if (skip[i] || (!hole[i] && holeShare < 0.02)) continue;
    const fill = at(bw2, x, y) > 1e-3 ? at(bv, x, y) / at(bw2, x, y) : dark[i];
    const k = hole[i] ? 1 : Math.min(1, holeShare * 2); // feather just outside the hole
    dark[i] = Math.round(dark[i] * (1 - k) + fill * k);
  }
}

/** Small pieces of outline NOT attached to the vehicle that the independent outline does not contain at all (a speck
 *  of a pole, sign or background left floating in the studio). Each must be under 0.2% of the vehicle. Attached parts
 *  (mirrors, antennas) are never touched: they belong to the main component. Returns pixels removed. */
export function removeDetachedSpecks(v, w, h, ref) {
  const n = w * h, lab2 = new Int32Array(n), sizes = [0], refMax = [0], aSum = [0];
  let id = 0;
  for (let i = 0; i < n; i++) {
    if (v[i] < 16 || lab2[i]) continue;
    id++; let size = 0, rm = 0; const st = [i]; lab2[i] = id;
    let as = 0;
    while (st.length) { const j = st.pop(); size++; as += v[j]; rm = Math.max(rm, ref[j]); const x = j % w;
      for (const k of [j - 1, j + 1, j - w, j + w, j - w - 1, j - w + 1, j + w - 1, j + w + 1]) {
        if (k < 0 || k >= n || Math.abs((k % w) - x) > 1 || lab2[k] || v[k] < 16) continue; lab2[k] = id; st.push(k); } }
    sizes.push(size); refMax.push(rm); aSum.push(as);
  }
  if (id < 2) return 0;
  let main = 1; for (let k = 2; k <= id; k++) if (sizes[k] > sizes[main]) main = k;
  const limit = sizes[main] * 0.002;
  // anything within reach of the body is kept even if detached (an antenna or roof-rack piece separated by a thin gap)
  let bx0 = w, by0 = h, bx1 = 0, by1 = 0;
  for (let i = 0; i < n; i++) if (lab2[i] === main) { const x = i % w, y = (i / w) | 0; if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
  const reach = Math.max(3, Math.round(Math.max(bx1 - bx0, by1 - by0) * 0.03));
  const mainMask = new Uint8Array(n); for (let i = 0; i < n; i++) if (lab2[i] === main) mainMask[i] = 1;
  const near = dilate(mainMask, w, h, reach);
  const keep = new Set(); for (let i = 0; i < n; i++) { const k = lab2[i]; if (k && k !== main && near[i]) keep.add(k); }
  // v5.2: far-away pieces (beyond reach) are removed even when the second mask also kept them: both masks can agree on a
  // ceiling light or wall fleck, but no accessory floats away from the body. Within reach, only a translucent ghost
  // (mean opacity below 60%) is removed; an opaque piece near the body (antenna, mirror behind a gap) is always kept.
  const drop = (k) => sizes[k] < limit && (!keep.has(k) || aSum[k] / sizes[k] < 153);
  let removed = 0;
  for (let i = 0; i < n; i++) { const k = lab2[i]; if (k && k !== main && drop(k)) { v[i] = 0; removed++; } }
  return removed;
}

/** v5.2: a faint "ghost" attached to the outline (a translucent wisp of wall or ceiling, opacity under ~60%) that the
 *  independent second mask does not include. Only pixels OUTSIDE the confident body (not enclosed by it, so see-through
 *  glass is never touched) and more than 4 px from it (normal soft edges stay) are removed. Opaque parts are never
 *  touched, and neither is anything the second mask calls vehicle. Returns the number of pixels removed. */
export function removeTranslucentGhosts(v, w, h, ref) {
  const n = w * h, core = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (v[i] >= 160 || ref[i] >= 128) core[i] = 1;
  const near = dilate(core, w, h, 4), out = new Uint8Array(n), st = [];
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { const i = y * w + x; if (!core[i] && !out[i]) { out[i] = 1; st.push(i); } }
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) { const i = y * w + x; if (!core[i] && !out[i]) { out[i] = 1; st.push(i); } }
  while (st.length) { const j = st.pop(), x = j % w;
    for (const k of [j - 1, j + 1, j - w, j + w]) { if (k < 0 || k >= n || Math.abs((k % w) - x) > 1 || out[k] || core[k]) continue; out[k] = 1; st.push(k); } }
  // upper half of the vehicle only: the lower edge (bumper fade, ground contact) belongs to the ground/shadow steps
  let top = h, bot = 0; for (let i = 0; i < n; i++) if (core[i] && v[i] >= 160) { const y = (i / w) | 0; if (y < top) top = y; if (y > bot) bot = y; }
  const yMax = top + (bot - top) * 0.5;
  let removed = 0;
  for (let i = 0; i < n; i++) if (v[i] >= 16 && v[i] < 160 && ref[i] < 16 && out[i] && !near[i] && i / w < yMax) { v[i] = 0; removed++; }
  return removed;
}

/** Shadow belongs on the floor around the vehicle: anything the split called "shadow" far from the car (text, a
 *  sign, a sandbox watermark, a distant dark patch) is faded out. Zone: from 40% down the vehicle to 35% of its height
 *  below it, 30% of its width to each side, with a soft 10% falloff. Returns the share of shadow removed. */
export function limitShadowZone(dark, cw, ch, bbox, cx, cy) {
  const x0 = bbox.x0 + cx - bbox.bw * 0.3, x1 = bbox.x1 + cx + bbox.bw * 0.3;
  const y0 = bbox.y0 + cy + bbox.bh * 0.4, y1 = bbox.y1 + cy + bbox.bh * 0.35;
  const fx = bbox.bw * 0.1, fy = bbox.bh * 0.1;
  let before = 0, removed = 0;
  for (let y = 0; y < ch; y++) {
    const wy = y < y0 ? 1 - smooth(y0 - fy, y0, y) : y > y1 ? smooth(y1, y1 + fy, y) : 0; // 0 inside, 1 outside
    for (let x = 0; x < cw; x++) {
      const i = y * cw + x; if (!dark[i]) continue; before += dark[i];
      const wx = x < x0 ? 1 - smooth(x0 - fx, x0, x) : x > x1 ? smooth(x1, x1 + fx, x) : 0;
      const out = Math.max(wx, wy); if (out <= 0) continue;
      const nv = Math.round(dark[i] * (1 - out)); removed += dark[i] - nv; dark[i] = nv;
    }
  }
  return before ? +(removed / before).toFixed(3) : 0;
}

/** Where a shadow was cut off by the edge of what Photoroom saw, fade it out instead of a hard line (background
 *  only; the vehicle is never touched). Returns the faded sides. */
function fadeClippedShadow(dark, cw, ch, frac = 0.08) {
  const sides = [];
  const hit = (get, len) => { let m = 0; for (let t = 0; t < len; t++) m = Math.max(m, get(t)); return m > 12; };
  if (hit((t) => dark[t * cw], ch)) sides.push("left");
  if (hit((t) => dark[t * cw + cw - 1], ch)) sides.push("right");
  if (hit((t) => dark[(ch - 1) * cw + t], cw)) sides.push("bottom");
  if (hit((t) => dark[t], cw)) sides.push("top");
  if (!sides.length) return sides;
  const fx = Math.max(8, cw * frac), fy = Math.max(8, ch * frac);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const i = y * cw + x; if (!dark[i]) continue;
    let f = 1;
    if (sides.includes("left")) f = Math.min(f, smooth(0, fx, x));
    if (sides.includes("right")) f = Math.min(f, smooth(0, fx, cw - 1 - x));
    if (sides.includes("bottom")) f = Math.min(f, smooth(0, fy, ch - 1 - y));
    if (sides.includes("top")) f = Math.min(f, smooth(0, fy, y));
    dark[i] = Math.round(dark[i] * f);
  }
  return sides;
}

/** Where Photoroom puts the photo inside a padded output (referenceBox=originalImage + padding p + outputSize). */
export function paddedPlacement(w, h, outW, outH, p) {
  const s = Math.min((outW * (1 - 2 * p)) / w, (outH * (1 - 2 * p)) / h);
  return { scale: s, ox: Math.round((outW - w * s) / 2), oy: Math.round((outH - h * s) / 2) };
}

/** Sets every non-vehicle pixel that cannot be reached from the photo border to vehicle (255). Returns the count. */
/** v5.5 removal audit (independent of the corrections that made the changes): which parts of Photoroom's vehicle
 *  outline the local corrections took away, by zone. Ground fixes belong low and between the tyres; anything taken
 *  from the upper body (roof, rails, antenna, mirrors, pillars) or from a tyre is reported as a possible genuine part
 *  removed, so a person checks it. Pure function: before/after alpha masks, the vehicle box and tyre contacts. */
/** Shadow character, for consistency across a gallery (pure). dx: horizontal offset of the shadow's centre from the
 *  vehicle's centre (light direction), in vehicle widths; spread: width holding 90% of the shadow, in vehicle widths;
 *  intensity: mean darkness right under the vehicle (0-1); softness: share of the shadow that is faint (< 38%). */
export function shadowStats(dark, cw, ch, cx, cy, bbox) {
  let tot = 0, sx = 0, sy = 0, faint = 0; const col = new Float64Array(cw);
  for (let Y = 0; Y < ch; Y++) for (let X = 0; X < cw; X++) { const a = dark[Y * cw + X]; if (!a) continue; tot += a; sx += a * (X - cx); sy += a * (Y - cy); col[X] += a; if (a < 96) faint += a; }
  if (!tot) return null;
  let acc = 0, xa = 0, xb = cw - 1; for (let X = 0; X < cw; X++) { acc += col[X]; if (acc < tot * 0.05) xa = X; if (acc <= tot * 0.95) xb = X; }
  let core = 0, nc = 0; const y0 = Math.round(bbox.y1 - bbox.bh * 0.02), y1 = Math.round(bbox.y1 + bbox.bh * 0.03);
  for (let y = y0; y <= y1; y++) for (let x = bbox.x0; x <= bbox.x1; x++) { const X = x + cx, Y = y + cy; if (X < 0 || Y < 0 || X >= cw || Y >= ch) continue; core += dark[Y * cw + X]; nc++; }
  const vcx = bbox.x0 + bbox.bw / 2;
  return { dx: +((sx / tot - vcx) / bbox.bw).toFixed(3), dy: +((sy / tot - bbox.y1) / bbox.bh).toFixed(3), spread: +((xb - xa) / bbox.bw).toFixed(3),
    intensity: +(nc ? core / nc / 255 : 0).toFixed(3), softness: +(faint / tot).toFixed(3) };
}

export function removalAudit(before, after, w, h, bbox, feet = [], { minShare = 0.0005, authorized = null } = {}) {
  let vehicle = 0; for (let i = 0; i < w * h; i++) if (before[i] >= 128) vehicle++;
  const zone = { upper: 0, tyres: 0, lower: 0 };
  const yUpper = bbox.y0 + bbox.bh * 0.55, tyreR = Math.max(4, bbox.bw * 0.09);
  for (let y = bbox.y0; y <= bbox.y1; y++) for (let x = bbox.x0; x <= bbox.x1; x++) {
    const i = y * w + x; if (before[i] < 128 || after[i] >= 128) continue;
    // v5.6: a removal the corrections were allowed to make (see-through glass, or ground that the independent
    // outline also calls "not vehicle") is an intended background correction, not an accidental vehicle change
    if (authorized && authorized[i]) continue;
    if (y < yUpper) zone.upper++;
    else if (feet.some((f) => Math.abs(f.x - x) <= tyreR && f.y - y <= bbox.bh * 0.35)) zone.tyres++;
    else zone.lower++;
  }
  const lim = Math.max(200, vehicle * minShare), flags = [];
  if (zone.upper > lim) flags.push("upper_body_changed");
  if (zone.tyres > lim) flags.push("tyre_changed");
  return { vehicle, removed: zone, flags };
}

export function fillEnclosedHoles(v, w, h) {
  const seen = new Uint8Array(w * h), q = new Int32Array(w * h); let qh = 0, qt = 0;
  const push = (i) => { if (!seen[i] && v[i] < 128) { seen[i] = 1; q[qt++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (qh < qt) { const i = q[qh++], x = i % w; if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < w * (h - 1)) push(i + w); }
  let n = 0; for (let i = 0; i < w * h; i++) if (v[i] < 128 && !seen[i]) { v[i] = 255; n++; }
  return n;
}

/** v5.4: holes enclosed by the vehicle outline are either a clean see-through window (regular shape: the far-side
 *  surroundings, replaced by the studio) or the vehicle's own cabin seen through the glass that the outline tore into
 *  ragged pieces (seats, headrests, parcel shelf, reflections, watermark letters). Ragged holes (solidity below
 *  `minSolidity`) and tiny holes are given back to the vehicle, so they keep their original pixels. Changes `v`. */
export function fillIrregularHoles(v, w, h, { minSolidity = 0.8, minShare = 0.001 } = {}) {
  const n = w * h, lab = new Int32Array(n);
  let area = 0; for (let i = 0; i < n; i++) if (v[i] >= 128) area++;
  const outsideSeen = new Uint8Array(n), q = new Int32Array(n); let qh = 0, qt = 0;
  const pushO = (i) => { if (!outsideSeen[i] && v[i] < 128) { outsideSeen[i] = 1; q[qt++] = i; } };
  for (let x = 0; x < w; x++) { pushO(x); pushO((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { pushO(y * w); pushO(y * w + w - 1); }
  while (qh < qt) { const i = q[qh++], x = i % w; if (x > 0) pushO(i - 1); if (x < w - 1) pushO(i + 1); if (i >= w) pushO(i - w); if (i < n - w) pushO(i + w); }
  let id = 0, filled = 0, kept = 0;
  for (let s0 = 0; s0 < n; s0++) {
    if (v[s0] >= 128 || outsideSeen[s0] || lab[s0]) continue;
    id++; const pix = []; lab[s0] = id; const st = [s0];
    while (st.length) { const i = st.pop(); pix.push(i); const x = i % w;
      for (const k of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (k >= 0 && k < n && !lab[k] && v[k] < 128 && !outsideSeen[k]) { lab[k] = id; st.push(k); } }
    // convex hull of the hole's boundary pixels (monotone chain) -> solidity = area / hull area
    const pts = [];
    for (const i of pix) { const x = i % w, y = (i / w) | 0;
      if ([x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w].some((k) => k < 0 || k >= n || lab[k] !== id)) pts.push([x, y]); }
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], hi = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let k = pts.length - 1; k >= 0; k--) { const p = pts[k]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
    const hull = lo.slice(0, -1).concat(hi.slice(0, -1));
    let ha = 0; for (let k = 0; k < hull.length; k++) { const a = hull[k], b = hull[(k + 1) % hull.length]; ha += a[0] * b[1] - b[0] * a[1]; }
    ha = Math.abs(ha) / 2 + pts.length / 2; // pixel-area correction for the boundary
    const solidity = pix.length / Math.max(1, ha);
    if (pix.length < area * minShare || solidity < minSolidity) { for (const i of pix) v[i] = 255; filled += pix.length; }
    else kept += pix.length;
  }
  return { filled, keptOpen: kept };
}

/** Mask pixels in the lowest 15% of the vehicle that lie beyond the body's sides (measured at 55-75% of its height). */
export function groundObject(v, w, h) {
  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (v[y * w + x] >= 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return { found: false };
  const H = y1 - y0 + 1, W = x1 - x0 + 1;
  let bl = w, br = -1;
  for (let y = y0 + Math.round(H * 0.55); y <= y0 + Math.round(H * 0.75); y++) for (let x = x0; x <= x1; x++) if (v[y * w + x] >= 128) { if (x < bl) bl = x; if (x > br) br = x; }
  const m = Math.round(W * 0.015);
  let n = 0, out = 0;
  for (let y = y0 + Math.round(H * 0.85); y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (v[y * w + x] < 128) continue; n++;
    if (x < bl - m || x > br + m) out++;
  }
  const extent = Math.max(bl - x0, x1 - br, 0);
  return { found: out > W * H * 0.001 && extent > m, share: extent / W, pixels: out, body: [bl, br] };
}

/** Box mean of a Uint8 plane (radius r) via an integral image. */
function boxMean(src, w, h, r) {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += src[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; } }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) { const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = Math.round((I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0))); } }
  return out;
}

/** Sharp dark marks in a shadow-darkness plane (canvas cw x ch; vehicle alpha v of w x h at cx,cy), farther than
 *  ~2% of the vehicle size from the vehicle, are set to their soft surroundings. Real shadows there are soft;
 *  watermark strokes and specks are not. Contact shadows next to the tyres are never touched. Changes `dark`. */
export function removeShadowStrokes(dark, cw, ch, v, w, h, cx, cy) {
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (v[y * w + x] >= 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 <= x0) return { pixels: 0 };
  const size = Math.max(x1 - x0, y1 - y0), protect = Math.max(6, Math.round(size * 0.02)), r = Math.max(8, Math.round(size * 0.03));
  // vehicle (canvas coordinates) grown by `protect`
  const veh = new Uint8Array(cw * ch);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const X = x + cx, Y = y + cy; if (X >= 0 && Y >= 0 && X < cw && Y < ch && v[y * w + x] >= 128) veh[Y * cw + X] = 255; }
  const near = boxMean(veh, cw, ch, protect);
  const soft = boxMean(dark, cw, ch, r);
  let pixels = 0;
  for (let i = 0; i < cw * ch; i++) {
    if (near[i] > 0 || dark[i] === 0) continue;
    if (dark[i] > soft[i] + 18) { dark[i] = soft[i]; pixels++; }
  }
  return { pixels, radius: r, protect };
}

/** v5.3: where the photo really sits in Photoroom's padded result. Photoroom does not always follow the documented
 *  geometry: with a vehicle touching the photo's edge it can shift the photo (Camry XSE retest: 565 px to the left).
 *  The documented placement is checked against the pixels; if it does not line up, the offset (and a small scale
 *  range) is searched by colour agreement of Photoroom's opaque pixels with the original. Nothing is generated: this
 *  only finds where Photoroom put the original pixels. Result cached next to the padded file. */
export async function placementFor(originalPath, paddedPath, padding) {
  const cache = paddedPath + ".placement.json";
  try { const c = JSON.parse(fs.readFileSync(cache, "utf8")); if (c.v === 1) return c; } catch { /* compute */ }
  const meta = await sharp(originalPath).rotate().metadata(), pm = await sharp(paddedPath).metadata();
  const w = meta.width, h = meta.height;
  const doc = paddedPlacement(w, h, pm.width, pm.height, padding ?? 0);
  const k = 8; // work at 1/8 of the padded canvas
  const pw = Math.round(pm.width / k), ph = Math.round(pm.height / k);
  const P = await sharp(paddedPath).ensureAlpha().resize(pw, ph, { kernel: "cubic" }).raw().toBuffer();
  const pts = [];
  for (let y = 2; y < ph - 2; y++) for (let x = 2; x < pw - 2; x++) {
    let solid = true; for (const [dx, dy] of [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]]) if (P[((y + dy) * pw + x + dx) * 4 + 3] < 250) solid = false;
    if (solid) { const i = (y * pw + x) * 4; pts.push([x, y, (P[i] * 0.3 + P[i + 1] * 0.59 + P[i + 2] * 0.11)]); }
  }
  // spread the samples over the whole vehicle
  const step = Math.max(1, Math.floor(pts.length / 1500)), S = pts.filter((_, i) => i % step === 0);
  const score = (O, ow, oh, ox, oy) => { let ok = 0, n = 0;
    for (const [x, y, g] of S) { const sx = x - ox, sy = y - oy; if (sx < 0 || sy < 0 || sx >= ow || sy >= oh) continue; n++; if (Math.abs(O[sy * ow + sx] - g) <= 12) ok++; }
    return n >= S.length * 0.9 ? ok / S.length : 0; };
  const gray = async (s) => { const ow = Math.max(1, Math.round((w * s) / k)), oh = Math.max(1, Math.round((h * s) / k));
    const O = await sharp(originalPath).rotate().removeAlpha().resize(ow, oh, { kernel: "cubic" }).greyscale().raw().toBuffer(); return { O, ow, oh }; };
  const base = await gray(doc.scale);
  const docScore = score(base.O, base.ow, base.oh, Math.round(doc.ox / k), Math.round(doc.oy / k));
  let best = { scale: doc.scale, ox: doc.ox, oy: doc.oy, score: docScore, source: "documented" };
  if (docScore < 0.6) {
    // coarse: every offset at 1/32 (samples taken from the 1/8 grid, every 4th pixel), then +-6 px at 1/8
    const K = 4;
    for (const f of [1, 0.98, 1.02, 0.96, 1.04]) {
      const s = doc.scale * f, g = f === 1 ? base : await gray(s);
      let c = { sc: -1, ox: 0, oy: 0 };
      for (let oy = -g.oh; oy <= ph; oy += K) for (let ox = -g.ow; ox <= pw; ox += K) {
        const sc = score(g.O, g.ow, g.oh, ox, oy); if (sc > c.sc) c = { sc, ox, oy };
      }
      for (let oy = c.oy - K - 2; oy <= c.oy + K + 2; oy++) for (let ox = c.ox - K - 2; ox <= c.ox + K + 2; ox++) {
        const sc = score(g.O, g.ow, g.oh, ox, oy);
        if (sc > best.score) best = { scale: s, ox: ox * k, oy: oy * k, score: sc, source: "searched" };
      }
      if (best.score >= 0.85) break;
    }
    // refine to the pixel at full scale around the coarse result
    if (best.source === "searched") {
      const R = 10, fw = Math.round(w * best.scale), fh = Math.round(h * best.scale);
      const x0 = Math.max(0, best.ox - R), y0 = Math.max(0, best.oy - R), x1 = Math.min(pm.width, best.ox + fw + R), y1 = Math.min(pm.height, best.oy + fh + R);
      const cw = x1 - x0, ch = y1 - y0;
      const C = await sharp(paddedPath).ensureAlpha().extract({ left: x0, top: y0, width: cw, height: ch }).raw().toBuffer();
      const O = await sharp(originalPath).rotate().removeAlpha().resize(fw, fh, { kernel: "lanczos3" }).greyscale().raw().toBuffer();
      const fp = []; const st = Math.max(1, Math.floor(Math.sqrt((cw * ch) / 40000)));
      for (let y = 3; y < ch - 3; y += st) for (let x = 3; x < cw - 3; x += st) { const i = (y * cw + x) * 4; if (C[i + 3] >= 255 && C[((y - 3) * cw + x) * 4 + 3] >= 255 && C[((y + 3) * cw + x) * 4 + 3] >= 255) fp.push([x + x0, y + y0, C[i] * 0.3 + C[i + 1] * 0.59 + C[i + 2] * 0.11]); }
      let fb = { ox: best.ox, oy: best.oy, sc: -1 };
      for (let oy = best.oy - R; oy <= best.oy + R; oy++) for (let ox = best.ox - R; ox <= best.ox + R; ox++) {
        let ok = 0, n = 0; for (const [x, y, g] of fp) { const sx = x - ox, sy = y - oy; if (sx < 0 || sy < 0 || sx >= fw || sy >= fh) continue; n++; if (Math.abs(O[sy * fw + sx] - g) <= 14) ok++; }
        const sc = n ? ok / fp.length : 0; if (sc > fb.sc) fb = { ox, oy, sc };
      }
      best = { ...best, ox: fb.ox, oy: fb.oy, score: +fb.sc.toFixed(3) };
    }
  }
  const out = { v: 1, scale: best.scale, ox: best.ox, oy: best.oy, source: best.source, score: +best.score.toFixed(3), documented: { ox: doc.ox, oy: doc.oy, score: +docScore.toFixed(3) } };
  try { fs.writeFileSync(cache, JSON.stringify(out)); } catch { /* read-only: fine */ }
  return out;
}

/** From a padded Photoroom result, the part that covers the photo (same size as the photo), and Photoroom's direct
 *  output on its flat studio colour (its own framing). Geometry only, no pixel is changed. */
export async function fromPadded({ originalPath, paddedPath, padding, outCutout, outDirect, studioGray = [238, 238, 238] }) {
  const meta = await sharp(originalPath).rotate().metadata();
  const w = meta.width, h = meta.height;
  const pm = await sharp(paddedPath).metadata();
  const pl = await placementFor(originalPath, paddedPath, padding);
  let img = sharp(paddedPath).ensureAlpha();
  if (Math.abs(pl.scale - 1) > 0.002) img = img.resize(Math.round(pm.width / pl.scale), Math.round(pm.height / pl.scale), { kernel: "lanczos3" });
  const cx = Math.round(pl.ox / (Math.abs(pl.scale - 1) > 0.002 ? pl.scale : 1)), cy = Math.round(pl.oy / (Math.abs(pl.scale - 1) > 0.002 ? pl.scale : 1));
  // the photo may extend past Photoroom's canvas when Photoroom moved it: pad with transparency first
  const iw = Math.abs(pl.scale - 1) > 0.002 ? Math.round(pm.width / pl.scale) : pm.width, ih = Math.abs(pl.scale - 1) > 0.002 ? Math.round(pm.height / pl.scale) : pm.height;
  const padL = Math.max(0, -cx), padT = Math.max(0, -cy), padR = Math.max(0, cx + w - iw), padB = Math.max(0, cy + h - ih);
  if (padL || padT || padR || padB) img = sharp(await img.png().toBuffer()).extend({ left: padL, top: padT, right: padR, bottom: padB, background: { r: 0, g: 0, b: 0, alpha: 0 } });
  await img.extract({ left: cx + padL, top: cy + padT, width: w, height: h }).png().toFile(outCutout);
  if (outDirect) await sharp(paddedPath).flatten({ background: { r: studioGray[0], g: studioGray[1], b: studioGray[2] } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toFile(outDirect);
  return { w, h, placement: pl };
}

/** Live-trial analysis: vehicle/shadow split, change report for Photoroom's results, previews.
 *  Files: vehicle-mask.png, shadow-dark.png (+ .json when the shadow canvas is larger than the photo), edge-rgb.png,
 *  photoroom-hd-shadow-on-white.jpg, photoroom-native-studio-4x3.jpg, analysis.json. Nothing is generated. */
/** Share of sampled interior cutout pixels (alpha 255, 4 px inside the outline) whose colour is within 24 of the
 *  original at the same place. A correctly placed Photoroom cutout scores ~0.95 (watermark and matting excepted); a
 *  misplaced one ~0.2. */
export function cutoutRegistration(A, rgb, w, h) {
  let n = 0, ok = 0;
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 120000)));
  const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && A[(y * w + x) * 4 + 3] >= 250;
  for (let y = 4; y < h - 4; y += step) for (let x = 4; x < w - 4; x += step) {
    if (!solid(x, y) || !solid(x - 4, y) || !solid(x + 4, y) || !solid(x, y - 4) || !solid(x, y + 4)) continue;
    const i = y * w + x; n++;
    const d = Math.max(Math.abs(A[i * 4] - rgb[i * 3]), Math.abs(A[i * 4 + 1] - rgb[i * 3 + 1]), Math.abs(A[i * 4 + 2] - rgb[i * 3 + 2]));
    if (d <= 24) ok++;
  }
  return { agreement: n ? +(ok / n).toFixed(3) : 0, samples: n };
}

export async function analyzeLive({ originalPath, cutoutPath, nativePath, paddedPath, padding, outDir, corrections, refMaskPath, cutoutFromPadded = false, studioGray = [238, 238, 238], protectOpenings = false }) {
  fs.mkdirSync(outDir, { recursive: true });
  const img = await loadRgb(originalPath);
  const { w, h, rgb } = img;
  const report = { original: { w, h }, flags: [] };
  const flag = (code, severity, label) => report.flags.push({ code, severity, label });
  const am = await sharp(cutoutPath).metadata();
  if (am.width !== w || am.height !== h) { flag("geometry_changed", "critical", `Photoroom returned ${am.width}×${am.height} for a ${w}×${h} photo`); return report; }
  const A = await sharp(cutoutPath).ensureAlpha().raw().toBuffer();
  // v5.2 registration: Photoroom's fully opaque cutout pixels must have the original photo's colours at the same
  // place. If they do not, the outline is misplaced (wrong scale/offset) and nothing may be built from it.
  report.registration = cutoutRegistration(A, rgb, w, h);
  if (report.registration.agreement < 0.8) {
    flag("outline_misaligned", "critical", `Photoroom's result does not line up with the photo (${Math.round(report.registration.agreement * 100)}% of its vehicle pixels match the original): no result built`);
    return report;
  }
  const base = splitCutout(A, w, h, rgb, w, h, 0, 0);
  report.split = base.stats;
  // the vehicle as Photoroom cut it out (same canvas as the photo)
  const v = base.veh;
  // shadow: from the padded result when there is one, else from the same-size result
  let dark = base.dark, cw = w, ch = h, cx = 0, cy = 0, Palpha = null;
  if (paddedPath) {
    const pm = await sharp(paddedPath).metadata();
    const pl = await placementFor(originalPath, paddedPath, padding);
    report.padded = { output: [pm.width, pm.height], padding, ...pl };
    if (pl.source === "searched") flag("photoroom_moved_photo", "warning", `Photoroom placed the photo ${pl.ox - pl.documented.ox} px / ${pl.oy - pl.documented.oy} px away from the documented position; found by matching the pixels (${Math.round(pl.score * 100)}%)`);
    let P = await sharp(paddedPath).ensureAlpha().raw().toBuffer();
    cw = pm.width; ch = pm.height; cx = pl.ox; cy = pl.oy;
    if (Math.abs(pl.scale - 1) > 0.002) { // bring back to the photo's scale (geometry only)
      cw = Math.round(pm.width / pl.scale); ch = Math.round(pm.height / pl.scale);
      P = await sharp(paddedPath).ensureAlpha().resize(cw, ch, { kernel: "lanczos3" }).raw().toBuffer();
      cx = Math.round(pl.ox / pl.scale); cy = Math.round(pl.oy / pl.scale);
    }
    const ps = splitCutout(P, cw, ch, rgb, w, h, cx, cy);
    report.paddedSplit = ps.stats;
    if (!cutoutFromPadded) { // a real second pass (the same data cut out again would "agree" with itself)
      Palpha = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Palpha[y * w + x] = P[((y + cy) * cw + x + cx) * 4 + 3];
    }
    if (ps.stats.contentOutsidePhoto > 200) flag("content_outside_photo", "warning", `${ps.stats.contentOutsidePhoto} non-shadow pixels outside the photo area in the padded result`);
    // registration check: the padded vehicle must sit where expected
    let match = 0, tot = 0;
    for (let i = 0; i < w * h; i += 7) { if (v[i] < 250) continue; const x = i % w, y = (i - x) / w; tot++; if (ps.veh[(y + cy) * cw + x + cx] >= 128) match++; }
    report.padded.registration = tot ? +(match / tot).toFixed(4) : 0;
    if (report.padded.registration < 0.97) flag("padded_misaligned", "critical", `padded result does not line up with the photo (${(report.padded.registration * 100).toFixed(1)}%)`);
    else dark = ps.dark;
  }
  // v5.3: sharp dark strokes in the floor shadow away from the vehicle are not shadow (the sandbox watermark printed
  // into Photoroom's shadow layer: Tundra "smudge"); real shadows are soft there. Replaced by the soft local level.
  if (corrections?.strokes !== false) {
    const st = removeShadowStrokes(dark, cw, ch, v, w, h, cx, cy);
    report.shadowStrokes = st;
    if (st.pixels > 0) flag("shadow_strokes_removed", "info", `${st.pixels} px of sharp dark marks in the floor shadow (not shadow) smoothed away`);
  }
  // v5.3: something at ground level sticking out beside the body (wheel stopper, cone, kerb): Photoroom keeps it
  // because it touches a tyre. Flagged for review, never removed automatically (it could be a genuine part).
  report.groundObject = groundObject(v, w, h);
  if (report.groundObject.found) flag("ground_object", "warning", `An object at ground level sticks out ${Math.round(report.groundObject.share * 1000) / 10}% of the vehicle width beside the body (wheel stopper, cone, kerb?): check it`);
  // ---- v4 corrections (each saved separately so it can be reverted) ----
  const vehV3 = Uint8Array.from(v);
  const ref = refMaskPath && fs.existsSync(refMaskPath) ? (await loadMask(refMaskPath, w, h)).alpha : null;
  // glass needs a second, independent opinion: a second live pass, else Photoroom's separate (sandbox) outline model
  let secondSource = Palpha ? "second live pass" : null;
  if (!Palpha && ref) { Palpha = ref; secondSource = "Photoroom outline (separate model)"; }
  const glassRes = corrections?.glass === false ? null : glassCorrection(A, Palpha, v, w, h);
  report.glass = glassRes?.stats ?? { disabled: true };
  if (glassRes) report.glass.secondSource = secondSource;
  if (glassRes && glassRes.stats.glassPixels >= 200 && !glassRes.confident)
    flag("glass_review", "warning", secondSource
      ? `See-through glass found, but the ${secondSource} did not agree closely enough: original glass kept, please review`
      : "See-through glass found, but no second opinion was available to confirm it: original glass kept, please review");
  report.glass.applied = !!glassRes?.confident;
  if (glassRes?.confident && glassRes.stats.glassPixels >= 200)
    flag("glass_review", "warning", "See-through windows: whatever was behind the vehicle can still show through the glass; please check");
  if (glassRes?.stats.glassPixels >= 200) { // bright, solid pixels right next to see-through glass: possibly the old scene, kept by Photoroom
    // window openings = the glass with its small gaps closed (dilate, then erode); bright solid pixels INSIDE an opening
    const dil = dilate(glassRes.glass, w, h, 15), inv = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) inv[i] = dil[i] ? 0 : 1;
    const opening = dilate(inv, w, h, 15); let n = 0;
    for (let i = 0; i < w * h; i++) if (!opening[i] && !glassRes.glass[i] && A[i * 4 + 3] >= 250 && luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]) > 200) n++;
    report.glass.brightSolidNearGlass = n;
    let va = 0; for (let i = 0; i < w * h; i++) if (v[i] >= 128) va++;
    if (n > Math.max(150, va * 0.0005)) flag("glass_review", "warning", "Bright area in the glass that Photoroom kept as solid (possibly the old scene seen through the window): kept as is, please review");
  }
  const geoV = analyzeMask(v, rgb, w, h);
  const groundShadow = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (A[i * 4 + 3] >= 200 && base.dark[i] > 0) groundShadow[i] = 1; // solid ground Photoroom turned into shadow
  if (ref) report.maskCheck = maskAgreement(v, ref, w, h);
  if (ref && !geoV.empty) {
    const mp = missingParts(v, ref, w, h, geoV.bbox, geoV.feet);
    report.missingParts = mp.parts;
    if (mp.parts.length) {
      flag("possible_missing_part", "warning", `The independent outline includes ${mp.parts.length} area(s) our outline leaves out (mirror, antenna, rack, accessory?): please look at the red areas`);
      // red overlay on the original, cropped to the vehicle, for a quick visual check
      const b = geoV.bbox, pad = Math.round(b.bw * 0.05);
      const X0 = Math.max(0, b.x0 - pad), Y0 = Math.max(0, b.y0 - pad), X1 = Math.min(w - 1, b.x1 + pad), Y1 = Math.min(h - 1, b.y1 + pad);
      const CW = X1 - X0 + 1, CH = Y1 - Y0 + 1, ov = Buffer.alloc(CW * CH * 3);
      for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
        const si = ((y + Y0) * w + x + X0), o = (y * CW + x) * 3, red = mp.cand[si];
        ov[o] = red ? 255 : rgb[si * 3]; ov[o + 1] = red ? Math.round(rgb[si * 3 + 1] * 0.3) : rgb[si * 3 + 1]; ov[o + 2] = red ? Math.round(rgb[si * 3 + 2] * 0.3) : rgb[si * 3 + 2];
      }
      await sharp(ov, { raw: { width: CW, height: CH, channels: 3 } }).jpeg({ quality: 85 }).toFile(path.join(outDir, "missing-parts.jpg"));
    }
  }
  const fr = corrections?.fringe === false || geoV.empty ? null : fringeCorrection({ v, rgb, w, h, groundShadow, feet: geoV.feet, bbox: geoV.bbox, ref });
  if (!ref && corrections?.fringe !== false) flag("ground_check_unavailable", "warning", "No independent second segmentation: ground under the car was not checked");
  report.fringe = fr?.stats ?? { disabled: true };
  if (fr && /not applied/.test(fr.stats.reason)) flag("fringe_review", "warning", "Possible ground under the car, but too large to remove safely: kept, please review");
  if (fr?.stats.applied && ref && corrections?.speckles !== false) {
    // leftover ground specks next to what was removed: the independent outline also says "not vehicle", they touch the
    // removed ground and have its colour (looser tolerance). Never tyres, never anything the second model keeps.
    const extra = groundSpeckles({ v, rgb, w, h, ref, removed: fr.removed, feet: geoV.feet, bbox: geoV.bbox });
    fr.stats.speckles = extra.count;
    for (let i = 0; i < w * h; i++) if (extra.mask[i]) { fr.removed[i] = 1; fr.stats.removed++; }
  }
  if (fr?.stats.applied) {
    const removedHere = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) if (fr.removed[i]) { removedHere[i] = 1; v[i] = 0; }
    if (corrections?.groundShade === "photo") {
      // v4 behaviour (revert option): the photo's own shade, smoothed. Hard-edged when the photo had sunlight.
      const Llit = litGround(v, rgb, A, base.dark, w, h, geoV.bbox);
      fr.stats.litGroundLuma = Math.round(Llit); fr.stats.shade = "photo";
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (!removedHere[i]) continue;
        const ci = (y + cy) * cw + x + cx; const sh = Math.min(1, Math.max(0, 1 - luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]) / Llit));
        if (ci >= 0 && ci < cw * ch) dark[ci] = Math.max(dark[ci], Math.round(sh * 255)); }
    } else {
      // v5: the removed ground gets PHOTOROOM's shadow, continued smoothly from around it (normalized convolution of
      // the shadow outside the removed area), so the chosen shadow style holds everywhere and no sun shade is copied.
      fr.stats.shade = "photoroom";
      // Photoroom took that ground for part of the car, so ITS contact shadow starts right below the removed ground:
      // carry that contact shadow up to the real lower edge of the car (column by column), then smooth.
      fr.stats.extended = extendContactShadow(dark, cw, ch, removedHere, w, h, cx, cy, v);
      fillShadowHoles(dark, cw, ch, removedHere, w, h, cx, cy, Math.max(6, Math.round(geoV.bbox.bw * 0.03)), v, true);
    }
    fr.stats.pinholes = fillPinholes(dark, cw, ch, v, w, h, cx, cy, geoV.bbox);
  }
  if (ref && !geoV.empty && corrections?.detachedSpecks !== false) { report.ghostRemoved = removeTranslucentGhosts(v, w, h, ref); report.detachedSpecksRemoved = removeDetachedSpecks(v, w, h, ref); }
  if (!geoV.empty && corrections?.edgeShadow !== false) {
    // soft (partly covered) outline pixels in the lower half get no shadow from the split, so the floor seen through
    // them would be unshaded: a light halo around tyres and sills. Give them the shadow around them.
    const soft = new Uint8Array(w * h); let ns = 0, nConv = 0;
    const yS = Math.round(geoV.bbox.y0 + geoV.bbox.bh * 0.5);
    if (ref) for (let y = Math.max(0, yS); y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x;
      // Photoroom only half-covered it AND the second model says firmly "not vehicle": Photoroom's dark shadow drawn
      // over equally dark ground (the split cannot tell them apart by colour). It becomes shadow, not vehicle.
      if (v[i] > 0 && v[i] < 250 && ref[i] < 16) { const ci = (y + cy) * cw + x + cx;
        if (ci >= 0 && ci < cw * ch) dark[ci] = Math.max(dark[ci], Math.round(A[i * 4 + 3] * (1 - luma(A[i * 4], A[i * 4 + 1], A[i * 4 + 2]) / 255)));
        v[i] = 0; nConv++; soft[i] = 2; } }
    report.shadowNotVehicle = nConv;
    for (let y = Math.max(0, yS); y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x;
      if (v[i] > 0 && v[i] < 250) { const ci = (y + cy) * cw + x + cx; if (ci >= 0 && ci < cw * ch && dark[ci] === 0) { soft[i] = 1; ns++; } } }
    if (ns) { const only = soft.map((t) => (t === 1 ? 1 : 0)); fillShadowHoles(dark, cw, ch, only, w, h, cx, cy, Math.max(4, Math.round(geoV.bbox.bw * 0.01)), v); }
    report.edgeShadowPixels = ns;
    // blend the seams between Photoroom's own shadow and every corrected area (removed ground, converted pixels)
    const changed = new Uint8Array(w * h); let nc = 0;
    for (let i = 0; i < w * h; i++) if (soft[i] || fr?.removed?.[i]) { changed[i] = 1; nc++; }
    if (nc) { const near = dilate(changed, w, h, Math.max(6, Math.round(geoV.bbox.bw * 0.015)));
      for (let i = 0; i < w * h; i++) if (v[i] >= 128) near[i] = 0;
      fillShadowHoles(dark, cw, ch, near, w, h, cx, cy, Math.max(6, Math.round(geoV.bbox.bw * 0.015)), v, true); }
  }
  if (!geoV.empty && corrections?.shadowZone !== false) report.shadowOutsideZone = limitShadowZone(dark, cw, ch, geoV.bbox, cx, cy);
  report.fadedShadowSides = fadeClippedShadow(dark, cw, ch);
  if (report.fadedShadowSides.length) flag("shadow_clipped", "warning", `Photoroom's shadow reached the ${report.fadedShadowSides.join(", ")} edge of what it was sent; faded out there (padding avoids this)`);
  // change report: Photoroom's cutout and native result vs the original, over the vehicle
  const edgeBand = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (v[i] < 128) continue;
    if (v[i] < 250) { edgeBand[i] = 1; continue; }
    for (let dy = -3; dy <= 3 && !edgeBand[i]; dy++) for (let dx = -3; dx <= 3; dx++) {
      const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h || v[yy * w + xx] < 128) { edgeBand[i] = 1; break; }
    }
  }
  const A3 = new Uint8Array(w * h * 3); for (let i = 0; i < w * h; i++) { A3[i * 3] = A[i * 4]; A3[i * 3 + 1] = A[i * 4 + 1]; A3[i * 3 + 2] = A[i * 4 + 2]; }
  report.changes = { photoroomCutout: classifyChanges(A3, rgb, w, h, v, edgeBand) };
  const save1 = (buf, name, ww, hh) => sharp(Buffer.from(buf.buffer, buf.byteOffset, buf.length), { raw: { width: ww, height: hh, channels: 1 } }).png().toFile(path.join(outDir, name));
  // mixed views (doors, tailgate or hood open; interior seen from outside): everything enclosed by the vehicle's
  // outline is kept as original pixels - seats, trim and cargo seen through an opening are never replaced, even where
  // the outline left them out. The old surroundings seen through glass may then stay as they are (flagged).
  if (corrections?.irregularHoles !== false) {
    const ih = fillIrregularHoles(v, w, h);
    report.irregularHoles = ih;
    if (ih.filled) flag("cabin_through_glass_kept", "info", `${ih.filled} px of the cabin seen through the glass (torn out of the outline in ragged pieces) kept as original; clean see-through windows: ${ih.keptOpen} px replaced`);
  }
  if (protectOpenings) {
    const filled = fillEnclosedHoles(v, w, h);
    report.openingsProtected = filled;
    flag("openings_protected", "warning", `Mixed view: ${filled} px enclosed by the vehicle outline kept as original (interior seen through openings protected; surroundings seen through glass may remain)`);
  }
  if (!geoV.empty && corrections?.removalAudit !== false) {
    const auth = new Uint8Array(w * h);
    if (ref) for (let i = 0; i < w * h; i++) if (ref[i] < 16) auth[i] = 1;
    if (glassRes?.glass) for (let i = 0; i < w * h; i++) if (glassRes.glass[i]) auth[i] = 1;
    const ra = removalAudit(vehV3, v, w, h, geoV.bbox, geoV.feet, { authorized: auth });
    // a PROPOSED check runs in shadow mode: measured and recorded, but it raises no flag until it is activated
    report.removalAudit = { ...ra, mode: corrections?.removalAudit === "shadow" ? "shadow" : "active" };
    const active = corrections?.removalAudit !== "shadow"; // shadow mode: recorded only, no flag
    if (active && ra.flags.includes("upper_body_changed")) flag("upper_body_changed", "critical", `Local corrections removed ${ra.removed.upper} px from the upper body (roof, rails, antenna, mirrors?): a person must check before approval`);
    if (active && ra.flags.includes("tyre_changed")) flag("tyre_changed", "critical", `Local corrections removed ${ra.removed.tyres} px at a tyre: a person must check before approval`);
  }
  await save1(v, "vehicle-mask.png", w, h);
  await save1(vehV3, "vehicle-mask-v3.png", w, h); // before the ground-fringe fix (revert)
  if (fr?.stats.applied) await save1(fr.removed.map((x) => x * 255), "fringe-removed.png", w, h);
  if (glassRes?.confident) await save1(glassRes.glass.map((x) => x * 255), "glass-corrected.png", w, h);
  await save1(dark, "shadow-dark.png", cw, ch);
  if (!geoV.empty) report.shadowStats = shadowStats(dark, cw, ch, cx, cy, geoV.bbox);
  const metaFile = path.join(outDir, "shadow-dark.json");
  if (cw !== w || ch !== h || cx || cy) fs.writeFileSync(metaFile, JSON.stringify({ w: cw, h: ch, ox: cx, oy: cy }));
  else if (fs.existsSync(metaFile)) fs.rmSync(metaFile);
  const edge = new Uint8Array(w * h * 3);
  // Photoroom's foreground colour ONLY on confirmed see-through glass; the original everywhere else
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) edge[i * 3 + c] = glassRes?.confident && glassRes.glass[i] ? A[i * 4 + c] : rgb[i * 3 + c];
  await sharp(Buffer.from(edge.buffer), { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(outDir, "edge-rgb.png"));
  await sharp(cutoutPath).flatten({ background: "#ffffff" }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toFile(path.join(outDir, "photoroom-hd-shadow-on-white.jpg"));
  if (nativePath) {
    const nm = await sharp(nativePath).metadata();
    if (nm.width !== w || nm.height !== h) flag("native_geometry_changed", "critical", `native result is ${nm.width}×${nm.height}`);
    else {
      const N = await sharp(nativePath).removeAlpha().raw().toBuffer();
      report.changes.photoroomNative = classifyChanges(N, rgb, w, h, v, edgeBand);
      const aspect = 4 / 3;
      let W = w, H = h;
      if (w / h > aspect) H = Math.round(w / aspect); else W = Math.round(h * aspect);
      const padX = W - w, padY = H - h;
      await sharp(nativePath).removeAlpha().extend({ top: Math.round(padY * 0.6), bottom: padY - Math.round(padY * 0.6), left: Math.floor(padX / 2), right: padX - Math.floor(padX / 2),
        background: { r: studioGray[0], g: studioGray[1], b: studioGray[2] } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toFile(path.join(outDir, "photoroom-native-studio-4x3.jpg"));
    }
  }
  fs.writeFileSync(path.join(outDir, "analysis.json"), JSON.stringify(report, null, 1));
  return report;
}

// ----------------------------------------------------------------------------------------------- source screening
/**
 * Source-photo screening, run on the free (sandbox) outline BEFORE any paid credit is used.
 * It only looks for problems that editing cannot fix without inventing parts of the vehicle, so that a bad
 * ORIGINAL is reported as a photo problem ("retake"), never as an editing failure.
 *   retake  = cannot be delivered honestly from this photo (cut off, second vehicle, something in front, too small)
 *   warning = may work, a person should look (blur, exposure, odd angle, possible obstruction)
 * Thresholds are deliberately conservative; every finding says which measurement triggered it.
 */
export const SCREEN_LIMITS = {
  minVehicleWidth: 1000,   // px across the vehicle; below this a 4:3 listing photo would be upscaled
  warnVehicleWidth: 1600,
  secondVehicleShare: 0.2, // a separate masked region at least this size (vs the main one) and tall enough
  belowGroundShare: 0.004, // masked pixels clearly below the tyre line (stands, signs, people's legs, kerbs)
  minFillWidth: 0.22,      // vehicle narrower than this share of the photo: shot from too far away
};
export function screenPhoto({ alpha, rgb, w, h }, limits = SCREEN_LIMITS) {
  const geo = analyzeMask(alpha, rgb, w, h);
  const issues = [];
  const add = (code, severity, label, detail) => issues.push({ code, severity, source: "photo", label, detail });
  if (geo.empty) {
    add("no_vehicle", "retake", "No vehicle found in the photo", "the outline is empty");
    return { verdict: "retake", issues, metrics: {} };
  }
  const { bbox, feet, cutOff, fragments } = geo;
  const m = { vehicleWidth: bbox.bw, vehicleHeight: bbox.bh, fillWidth: +(bbox.bw / w).toFixed(3), cutOff, feet: feet.length };

  // 1. vehicle cut off by the photo edge (a missing bumper/roof/wheel can only be invented)
  //    A side contact that lies only in the UPPER part of the vehicle (no contact where bumpers and wheels are) is
  //    almost always another vehicle parked behind and joined to the outline: that needs a look, not a retake.
  const contactRows = (x) => { const ys = []; for (let y = 0; y < h; y++) if (alpha[y * w + x] > 128) ys.push(y); return ys; };
  const lowLine = bbox.y0 + bbox.bh * 0.6;
  const neighbourSides = [];
  for (const side of cutOff) if (side === "left" || side === "right") {
    const ys = contactRows(side === "left" ? 0 : w - 1);
    if (ys.length && Math.max(...ys) < lowLine) neighbourSides.push(side);
  }
  m.neighbourSides = neighbourSides;
  for (const side of cutOff) {
    let neighbour = neighbourSides.includes(side);
    if (side === "top" && neighbourSides.length) { // top contact only within the neighbour's corner
      let x0 = w, x1 = -1; for (let x = 0; x < w; x++) if (alpha[x] > 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
      neighbour = (neighbourSides.includes("left") && x1 < w * 0.35) || (neighbourSides.includes("right") && x0 > w * 0.65);
    }
    if (neighbour) add(`neighbour_${side}`, "warning", `Another vehicle (or object) behind seems joined to the outline at the ${side} edge: check the outline`,
      `the outline touches the ${side} edge only above the bumper line`);
    else add(`cut_off_${side}`, "retake",
      side === "bottom" ? "Wheels or bumper cut off at the bottom of the photo" : `Vehicle (or something joined to it) cut off at the ${side} edge of the photo`,
      `the outline touches the ${side} edge`);
  }

  // 2. a second vehicle (or large object) kept as a separate region
  const big = fragments.filter((f) => f.share >= limits.secondVehicleShare && (f.box[3] - f.box[1]) >= bbox.bh * 0.35);
  m.separateRegions = big.length;
  if (big.length) add("multiple_vehicles", "retake", "More than one vehicle (or a large object) in the photo",
    `${big.length} separate region(s), largest ${Math.round(big[0].share * 100)}% of the main vehicle`);

  // 3. something attached in front of / below the vehicle: masked pixels clearly below the tyre contact line
  //    (display stands, signs, cones, people's legs). Tyres themselves sit on the line and are not counted.
  // 3a. a "foot" that is not a tyre: a flat base with a thin post rising from it (display stand, sign, cone, leg).
  //     A tyre gets wider going up from where it touches the ground; a stand base gets narrower.
  const runSpan = (x, y) => { // [left, right] of the masked run through (x, y), or null
    if (y < 0 || y >= h || x < 0 || x >= w || alpha[y * w + x] <= 128) return null;
    let l = x, r = x;
    while (l > 0 && alpha[y * w + l - 1] > 128) l--;
    while (r < w - 1 && alpha[y * w + r + 1] > 128) r++;
    return [l, r];
  };
  const widestIn = (l, r, y) => { // widest masked run overlapping columns l..r on row y
    let best = 0;
    for (let x = l; x <= r; x++) { const sp = runSpan(x, y); if (sp) { best = Math.max(best, sp[1] - sp[0] + 1); x = sp[1]; } }
    return best;
  };
  for (const f of feet) {
    const base0 = runSpan(f.x, f.y - Math.round(bbox.bh * 0.005));
    if (!base0) continue;
    let base = base0[1] - base0[0] + 1, bl = base0[0], br = base0[1];
    for (let k = 1; k <= 3; k++) { const sp = runSpan(f.x, f.y - Math.round(bbox.bh * 0.01 * k)); if (sp && sp[1] - sp[0] + 1 > base) { base = sp[1] - sp[0] + 1; bl = sp[0]; br = sp[1]; } }
    let neck = Infinity;
    for (let k = 5; k <= 12; k++) neck = Math.min(neck, widestIn(bl, br, f.y - Math.round(bbox.bh * 0.01 * k)));
    if (base > bbox.bw * 0.03 && base < bbox.bw * 0.22 && neck > 0 && neck < base * 0.35 && neck < bbox.bw * 0.03) {
      add("object_in_front", "retake", "Something stands in front of the vehicle (stand, sign, post or person) and is part of the outline",
        `at x=${f.x}: ${base}px wide base narrowing to ${neck}px`);
      m.standLike = true; break;
    }
  }
  // 3b. outline clearly below the line through two tyres (only when both contacts really look like tyres)
  let below = 0, vehicleArea = 0;
  if (feet.length >= 2 && feet.every((f) => f.tyreLike) && !m.standLike) {
    const [a, b] = feet[0].x < feet[1].x ? feet : [feet[1], feet[0]];
    const k = (b.y - a.y) / Math.max(1, b.x - a.x), margin = Math.max(4, bbox.bh * 0.03);
    for (let y = bbox.y0; y <= bbox.y1; y++) for (let x = bbox.x0; x <= bbox.x1; x++) {
      if (alpha[y * w + x] <= 128) continue;
      vehicleArea++;
      if (y > a.y + k * (x - a.x) + margin) below++;
    }
    const share = vehicleArea ? below / vehicleArea : 0;
    m.belowGroundShare = +share.toFixed(4);
    if (share >= limits.belowGroundShare) add("object_in_front", "retake",
      "Something in front of or below the vehicle is part of the outline (stand, sign, person, kerb)",
      `${(share * 100).toFixed(2)}% of the outline lies below the tyre line`);
    const tilt = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI);
    m.tiltDeg = +tilt.toFixed(1);
  } else if (feet.length < 2) {
    add("no_ground_contact", "warning", "Could not find two wheels on the ground (unusual angle or wheels hidden)", `${feet.length} contact(s) found`);
  }
  if (geo.holeShare > 0.06) add("possible_obstruction", "warning",
    "Gaps inside the vehicle outline: something may be in front of it, or windows are see-through",
    `${(geo.holeShare * 100).toFixed(1)}% of the silhouette is not vehicle`);

  // 4. resolution and distance
  if (bbox.bw < limits.minVehicleWidth) add("low_resolution", "retake", "Vehicle too small in the photo for a listing image",
    `${bbox.bw}px across (needs ${limits.minVehicleWidth}+)`);
  else if (bbox.bw < limits.warnVehicleWidth) add("low_resolution", "warning", "Vehicle resolution is on the low side", `${bbox.bw}px across`);
  if (bbox.bw / w < limits.minFillWidth) add("too_far", "warning", "Vehicle photographed from far away", `fills ${Math.round(bbox.bw / w * 100)}% of the width`);

  // 5. image quality on the vehicle itself: blur and exposure (measured on a ~1000px copy)
  const s = Math.min(1, 1000 / bbox.bw), sw = Math.max(3, Math.round(bbox.bw * s)), sh = Math.max(3, Math.round(bbox.bh * s));
  const L = new Float32Array(sw * sh), V = new Uint8Array(sw * sh);
  let clipped = 0, n = 0; const lum = [];
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const ox = Math.min(w - 1, bbox.x0 + Math.floor(x / s)), oy = Math.min(h - 1, bbox.y0 + Math.floor(y / s)), i = oy * w + ox;
    const l = luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
    L[y * sw + x] = l;
    if (alpha[i] >= PROTECT) { V[y * sw + x] = 1; n++; lum.push(l); if (rgb[i * 3] > 250 && rgb[i * 3 + 1] > 250 && rgb[i * 3 + 2] > 250) clipped++; }
  }
  let sum = 0, sum2 = 0, cnt = 0;
  for (let y = 1; y < sh - 1; y++) for (let x = 1; x < sw - 1; x++) {
    const i = y * sw + x;
    if (!V[i] || !V[i - 1] || !V[i + 1] || !V[i - sw] || !V[i + sw]) continue;
    const lap = 4 * L[i] - L[i - 1] - L[i + 1] - L[i - sw] - L[i + sw];
    sum += lap; sum2 += lap * lap; cnt++;
  }
  const sharp = cnt ? sum2 / cnt - (sum / cnt) ** 2 : 0;
  lum.sort((p, q) => p - q);
  m.sharpness = Math.round(sharp); m.clippedPct = n ? +(clipped / n * 100).toFixed(2) : 0; m.medianLuma = lum.length ? Math.round(lum[lum.length >> 1]) : 0;
  if (cnt && sharp < 25) add("blurry", "warning", "Vehicle looks blurred or out of focus", `sharpness ${Math.round(sharp)}`);
  if (m.clippedPct > 8) add("overexposed", "warning", "Large burnt-out (pure white) areas on the vehicle", `${m.clippedPct}% clipped`);
  if (m.medianLuma < 12) add("underexposed", "warning", "Vehicle is very dark; details may be lost", `median brightness ${m.medianLuma}`);

  const verdict = issues.some((i) => i.severity === "retake") ? "retake" : issues.length ? "review" : "suitable";
  return { verdict, issues, metrics: m };
}

export async function screenFiles({ originalPath, maskPath }) {
  const { rgb, w, h } = await loadRgb(originalPath);
  const { alpha } = await loadMask(maskPath, w, h);
  return screenPhoto({ alpha, rgb, w, h });
}

// ----------------------------------------------------------------------------------------------- AI environments
/**
 * Places the ORIGINAL vehicle into an environment that Photoroom generated around it (AI Backgrounds, padded canvas,
 * photo kept at 1:1 in the middle). Photoroom's image supplies the environment, floor contact and shadow; every
 * vehicle pixel (mask >= PROTECT) is copied from the original photo; edges blend the two. Framed like the studio
 * results (same framing options). Nothing on the vehicle is generated.
 */
/** v5.2: a generated environment only exists where Photoroom drew it. The frame is moved (and, if it must, made
 *  smaller with the same aspect) to stay inside it, so its edge rows are never repeated into stripes; the vehicle's
 *  keep box must still fit with a 3% margin, otherwise the planned frame is kept (and flagged as before). */
export function fitFrameToCanvas(frame, bbox, c) {
  const cw = c.x1 - c.x0, ch = c.y1 - c.y0, aspect = frame.W / frame.H;
  let W = frame.W, H = frame.H;
  if (W > cw || H > ch) { const k = Math.min(cw / W, ch / H); W = Math.floor(W * k); H = Math.floor(W / aspect); }
  const mx = Math.round(W * 0.03), my = Math.round(H * 0.03);
  if (bbox.x1 - bbox.x0 + 2 * mx > W || bbox.y1 - bbox.y0 + 2 * my > H) {
    // the same aspect cannot hold the vehicle inside the generated image: use the part of the planned frame that
    // exists (a wider picture) rather than repeating edge pixels; flagged so it can be re-requested on a taller canvas
    const ox = Math.max(frame.ox, c.x0), oy = Math.max(frame.oy, c.y0), x1 = Math.min(frame.ox + frame.W, c.x1), y1 = Math.min(frame.oy + frame.H, c.y1);
    if (x1 - ox < bbox.x1 - bbox.x0 || y1 - oy < bbox.y1 - bbox.y0 || ox > bbox.x0 || oy > bbox.y0 || x1 < bbox.x1 || y1 < bbox.y1) return frame;
    return { ...frame, ox, oy, W: x1 - ox, H: y1 - oy, fittedToCanvas: true, aspectChanged: true };
  }
  const cxF = frame.ox + frame.W / 2, cyF = frame.oy + frame.H / 2;
  let ox = Math.round(cxF - W / 2), oy = Math.round(cyF - H / 2);
  ox = clamp(ox, Math.max(c.x0, bbox.x1 + mx - W), Math.min(c.x1 - W, bbox.x0 - mx));
  oy = clamp(oy, Math.max(c.y0, bbox.y1 + my - H), Math.min(c.y1 - H, bbox.y0 - my));
  if (ox < c.x0 || oy < c.y0 || ox + W > c.x1 || oy + H > c.y1) return frame;
  return { ...frame, ox, oy, W, H, fittedToCanvas: W !== frame.W || ox !== frame.ox || oy !== frame.oy };
}

export async function composeOnProvided({ originalPath, maskPath, providedPath, padding, outDir, frameOpts = {} }) {
  const t0 = Date.now();
  const img = await loadRgb(originalPath);
  const { w, h, rgb } = img;
  const { alpha } = await loadMask(maskPath, w, h);
  const pm = await sharp(providedPath).metadata();
  const pl = await placementFor(originalPath, providedPath, padding);
  const rescale = Math.abs(pl.scale - 1) > 0.002;
  let P = sharp(providedPath).removeAlpha();
  const PW = rescale ? Math.round(pm.width / pl.scale) : pm.width, PH = rescale ? Math.round(pm.height / pl.scale) : pm.height;
  if (rescale) P = P.resize(PW, PH, { kernel: "lanczos3" });
  const pbuf = await P.raw().toBuffer();
  const cx = rescale ? Math.round(pl.ox / pl.scale) : pl.ox, cy = rescale ? Math.round(pl.oy / pl.scale) : pl.oy; // photo (0,0) on the canvas
  const geo = analyzeMask(alpha, rgb, w, h);
  if (geo.empty) throw new Error("The mask contains no vehicle.");
  // registration: the vehicle in Photoroom's environment image must sit exactly where the photo's vehicle is
  { let n = 0, ok = 0; const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 120000)));
    const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && alpha[y * w + x] >= 250;
    for (let y = 4; y < h - 4; y += step) for (let x = 4; x < w - 4; x += step) {
      if (!solid(x, y) || !solid(x - 4, y) || !solid(x + 4, y) || !solid(x, y - 4) || !solid(x, y + 4)) continue;
      const px = x + cx, py = y + cy; if (px < 0 || py < 0 || px >= PW || py >= PH) continue;
      const i = y * w + x, pi = (py * PW + px) * 3; n++;
      if (Math.max(Math.abs(pbuf[pi] - rgb[i * 3]), Math.abs(pbuf[pi + 1] - rgb[i * 3 + 1]), Math.abs(pbuf[pi + 2] - rgb[i * 3 + 2])) <= 24) ok++; }
    if (n && ok / n < 0.8) throw new Error(`Photoroom's environment image does not line up with the photo (${Math.round((ok / n) * 100)}% match): no result built.`); }
  const frame = fitFrameToCanvas(planFrame(geo, w, h, frameOpts), geo.bbox, { x0: -cx, y0: -cy, x1: PW - cx, y1: PH - cy });
  const { ox, oy, W, H } = frame;
  const out = new Uint8Array(W * H * 3);
  let preserved = 0, inFrame = 0, outsideCanvas = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = x + ox, sy = y + oy, o = (y * W + x) * 3;
    let px = clamp(sx + cx, 0, PW - 1), py = clamp(sy + cy, 0, PH - 1);
    if (sx + cx !== px || sy + cy !== py) outsideCanvas++;
    const pi = (py * PW + px) * 3;
    const a = sx >= 0 && sy >= 0 && sx < w && sy < h ? alpha[sy * w + sx] : 0;
    if (a >= PROTECT) { const si = (sy * w + sx) * 3; out[o] = rgb[si]; out[o + 1] = rgb[si + 1]; out[o + 2] = rgb[si + 2]; inFrame++; preserved++; continue; }
    for (let c = 0; c < 3; c++) out[o + c] = a ? Math.round((a * rgb[(sy * w + sx) * 3 + c] + (255 - a) * pbuf[pi + c]) / 255) : pbuf[pi + c];
  }
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "result.jpg");
  await sharp(Buffer.from(out.buffer, out.byteOffset, out.length), { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toFile(file);
  const flags = [];
  if (frame.aspectChanged) flags.push({ code: "environment_aspect", severity: "warning", label: "The generated environment was not tall enough for the usual 4:3 framing: this result is wider (no pixels were repeated)" });
  if (outsideCanvas > W * H * 0.02) flags.push({ code: "environment_extended", severity: "warning", label: "The frame reaches past the generated environment; its edge pixels were repeated" });
  if (croppedByFrame(alpha, w, h, frame)) flags.push({ code: "cropped_by_frame", severity: "critical", label: FLAW_TYPES.cropped_by_frame });
  return { file, W, H, frame, flags, verdict: "flagged", preservation: { vehiclePixels: geo.solidPixels, inFrame, preserved, changed: 0 }, ms: Date.now() - t0 };
}

/** Photoroom-native result (Simple Production Mode): Photoroom's HD cutout and AI shadow exactly as returned,
 *  positioned the way Photoroom's own options do it (subject box centred, 10% padding, 4:3, no upscaling) over a
 *  plain colour, as Photoroom's background.color option composites it. No AutoStudio correction: the vehicle pixels
 *  are Photoroom's (only resized). Returns where the original sits inside the result (for the before/after slider). */
export async function compositeNative({ paddedPath, originalPath, padding, outFile, color = "#eeeeee", pad = 0.1, aspect = 4 / 3 }) {
  const om = await sharp(originalPath).rotate().metadata();
  const { data, info } = await sharp(paddedPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  // subject box = solid cutout pixels (Photoroom's subjectBox ignores the faint shadow)
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] >= 200) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = W - 1; y1 = H - 1; }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const outW = Math.min(om.width, 2400), outH = Math.round(outW / aspect);
  const s = Math.min((outW * (1 - 2 * pad)) / bw, (outH * (1 - 2 * pad)) / bh, outW / W * 4); // never more than the source allows
  const sw = Math.round(W * s), sh = Math.round(H * s);
  const left = Math.round(outW / 2 - (x0 + bw / 2) * s), top = Math.round(outH / 2 - (y0 + bh / 2) * s);
  const scaled = await sharp(paddedPath).resize(sw, sh).png().toBuffer();
  // place the scaled canvas, cropping whatever falls outside the output
  const cl = Math.max(0, -left), ct = Math.max(0, -top), cw = Math.min(sw - cl, outW - Math.max(0, left)), ch = Math.min(sh - ct, outH - Math.max(0, top));
  const piece = await sharp(scaled).extract({ left: cl, top: ct, width: cw, height: ch }).png().toBuffer();
  await sharp({ create: { width: outW, height: outH, channels: 3, background: color } })
    .composite([{ input: piece, left: Math.max(0, left), top: Math.max(0, top) }]).jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toFile(outFile);
  // original inside the padded canvas (1:1 request), then inside the output
  const pl = paddedPlacement(om.width, om.height, W, H, Number(padding) || 0), k = s * pl.scale;
  return { frame: { ox: -(left + pl.ox * s) / k, oy: -(top + pl.oy * s) / k, W: outW / k, H: outH / k }, size: { W: outW, H: outH } };
}
