// AutoStudio Cloud — interior background-only engine (deterministic, no AI, no generative steps).
//
// For photographs taken INSIDE or INTO a vehicle (dashboard, seats, cargo area, open doors...). The vehicle is never
// extracted or moved: the photo keeps its framing, and the ONLY pixels that may change are external surroundings
// seen through windows, the windshield, a sunroof, an open door or an open tailgate.
//
//   - a pixel is replaced only where TWO independent outlines agree it is outside the vehicle (consensus);
//   - every pixel that either outline calls vehicle stays bit-identical to the original (verified and reported);
//   - partly covered boundary pixels get only the old background's share swapped for the new one
//     (out = C + (1 - a)(newBg - oldBg)), so trim, seals, reflections and tint at the boundary keep their own colour;
//   - each outside region is checked before it is replaced (size, plausible place for an opening, screen-like shape,
//     close-up categories); a region that fails is preserved and flagged instead of guessed;
//   - when nothing passes, the caller returns the ORIGINAL FILE unchanged (no re-encode).
// Interior brightness, colour, lighting, screens, odometer, materials and wear are never touched: the engine has no
// operation that could change them.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { loadMask, loadRgb, localBackground, renderStudio, PROTECT } from "./engine.mjs";

export const INTERIOR_ENGINE = "interior-background-1.5";

/** Photo types (shot types). Exterior photos use the exterior studio process; every other type uses this engine. */
export const SHOT_TYPES = {
  exterior: "Exterior",
  mixed: "Mixed view (door, tailgate or hood open)",
  dashboard: "Dashboard / cockpit",
  seats_front: "Front seats",
  seats_rear: "Rear seats",
  steering_console: "Steering wheel / centre console",
  instrument_cluster: "Instrument cluster / odometer",
  infotainment: "Infotainment screen",
  door_panel: "Door panel",
  cargo: "Trunk / cargo area",
  sunroof: "Sunroof",
  engine: "Engine compartment",
  detail: "Feature / condition close-up",
  interior_other: "Other interior",
};

/** Close-ups: an outside region here is almost never a window worth replacing and is easily confused with chrome,
 *  glossy trim or a screen, so these are returned unchanged (and noted) unless a person overrides it. */
export const CLOSE_UP_TYPES = new Set(["instrument_cluster", "infotainment", "detail", "engine"]);

/**
 * Outside mask from the two Photoroom outlines (v1.1, after the first real interior test).
 *  - primary: the text-guided interior outline (keep = vehicle interior). It decides WHERE the outside is.
 *  - secondary: Photoroom's default segmentation. Measured on 16 interiors: it marks windshield/window glass as
 *    semi-transparent (alpha ~90-120) and solid vehicle parts (mirror, pillars, trim, objects on the dash) as opaque.
 *    It is used as a VETO: wherever it says opaque (>= 215) the pixel is vehicle, whatever the other outline says.
 *    Its semi-transparent glass value is NOT treated as vehicle (v1.0 took the minimum of both outlines, which left
 *    40% of the old scenery showing through every replaced window: "ghosting").
 * `disputed` = the text outline says outside but the default outline says solid vehicle: kept as photographed.
 */
export function outsideConsensus(primary, secondary, n) {
  const out = new Uint8Array(n), disputed = new Uint8Array(n);
  let nd = 0;
  for (let i = 0; i < n; i++) {
    const o1 = 255 - primary[i];
    if (!secondary) { out[i] = o1; continue; }
    const veto = Math.max(0, Math.min(1, (215 - secondary[i]) / 30));
    // inside glass (default outline below 185) a partly-kept text outline value is not a vehicle edge: it is the
    // sandbox watermark printed into the outline, or a soft fringe around scenery. Treated as fully outside, so the
    // old scenery never shows through as faint letters or halos.
    const o = secondary[i] < 185 && primary[i] <= 160 ? 255 : o1;
    out[i] = Math.round(o * veto);
    if (o1 >= 200 && secondary[i] >= 215) { disputed[i] = 1; nd++; }
  }
  return { outside: out, disputed, disputedShare: nd / n };
}

/** Small enclosed spots inside a window that the text outline kept (people, signs and shelves seen through the glass)
 *  but that the default outline calls glass, not solid (no pixel >= 215, mean < 180), become outside too. Anything
 *  with a solid pixel (sticker, mirror, dash ornament) stays. Returns the number of pixels filled. */
