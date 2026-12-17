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
  let ox = Math.round((keep.x0 + keep.x1) / 2 - W / 2), oy = Math.round(gy - H * groundAt);
  // hard guarantee: nothing of the vehicle is cropped and every uncut side keeps a margin;
  // grow the frame (keeping the aspect) until the keep box fits, then re-centre
  for (let i = 0; i < 40; i++) {
    const mx = Math.round(W * minMargin), my = Math.round(H * minMargin);
    const okL = cutOff.includes("left") || keep.x0 - ox >= mx, okR = cutOff.includes("right") || ox + W - keep.x1 >= mx;
    const okT = cutOff.includes("top") || keep.y0 - oy >= my, okB = cutOff.includes("bottom") || oy + H - keep.y1 >= my;
    if (okL && okR && okT && okB) break;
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
function externalShadow(frame, dark, w, h) {
  const { ox, oy, W, H } = frame;
  const sh = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = x + ox, sy = y + oy;
    if (sx >= 0 && sy >= 0 && sx < w && sy < h) sh[y * W + x] = dark[sy * w + sx] / 255;
  }
  return sh;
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
  const horizon = clamp(gy - 0.58 * bbox.bh, H * 0.18, H * 0.72);
  const cx = (bbox.x0 + bbox.x1) / 2 - ox, bw = bbox.bw;
  const wall = params.wall, wallTop = params.wallTop ?? params.wall, fn = params.floorNear, ff = params.floorFar;
  const coveH = Math.max(2, (params.cove ?? 0.04) * H);
  const out = new Float32Array(W * H * 3), r = rng(seed);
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
      for (let c = 0; c < 3; c++) {
        const wv = (wallTop[c] + (wall[c] - wallTop[c]) * clamp(tWall, 0, 1)) * (1 + spot);
        const fv = (ff[c] + (fn[c] - ff[c]) * pf) * (1 + pool);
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
  const { bg, horizon } = renderStudio(frame, geo, g, params, opts.seed ?? 7);
  await addReflection(bg, frame, rgb, alpha, w, h, g, geo, params.gloss ?? 0);
  // shadow: our own, or an external shadow layer (e.g. Photoroom's AI shadow isolated from its cutout), given in
  // original-image coordinates as darkness 0..255
  const sh = opts.shadowDark ? externalShadow(frame, opts.shadowDark, w, h) : await shadowMap(frame, geo, g, params.shadow ?? 0.8);
  // colour used for PARTLY covered pixels (edges, glass): the original by default, or a refined edge colour
  const edge = opts.edgeRgb ?? rgb;
  const { ox, oy, W, H } = frame;
  const out = new Uint8Array(W * H * 3);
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
      out[o + c] = a === 0 ? b : Math.round((a * edge[(sy * w + sx) * 3 + c] + (255 - a) * b) / 255);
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
  return { out, W, H, frame, geo, g, horizon, preservation: { vehiclePixels: geo.solidPixels, inFrame, preserved, changed,
    outsideFrame: geo.solidPixels - inFrame, croppedByFrame: croppedByFrame(alpha, w, h, frame) } };
}

// ----------------------------------------------------------------------------------------------- inspection
export const FLAW_TYPES = {
  vehicle_cut_off: "Vehicle is cut off by the original photo",
  extra_objects: "Other objects kept with the vehicle (people, vehicles, signs, poles)",
  second_vehicle: "A second vehicle is part of the mask",
  see_through_glass: "Glass is partly transparent: the old background may show through the windows",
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

export function inspect({ geo, preservation, W, H, alpha, rgb, w, h, frame, bgFn, maskInfo }) {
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
  const halo = edgeHalo(alpha, rgb, w, h, frame, bgFn);
  if (halo.score > 12) add("edge_halo", "warning", `score ${halo.score.toFixed(0)} (threshold not yet calibrated on Photoroom masks: check the "worst edge" close-up)`);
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
function edgeHalo(alpha, rgb, w, h, frame, bgFn) {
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
    const b = bgFn(x, y);
    const d = Math.abs(luma(old[0], old[1], old[2]) - luma(b[0], b[1], b[2])) * (1 - a / 255);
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
  if (opts.shadowDarkPath) o2.shadowDark = (await loadMask(opts.shadowDarkPath, img.w, img.h)).alpha;
  if (opts.edgeRgbPath) o2.edgeRgb = (await loadRgb(opts.edgeRgbPath)).rgb;
  delete o2.shadowDarkPath; delete o2.edgeRgbPath;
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

// ----------------------------------------------------------------------------------------------- live-trial analysis
/** Splits Photoroom's transparent "cutout + AI shadow" result into a vehicle layer and a shadow layer and measures
 *  whether that split is clean, how much Photoroom changed vehicle pixels, and whether the shadow was clipped.
 *  Nothing is generated here; files written: vehicle-mask.png, shadow-dark.png, edge-rgb.png, previews. */
export async function analyzeLive({ originalPath, cutoutPath, nativePath, outDir, studioGray = [238, 238, 238] }) {
  fs.mkdirSync(outDir, { recursive: true });
  const img = await loadRgb(originalPath);
  const { w, h, rgb } = img;
  const report = { original: { w, h }, flags: [] };
  const flag = (code, severity, label) => report.flags.push({ code, severity, label });
  const am = await sharp(cutoutPath).metadata();
  if (am.width !== w || am.height !== h) {
    flag("geometry_changed", "critical", `Photoroom returned ${am.width}×${am.height} for a ${w}×${h} photo`);
    return report;
  }
  const A = await sharp(cutoutPath).ensureAlpha().raw().toBuffer();
  const v = new Uint8Array(w * h), dark = new Uint8Array(w * h), edge = new Uint8Array(w * h * 3);
  let nVeh = 0, nShadow = 0, nAmb = 0, nVehSolid = 0, nVehChanged = 0, sumDiff = 0, maxDiff = 0;
  for (let i = 0; i < w * h; i++) {
    const r = A[i * 4], g = A[i * 4 + 1], b = A[i * 4 + 2], a = A[i * 4 + 3];
    const o = i * 3;
    edge[o] = rgb[o]; edge[o + 1] = rgb[o + 1]; edge[o + 2] = rgb[o + 2];
    if (a === 0) continue;
    const d = Math.max(Math.abs(r - rgb[o]), Math.abs(g - rgb[o + 1]), Math.abs(b - rgb[o + 2]));
    const L = luma(r, g, b), spread = Math.max(r, g, b) - Math.min(r, g, b);
    const shadowColour = L < 60 && spread < 18;
    if (a >= PROTECT || d <= 10 || (!shadowColour && a >= 128)) { // vehicle: fully covered, matches the photo, or clearly coloured
      v[i] = a; nVeh++;
      edge[o] = r; edge[o + 1] = g; edge[o + 2] = b;
      if (a >= PROTECT) { nVehSolid++; sumDiff += d; if (d > maxDiff) maxDiff = d; if (d > 3) nVehChanged++; }
    } else if (shadowColour) { // shadow: near-neutral dark pixel that is not the photo's own pixel
      dark[i] = Math.round(a * (1 - L / 255)); nShadow++;
    } else { nAmb++; v[i] = a; edge[o] = r; edge[o + 1] = g; edge[o + 2] = b; } // weakly covered coloured pixel: kept with the vehicle
  }
  const covered = nVeh + nShadow + nAmb;
  report.split = { coveredPixels: covered, vehicle: nVeh, shadow: nShadow, ambiguous: nAmb,
    ambiguousShare: covered ? +(nAmb / covered).toFixed(4) : 0, shadowPixels: nShadow };
  report.cutoutPreservation = { solidVehiclePixels: nVehSolid, changed: nVehChanged,
    changedShare: nVehSolid ? +(nVehChanged / nVehSolid).toFixed(5) : 0, meanDiff: nVehSolid ? +(sumDiff / nVehSolid).toFixed(3) : 0, maxDiff };
  if (!nShadow) flag("no_shadow_layer", "critical", "No separate shadow pixels found in Photoroom's transparent result");
  // shadow clipped by the photo's edges?
  let edgeDark = 0;
  for (let x = 0; x < w; x++) edgeDark = Math.max(edgeDark, dark[(h - 1) * w + x], dark[x]);
  for (let y = 0; y < h; y++) edgeDark = Math.max(edgeDark, dark[y * w], dark[y * w + w - 1]);
  report.shadowAtPhotoEdge = edgeDark;
  if (edgeDark > 12) flag("shadow_clipped", "warning", "Photoroom's shadow reaches the edge of the photo and is cut off there");
  const save1 = (buf, name) => sharp(Buffer.from(buf.buffer, buf.byteOffset, buf.length), { raw: { width: w, height: h, channels: 1 } }).png().toFile(path.join(outDir, name));
  await save1(v, "vehicle-mask.png");
  await save1(dark, "shadow-dark.png");
  await sharp(Buffer.from(edge.buffer), { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(outDir, "edge-rgb.png"));
  // previews: Photoroom's result on white; the isolated shadow alone on white
  await sharp(cutoutPath).flatten({ background: "#ffffff" }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toFile(path.join(outDir, "photoroom-hd-shadow-on-white.jpg"));
  const sv = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) sv[i] = 255 - dark[i];
  await save1(sv, "shadow-layer-preview.png");
  // native studio result: same geometry → vehicle pixels compared one to one
  if (nativePath) {
    const nm = await sharp(nativePath).metadata();
    if (nm.width !== w || nm.height !== h) flag("native_geometry_changed", "critical", `native result is ${nm.width}×${nm.height}`);
    else {
      const N = await sharp(nativePath).removeAlpha().raw().toBuffer();
      let n = 0, ch = 0, s = 0, mx = 0;
      for (let i = 0; i < w * h; i++) {
        if (v[i] < PROTECT) continue;
        const o = i * 3, d = Math.max(Math.abs(N[o] - rgb[o]), Math.abs(N[o + 1] - rgb[o + 1]), Math.abs(N[o + 2] - rgb[o + 2]));
        n++; s += d; if (d > mx) mx = d; if (d > 3) ch++;
      }
      report.nativePreservation = { solidVehiclePixels: n, changed: ch, changedShare: n ? +(ch / n).toFixed(5) : 0, meanDiff: n ? +(s / n).toFixed(3) : 0, maxDiff: mx };
      // framed 4:3 by extending the flat studio colour (no resampling, no new content)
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