export function fillGlassIslands(outside, secondary, w, h, maxShare = 0.03) {
  if (!secondary) return 0;
  const n = w * h, lab = new Int32Array(n);
  let filled = 0, id = 0;
  for (let i = 0; i < n; i++) {
    if (outside[i] >= 128 || lab[i]) continue;
    id++; const st = [i], px = []; lab[i] = id;
    let border = false, solid = false, sum = 0;
    while (st.length) {
      const j = st.pop(), x = j % w, y = (j / w) | 0; px.push(j); sum += secondary[j];
      if (secondary[j] >= 215) solid = true;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      if (px.length > n * maxShare) { border = true; }
      for (const k of [j - 1, j + 1, j - w, j + w]) { if (k < 0 || k >= n || Math.abs((k % w) - x) > 1 || lab[k] || outside[k] >= 128) continue; lab[k] = id; st.push(k); }
    }
    if (!border && !solid && sum / px.length < 180) { for (const j of px) outside[j] = 255; filled += px.length; }
  }
  return filled;
}

function components(mask, w, h, thr) {
  const n = w * h, lab = new Int32Array(n), comps = [];
  for (let i = 0; i < n; i++) {
    if (mask[i] < thr || lab[i]) continue;
    const id = comps.length + 1, st = [i]; lab[i] = id;
    let area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, sx = 0, sy = 0, border = { top: false, bottom: false, left: false, right: false };
    while (st.length) {
      const j = st.pop(), x = j % w, y = (j / w) | 0; area++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (y === 0) border.top = true; if (y === h - 1) border.bottom = true; if (x === 0) border.left = true; if (x === w - 1) border.right = true;
      for (const k of [j - 1, j + 1, j - w, j + w]) { if (k < 0 || k >= n || Math.abs((k % w) - x) > 1 || lab[k] || mask[k] < thr) continue; lab[k] = id; st.push(k); }
    }
    comps.push({ id, area, bbox: [x0, y0, x1, y1], cx: sx / area / w, cy: sy / area / h, border });
  }
  return { lab, comps };
}

/**
 * Decides, region by region, which outside areas may be replaced. Returns the accepted outside alpha (0..255, only in
 * accepted regions) plus a decision list. Rules (each failure keeps the original pixels and says why):
 *  - close-up photo types: nothing is replaced (note: close_up_preserved);
 *  - regions under 0.3% of the photo are gaps between parts, not external surroundings: kept;
 *  - a compact, nearly rectangular region low in the frame and not touching the photo edge looks like a screen or a
 *    display, not a window: kept, flagged possible_screen;
 *  - a region that sits mostly in the lower 30% of a cabin photo (dashboard, seats, console) without touching a side
 *    edge is not where windows are: kept, flagged unexpected_opening.
 */
export function verifyRegions(outside, w, h, shotType, opts = {}) {
  const minShare = opts.minShare ?? 0.003;
  const accepted = new Uint8Array(w * h), decisions = [], flags = new Set();
  if (CLOSE_UP_TYPES.has(shotType)) {
    let any = 0; for (let i = 0; i < outside.length; i++) if (outside[i] >= 128) { any++; }
    if (any / outside.length >= minShare) flags.add("close_up_preserved");
    return { accepted, decisions: [{ decision: "kept", reason: "close-up photo type: outside areas are preserved", share: any / outside.length }], flags: [...flags] };
  }
  const { lab, comps } = components(outside, w, h, 128);
  const keep = new Set();
  for (const c of comps) {
    const share = c.area / (w * h), [x0, y0, x1, y1] = c.bbox, bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const touches = c.border.top || c.border.left || c.border.right || c.border.bottom;
    const fill = c.area / (bw * bh);
    let decision = "replace", reason = "outside region confirmed by both outlines";
    if (share < minShare) { decision = "kept"; reason = "too small to be external surroundings (gap between parts)"; }
    else if (!touches && fill > 0.85 && c.cy > 0.4 && bw / bh > 0.9 && bw / bh < 3.2) { decision = "kept"; reason = "compact rectangle low in the frame: possibly a screen or display"; flags.add("possible_screen"); }
    else if (["dashboard", "seats_front", "seats_rear", "steering_console"].includes(shotType) && c.cy > 0.7 && !c.border.left && !c.border.right) {
      decision = "kept"; reason = "low in the cabin, where windows are not: needs review"; flags.add("unexpected_opening");
    }
    // v1.4: a region that continues seamlessly from the neighbouring vehicle surface (same colour and texture across
    // most of its boundary, e.g. trunk carpet into trunk carpet) is part of the vehicle, whatever both outlines say
    if (decision === "replace" && opts.rgb && share >= 0.01) {
      const seam = seamlessShare(opts.rgb, lab, c.id, outside, w, h, opts.seam ?? {});
      if (seam >= (opts.seamShare ?? 0.5)) { decision = "kept"; reason = `continues seamlessly from the neighbouring vehicle surface (${Math.round(seam * 100)}% of its edge): part of the vehicle, left unchanged`; flags.add("possible_vehicle_surface"); }
    }
    // v1.4: a large, very dark patch inside a region called "outside" is cabin trim (a door card, a seat back, a
    // lifted floor board, a dark shirt behind the glass...), not lit surroundings seen through glass: kept
    if (decision === "replace" && opts.rgb && share >= 0.01) {
      const dark = darkBlob(opts.rgb, lab, c.id, w, h, c.bbox, opts.darkLum ?? 55);
      if (dark >= (opts.darkShare ?? 0.01)) { decision = "kept"; reason = `contains a large very dark patch (${(dark * 100).toFixed(1)}% of the photo), like cabin trim: part of the vehicle or an obstruction, left unchanged`; flags.add("dark_vehicle_part"); }
    }
    const paint = decision === "replace" && opts.rgb ? paintBlob(opts.rgb, lab, c.id, w, h, c.bbox) : 0;
    if (paint >= (opts.paintShare ?? 0.004)) {
      decision = "kept"; reason = "contains a large smooth area of strong colour, like painted body work: left unchanged for review"; flags.add("possible_body_panel");
    }
    if (decision === "replace") keep.add(c.id);
    decisions.push({ decision, reason, share: +share.toFixed(4), bbox: c.bbox, paint: +paint.toFixed(4) });
  }
  // accepted alpha: the consensus value inside accepted regions, plus their soft rim (pixels below the threshold that
  // touch an accepted region), so boundary pixels are blended instead of cut
  for (let i = 0; i < outside.length; i++) if (keep.has(lab[i])) accepted[i] = outside[i];
  for (let pass = 0; pass < 3; pass++) {
    const add = [];
    for (let i = 0; i < outside.length; i++) {
      if (accepted[i] || outside[i] === 0) continue;
      const x = i % w;
      const nb = (k) => k >= 0 && k < outside.length && accepted[k] > 0;
      if ((x > 0 && nb(i - 1)) || (x < w - 1 && nb(i + 1)) || nb(i - w) || nb(i + w)) add.push(i);
    }
    for (const i of add) accepted[i] = outside[i];
  }
  return { accepted, decisions, flags: [...flags] };
}

/** Share of a region's edge across which colour and texture continue without a visible change: scenery behind glass
 *  meets the vehicle at a frame, seal or pillar (a clear change); a surface of the vehicle that an outline cut in two
 *  (carpet, headliner, a seat) does not. Computed on 4 px blocks. */
export function seamlessShare(rgb, lab, id, outside, w, h, opts = {}) {
  const st = 4, gw = Math.floor(w / st), gh = Math.floor(h / st), R = opts.radius ?? 3;
  const mean = new Float32Array(gw * gh * 3), side = new Int8Array(gw * gh); // 1 region, -1 vehicle, 0 other
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const ci = (gy * st + 2) * w + gx * st + 2;
    side[gy * gw + gx] = lab[ci] === id ? 1 : outside[ci] < 128 ? -1 : 0;
    let r = 0, g = 0, b = 0;
    for (let y = 0; y < st; y++) for (let x = 0; x < st; x++) { const i = ((gy * st + y) * w + gx * st + x) * 3; r += rgb[i]; g += rgb[i + 1]; b += rgb[i + 2]; }
    mean[(gy * gw + gx) * 3] = r / 16; mean[(gy * gw + gx) * 3 + 1] = g / 16; mean[(gy * gw + gx) * 3 + 2] = b / 16;
  }
  const stats = (cx, cy, want) => {
    let n = 0, r = 0, g = 0, b = 0, tex = 0, tn = 0;
    for (let y = Math.max(0, cy - R); y <= Math.min(gh - 1, cy + R); y++) for (let x = Math.max(0, cx - R); x <= Math.min(gw - 1, cx + R); x++) {
      const k = y * gw + x; if (side[k] !== want) continue;
      n++; r += mean[k * 3]; g += mean[k * 3 + 1]; b += mean[k * 3 + 2];
      if (x + 1 < gw && side[k + 1] === want) { tex += Math.abs(mean[k * 3] - mean[(k + 1) * 3]) + Math.abs(mean[k * 3 + 1] - mean[(k + 1) * 3 + 1]) + Math.abs(mean[k * 3 + 2] - mean[(k + 1) * 3 + 2]); tn++; }
    }
    return n < 4 ? null : { r: r / n, g: g / n, b: b / n, tex: tn ? tex / tn / 3 : 0 };
  };
  let edge = 0, seamless = 0;
  for (let gy = 0; gy < gh; gy += 2) for (let gx = 0; gx < gw; gx += 2) {
    const k = gy * gw + gx; if (side[k] !== 1) continue;
    const nb = [k - 1, k + 1, k - gw, k + gw].some((j) => j >= 0 && j < gw * gh && side[j] === -1);
    if (!nb) continue;
    const a = stats(gx, gy, 1), v = stats(gx, gy, -1); if (!a || !v) continue;
    edge++;
    const dc = (Math.abs(a.r - v.r) + Math.abs(a.g - v.g) + Math.abs(a.b - v.b)) / 3;
    const tr = (a.tex + 1) / (v.tex + 1);
    // blown-out glass next to bright trim is "seamless" only because both are flat white: a real surface has texture
    const lum = (a.r + a.g + a.b) / 3;
    if (dc < (opts.colour ?? 12) && tr > 0.6 && tr < 1.6 && Math.min(a.tex, v.tex) >= (opts.minTexture ?? 0) && lum < (opts.maxLum ?? 225)) seamless++;
  }
  return edge < 8 ? 0 : seamless / edge;
}

/** Largest connected patch (share of the photo) of very dark pixels (mean of R,G,B below `maxLum`) inside region
 *  `id`, on a 4 px grid. */
export function darkBlob(rgb, lab, id, w, h, bbox, maxLum = 55) {
  const st = 4, [x0, y0, x1, y1] = bbox, gw = Math.floor((x1 - x0) / st) + 1, gh = Math.floor((y1 - y0) / st) + 1, g = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const i = (y0 + gy * st) * w + x0 + gx * st; if (lab[i] !== id) continue;
    if ((rgb[i * 3] + rgb[i * 3 + 1] + rgb[i * 3 + 2]) / 3 < maxLum) g[gy * gw + gx] = 1;
  }
  const seen = new Uint8Array(gw * gh); let best = 0;
  for (let k = 0; k < gw * gh; k++) {
    if (!g[k] || seen[k]) continue; let a = 0; const q = [k]; seen[k] = 1;
    while (q.length) { const j = q.pop(); a++; const x = j % gw; for (const m of [x > 0 ? j - 1 : -1, x < gw - 1 ? j + 1 : -1, j - gw, j + gw]) if (m >= 0 && m < gw * gh && g[m] && !seen[m]) { seen[m] = 1; q.push(m); } }
    if (a > best) best = a;
  }
  return (best * st * st) / (w * h);
}

/** Largest connected patch (share of the photo) of strongly coloured, smooth pixels inside region `id`: painted body
 *  work (a door edge, a pillar, a tailgate) that both outlines wrongly called outside. Scenery behind glass is rarely
 *  one large, evenly saturated surface. Computed on a 1/4 grid for speed. */
function paintBlob(rgb, lab, id, w, h, bbox) {
  const st = 4, gw = Math.ceil(w / st), gh = Math.ceil(h / st), g = new Uint8Array(gw * gh);
  const [x0, y0, x1, y1] = bbox;
  const sat = (i) => { const r = rgb[i * 3], gg = rgb[i * 3 + 1], b = rgb[i * 3 + 2], mx = Math.max(r, gg, b), mn = Math.min(r, gg, b); return mx < 60 ? 0 : (mx - mn) / mx; };
  for (let y = y0; y <= y1; y += st) for (let x = x0; x <= x1; x += st) {
    const i = y * w + x; if (lab[i] !== id || sat(i) < 0.55) continue;
    // smooth: the neighbour st px away has a similar colour
    const j = Math.min(w * h - 1, i + st), k = Math.min(w * h - 1, i + st * w);
    const d = (a, b) => Math.abs(rgb[a * 3] - rgb[b * 3]) + Math.abs(rgb[a * 3 + 1] - rgb[b * 3 + 1]) + Math.abs(rgb[a * 3 + 2] - rgb[b * 3 + 2]);
    if (d(i, j) < 45 && d(i, k) < 45) g[((y / st) | 0) * gw + ((x / st) | 0)] = 255;
  }
  const { comps } = components(g, gw, gh, 128);
  let best = 0; for (const c of comps) best = Math.max(best, c.area);
  return best / (gw * gh);
}

/** Where the studio horizon goes for a through-the-glass view: just below the lowest edge of the largest accepted
 *  opening (seen from inside, the wall fills the windows and the floor is hidden by the dash), or the gallery's own
 *  exterior horizon for views INTO the vehicle from outside (cargo area, open doors). Fraction of the height. */
export function interiorHorizon(accepted, w, h, shotType, galleryHorizon) {
  if ((shotType === "cargo" || shotType === "door_panel") && galleryHorizon) return galleryHorizon;
  const { comps } = components(accepted, w, h, 128);
  if (!comps.length) return galleryHorizon ?? 0.5;
  const big = comps.sort((a, b) => b.area - a.area)[0];
  return Math.min(0.72, Math.max(0.18, (big.bbox[3] + 0.04 * h) / h));
}

/**
 * Builds the result. `rgb` original (w x h), `accepted` outside alpha (0..255) from verifyRegions, `studio` the
 * gallery's studio parameters. Returns { out, unchanged, preservation, report }.
 */
/** The scene image scaled to cover the photo, with the scene's horizon placed at horizonFrac. RGB, w x h. */
export function sampleScene(scene, w, h, horizonFrac) {
  const yh = horizonFrac * h, sh = scene.h, sw = scene.w, hz = scene.horizon ?? 0.5;
  const k = Math.max(w / sw, yh / (hz * sh), (h - yh) / ((1 - hz) * sh));
  const top = yh - hz * sh * k, left = (w - sw * k) / 2;
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, Math.max(0, Math.round((y - top) / k)));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, Math.max(0, Math.round((x - left) / k)));
      const si = (sy * sw + sx) * 3, o = (y * w + x) * 3;
      out[o] = scene.data[si]; out[o + 1] = scene.data[si + 1]; out[o + 2] = scene.data[si + 2];
    }
  }
  return out;
}

export function composeInterior({ rgb, w, h }, accepted, studio, opts = {}) {
  const n = w * h;
  let outsidePx = 0; for (let i = 0; i < n; i++) if (accepted[i] >= 128) outsidePx++;
  if (outsidePx / n < (opts.minShare ?? 0.003)) return { unchanged: true, out: null, preservation: { vehiclePixels: n, preserved: n, changed: 0 }, outsideShare: outsidePx / n };
  // the studio as seen through the glass: same preset as the exterior photos, horizon set for this view, texture
  // scaled to the frame
  const horizonFrac = opts.horizonFrac ?? 0.5;
  const frame = { ox: 0, oy: 0, W: w, H: h };
  const geo = { bbox: { x0: w * 0.05, x1: w * 0.95, bw: w * 0.9, y0: h * 0.5, y1: h, bh: h * 0.5 }, feet: [{ x: w / 2, y: h }] };
  // the customer's environment as seen through the glass: its own scene image when given (aligned on its horizon),
  // otherwise the rendered studio preset
  const bg = opts.scene ? sampleScene(opts.scene, w, h, horizonFrac) : renderStudio(frame, geo, null, { ...studio, horizonFrac, horizonBlend: 1, pool: 0 }, opts.seed ?? 7).bg;
  // exposure match of the NEW pixels only: the studio is scaled to the brightness the original surroundings had
  // through this glass (tint and exposure of the photo stay as they were); gain limited to 0.55..1.6
  let so = 0, sn = 0, cnt = 0; const sc = [0, 0, 0];
  for (let i = 0; i < n; i++) if (accepted[i] >= 250) { so += rgb[i * 3] * 0.2126 + rgb[i * 3 + 1] * 0.7152 + rgb[i * 3 + 2] * 0.0722; sn += bg[i * 3] * 0.2126 + bg[i * 3 + 1] * 0.7152 + bg[i * 3 + 2] * 0.0722; for (let c = 0; c < 3; c++) sc[c] += rgb[i * 3 + c]; cnt++; }
  const gain = cnt && sn > 0 ? Math.min(1.6, Math.max(0.55, so / sn)) : 1;
  // v1.3 glass tint: the colour cast of everything seen through this glass (averaged over all of it), half strength,
  // at most +-6% per channel, applied to the NEW studio pixels only. Scenery colour and tint cannot be fully told
  // apart, hence the damping and the cap; the vehicle's own pixels are never touched.
  const mean = cnt ? (sc[0] + sc[1] + sc[2]) / 3 : 0;
  const tint = [0, 1, 2].map((c) => (cnt && mean > 0 ? Math.min(1.06, Math.max(0.94, 1 + ((sc[c] / mean) - 1) * 0.5)) : 1));
  // the old surroundings next to each boundary pixel (from fully outside pixels only), for decontamination
  const vehicleAlpha = new Uint8Array(n); for (let i = 0; i < n; i++) vehicleAlpha[i] = 255 - accepted[i];
  const oldBg = localBackground(rgb, vehicleAlpha, w, h, Math.max(4, Math.round(Math.max(w, h) / 600)));
  const out = new Uint8Array(n * 3);
  let preserved = 0, changed = 0, vehiclePixels = 0, replaced = 0, blended = 0;
  for (let i = 0; i < n; i++) {
    const a = vehicleAlpha[i], o = i * 3;
    if (a >= PROTECT) { out[o] = rgb[o]; out[o + 1] = rgb[o + 1]; out[o + 2] = rgb[o + 2]; continue; }
    const x = i % w, y = (i / w) | 0;
    if (a === 0) { replaced++; for (let c = 0; c < 3; c++) out[o + c] = Math.max(0, Math.min(255, Math.round(bg[o + c] * gain * tint[c]))); continue; }
    blended++;
    for (let c = 0; c < 3; c++) {
      const nb = bg[o + c] * gain * tint[c], ob = oldBg.at(x, y, c);
      out[o + c] = ob < 0 ? Math.round((a * rgb[o + c] + (255 - a) * nb) / 255) : Math.max(0, Math.min(255, Math.round(rgb[o + c] + ((255 - a) / 255) * (nb - ob))));
    }
  }
  for (let i = 0; i < n; i++) { if (vehicleAlpha[i] < PROTECT) continue; vehiclePixels++; const o = i * 3; if (out[o] === rgb[o] && out[o + 1] === rgb[o + 1] && out[o + 2] === rgb[o + 2]) preserved++; else changed++; }
  return { unchanged: false, out, gain: +gain.toFixed(3), tint: tint.map((t) => +t.toFixed(3)), outsideShare: +(outsidePx / n).toFixed(4), preservation: { vehiclePixels, preserved, changed, replaced, blended } };
}

/** Whole interior process for one photo, from the two outlines to the result (pure function, no files). */
export function processInterior({ rgb, w, h }, { primary, secondary }, shotType, studio, opts = {}) {
  const n = w * h;
  const cons = outsideConsensus(primary, secondary, n);
  const islands = fillGlassIslands(cons.outside, secondary, w, h);
  const ver = verifyRegions(cons.outside, w, h, shotType, { ...opts, rgb });
  const flags = new Set(ver.flags);
  // v1.3: no half-edited photos. When a sizeable region had to be kept for safety (possible body work, an opening
  // where no window should be), the other windows are not replaced either: the original photo is returned whole and
  // flagged, instead of a mix of studio and showroom in one picture.
  const safetyKept = ver.decisions.filter((d) => d.decision === "kept" && /body work|where windows are|vehicle surface|very dark patch/.test(d.reason) && d.share >= 0.01);
  // v1.5: what real windows show from inside a car is brighter than the cabin. If most of what would be replaced is
  // dark (median luminance < 120, or half of it below 100), it is far more likely upholstery, door trim or tinted
  // glass than scenery: nothing is replaced, the original is returned and flagged (found on Innova I64, door top).
  const dark = safetyKept.length ? null : darkReplacement(rgb, ver.accepted, n, opts.dark);
  if (dark) { safetyKept.push({ decision: "kept", reason: "area to replace is mostly dark (likely trim, upholstery or tinted glass)", share: dark.share, median: dark.median, darkShare: dark.darkShare }); flags.add("dark_area_kept"); }
  if (safetyKept.length) { ver.accepted.fill(0); flags.add("left_unchanged_for_safety"); }
  // objects completely surrounded by replaced glass (a sticker, a hanging ornament... or a piece of the old scenery
  // that an outline kept): never removed automatically, but a person must look
  const inv = new Uint8Array(n); for (let i = 0; i < n; i++) inv[i] = ver.accepted[i] >= 128 ? 0 : 255;
  const enclosed = components(inv, w, h, 128).comps
    .filter((c) => !c.border.top && !c.border.bottom && !c.border.left && !c.border.right && c.area / n >= 0.0005)
    .map((c) => ({ share: +(c.area / n).toFixed(4), bbox: c.bbox }));
  if (enclosed.length) flags.add("object_in_window");
  if (!secondary) flags.add("single_outline"); // only one outline: never delivered without a person looking
  if (cons.disputedShare > 0.01) flags.add("outline_disagreement");
  const horizonFrac = interiorHorizon(ver.accepted, w, h, shotType, opts.galleryHorizon);
  const res = composeInterior({ rgb, w, h }, ver.accepted, studio, { ...opts, horizonFrac });
  // glass check: does what is now seen through the glass have the brightness and colour cast of what was seen before?
  // (a consistency measurement, not proof that the real tint was reproduced: scenery colour and tint are mixed)
  const glass = res.unchanged ? null : glassCheck(rgb, res.out, ver.accepted, n);
  if (glass && (Math.abs(glass.lumRatio - 1) > 0.12 || glass.castDiff > 0.05)) flags.add("glass_mismatch");
  if (!res.unchanged) flags.add("glass_review"); // reflections and tint on the replaced glass need a person's check
  const verdict = res.unchanged ? (flags.has("left_unchanged_for_safety") ? "flagged" : "unchanged") : res.preservation.changed ? "failed_preservation" : flags.size > 1 ? "flagged" : "needs_review";
  return { ...res, report: { engine: INTERIOR_ENGINE, shotType, verdict, flags: [...flags], disputedShare: +cons.disputedShare.toFixed(4),
    outsideShare: res.outsideShare, islandsFilled: islands, enclosedObjects: enclosed, safetyKept, horizonFrac: +horizonFrac.toFixed(3), gain: res.gain ?? null, tint: res.tint ?? null, glass, regions: ver.decisions, preservation: res.preservation } };
}

/** Files in, files out (runs in the engine worker). If nothing may change, the ORIGINAL FILE is copied byte for byte. */
export async function runInterior({ originalPath, primaryPath, secondaryPath, shotType, studio, outDir, galleryHorizon, ruleOpts = {}, scenePath = null, sceneHorizon = 0.5 }) {
  const t0 = Date.now();
  fs.mkdirSync(outDir, { recursive: true });
  const img = await loadRgb(originalPath);
  // close-ups need no outline: they are never edited (the original file is returned)
  const primary = primaryPath ? (await loadMask(primaryPath, img.w, img.h)).alpha : new Uint8Array(img.w * img.h).fill(255);
  const secondary = secondaryPath ? (await loadMask(secondaryPath, img.w, img.h)).alpha : null;
  let scene = null;
  if (scenePath) { const { data, info } = await sharp(scenePath).removeAlpha().raw().toBuffer({ resolveWithObject: true }); scene = { data, w: info.width, h: info.height, horizon: sceneHorizon }; }
  const r = processInterior(img, { primary, secondary }, shotType, studio, { ...ruleOpts, galleryHorizon, scene });
  const report = { ...r.report, ms: 0, original: { w: img.w, h: img.h }, files: {} };
  if (r.unchanged) {
    const ext = path.extname(originalPath) || ".jpg";
    fs.copyFileSync(originalPath, path.join(outDir, "result" + ext));
    report.files = { result: "result" + ext, unchanged: true };
  } else {
    const buf = Buffer.from(r.out.buffer, r.out.byteOffset, r.out.length);
    await sharp(buf, { raw: { width: img.w, height: img.h, channels: 3 } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toFile(path.join(outDir, "result.jpg"));
    await sharp(buf, { raw: { width: img.w, height: img.h, channels: 3 } }).png({ compressionLevel: 6 }).toFile(path.join(outDir, "result.png"));
    // review overlay: replaced area tinted blue, preserved disputed/flagged areas left as they are
    const ov = Buffer.alloc(img.w * img.h * 3);
    const cons = outsideConsensus(primary, secondary, img.w * img.h);
    for (let i = 0; i < img.w * img.h; i++) {
      const o = i * 3, changedPx = r.out[o] !== img.rgb[o] || r.out[o + 1] !== img.rgb[o + 1] || r.out[o + 2] !== img.rgb[o + 2];
      const k = changedPx ? 0.55 : 0;
      ov[o] = Math.round(img.rgb[o] * (1 - k) + 40 * k); ov[o + 1] = Math.round(img.rgb[o + 1] * (1 - k) + 120 * k); ov[o + 2] = Math.round(img.rgb[o + 2] * (1 - k) + 255 * k);
      if (cons.disputed[i]) { ov[o] = Math.round(img.rgb[o] * 0.45 + 255 * 0.55); ov[o + 1] = Math.round(img.rgb[o + 1] * 0.45 + 160 * 0.55); ov[o + 2] = Math.round(img.rgb[o + 2] * 0.45); }
    }
    await sharp(ov, { raw: { width: img.w, height: img.h, channels: 3 } }).jpeg({ quality: 85 }).toFile(path.join(outDir, "changed-area.jpg"));
    report.files = { result: "result.jpg", lossless: "result.png", overlay: "changed-area.jpg" };
  }
  report.ms = Date.now() - t0;
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 1));
  return report;
}

/** Small image measurements for the automatic photo-type suggestion (no AI, no network). */
export async function shotFeatures({ path: file }) {
  const W = 96, H = 72;
  const { data } = await sharp(file, { failOn: "none" }).rotate().resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const L = new Float32Array(W * H), S = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    L[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); S[i] = mx ? (mx - mn) / mx : 0; }
  const band = (y0, y1, x0 = 0, x1 = 1) => { let s = 0, n = 0; for (let y = Math.floor(y0 * H); y < Math.floor(y1 * H); y++) for (let x = Math.floor(x0 * W); x < Math.floor(x1 * W); x++) { s += L[y * W + x]; n++; } return s / Math.max(1, n); };
  let edges = 0, dark = 0, bright = 0, sat = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; const gx = L[i + 1] - L[i - 1], gy = L[i + W] - L[i - W]; if (Math.hypot(gx, gy) > 40) edges++; }
  for (let i = 0; i < W * H; i++) { if (L[i] < 50) dark++; if (L[i] > 200) bright++; sat += S[i]; }
  const n = W * H;
  return { top: band(0, 0.3), mid: band(0.3, 0.7), bottom: band(0.7, 1), center: band(0.25, 0.75, 0.25, 0.75), border: (band(0, 0.15) + band(0.85, 1)) / 2,
    edges: edges / n, dark: dark / n, bright: bright / n, sat: sat / n, aspect: W / H };
}

/** Local, $0: how "studio-like" the photo's surroundings already are. Looks only at a border frame (top 18%, left and
 *  right 10%), where a dealer lot shows its texture (cars, buildings, trees) and a studio shows a smooth, neutral,
 *  evenly lit backdrop. Used to skip photos that need no background replacement. */
export async function borderStats({ path: file }) {
  const W = 240, H = 180;
  const { data } = await sharp(file, { failOn: "none" }).rotate().resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0, sum = 0, sum2 = 0, sat = 0, edges = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    if (!(y < H * 0.18 || x < W * 0.1 || x > W * 0.9)) continue;
    const i = (y * W + x) * 3, L = (k) => 0.2126 * data[k] + 0.7152 * data[k + 1] + 0.0722 * data[k + 2];
    const l = L(i), mx = Math.max(data[i], data[i + 1], data[i + 2]), mn = Math.min(data[i], data[i + 1], data[i + 2]);
    n++; sum += l; sum2 += l * l; sat += mx ? (mx - mn) / mx : 0;
    if (Math.abs(L(i + 3) - L(i - 3)) + Math.abs(L(i + W * 3) - L(i - W * 3)) > 24) edges++;
  }
  const mean = sum / n;
  return { mean: +mean.toFixed(1), sd: +Math.sqrt(Math.max(0, sum2 / n - mean * mean)).toFixed(1), sat: +(sat / n).toFixed(3), edges: +(edges / n).toFixed(3) };
}

/** Median luminance and share of dark pixels (< 100) of the area to be replaced; returns them when it is mostly dark. */
export function darkReplacement(rgb, accepted, n, o = {}) {
  const medMax = o?.median ?? 120, darkMax = o?.darkShare ?? 0.5;
  const hist = new Uint32Array(256); let c = 0;
  for (let i = 0; i < n; i++) if (accepted[i] >= 128) { const q = i * 3; hist[Math.round(rgb[q] * 0.2126 + rgb[q + 1] * 0.7152 + rgb[q + 2] * 0.0722)]++; c++; }
  if (c < n * 0.002) return null;
  let acc = 0, median = 0, dk = 0; for (let k = 0; k < 256; k++) { acc += hist[k]; if (!median && acc >= c / 2) median = k; if (k < 100) dk += hist[k]; }
  const darkShare = dk / c;
  return median < medMax || darkShare >= darkMax ? { share: +(c / n).toFixed(4), median, darkShare: +darkShare.toFixed(2) } : null;
}

/** Brightness ratio and colour-cast difference between the original and the new content of the replaced glass. */
export function glassCheck(rgb, out, accepted, n) {
  const a = [0, 0, 0], b = [0, 0, 0]; let c = 0;
  for (let i = 0; i < n; i++) if (accepted[i] >= 250) { for (let k = 0; k < 3; k++) { a[k] += rgb[i * 3 + k]; b[k] += out[i * 3 + k]; } c++; }
  if (!c) return null;
  const la = (a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722) / c, lb = (b[0] * 0.2126 + b[1] * 0.7152 + b[2] * 0.0722) / c;
  const ca = a.map((x) => x / (a[0] + a[1] + a[2] || 1)), cb = b.map((x) => x / (b[0] + b[1] + b[2] || 1));
  return { lumRatio: +(lb / (la || 1)).toFixed(3), castDiff: +Math.max(...[0, 1, 2].map((k) => Math.abs(ca[k] - cb[k]))).toFixed(3), pixels: c };
}

/** Strict decode of the original: any JPEG/PNG warning (truncated data, extraneous bytes, bad markers) means the file
 *  is damaged. The original is never modified; a damaged photo is flagged and an edited version cannot be approved. */
export async function integrity({ path: file }) {
  try { await sharp(file, { failOn: "warning" }).rotate().resize(64, 64, { fit: "inside" }).raw().toBuffer(); return { ok: true }; }
  catch (e) { return { ok: false, detail: String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 160) }; }
}
