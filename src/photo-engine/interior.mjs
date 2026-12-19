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

export const INTERIOR_ENGINE = "interior-background-1.0";

/** Photo types (shot types). Exterior photos use the exterior studio process; every other type uses this engine. */
export const SHOT_TYPES = {
  exterior: "Exterior",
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
 * Consensus outside mask. Inputs are VEHICLE alphas (255 = vehicle) from two independent outlines of the same photo.
 * outside = min(outside1, outside2): a pixel counts as outside only as far as both agree. `disputed` marks pixels one
 * outline calls clearly outside (>= 200) while the other calls clearly vehicle (>= 200): they are kept as vehicle.
 */
export function outsideConsensus(primary, secondary, n) {
  const out = new Uint8Array(n), disputed = new Uint8Array(n);
  let nd = 0;
  for (let i = 0; i < n; i++) {
    const o1 = 255 - primary[i], o2 = secondary ? 255 - secondary[i] : o1;
    out[i] = Math.min(o1, o2);
    if (secondary && ((o1 >= 200 && secondary[i] >= 200) || (o2 >= 200 && primary[i] >= 200))) { disputed[i] = 1; nd++; }
  }
  return { outside: out, disputed, disputedShare: nd / n };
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
    if (decision === "replace") keep.add(c.id);
    decisions.push({ decision, reason, share: +share.toFixed(4), bbox: c.bbox });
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
export function composeInterior({ rgb, w, h }, accepted, studio, opts = {}) {
  const n = w * h;
  let outsidePx = 0; for (let i = 0; i < n; i++) if (accepted[i] >= 128) outsidePx++;
  if (outsidePx / n < (opts.minShare ?? 0.003)) return { unchanged: true, out: null, preservation: { vehiclePixels: n, preserved: n, changed: 0 }, outsideShare: outsidePx / n };
  // the studio as seen through the glass: same preset as the exterior photos, horizon set for this view, texture
  // scaled to the frame
  const horizonFrac = opts.horizonFrac ?? 0.5;
  const frame = { ox: 0, oy: 0, W: w, H: h };
  const geo = { bbox: { x0: w * 0.05, x1: w * 0.95, bw: w * 0.9, y0: h * 0.5, y1: h, bh: h * 0.5 }, feet: [{ x: w / 2, y: h }] };
  const { bg } = renderStudio(frame, geo, null, { ...studio, horizonFrac, horizonBlend: 1, pool: 0 }, opts.seed ?? 7);
  // exposure match of the NEW pixels only: the studio is scaled to the brightness the original surroundings had
  // through this glass (tint and exposure of the photo stay as they were); gain limited to 0.55..1.6
  let so = 0, sn = 0, cnt = 0;
  for (let i = 0; i < n; i++) if (accepted[i] >= 250) { so += rgb[i * 3] * 0.2126 + rgb[i * 3 + 1] * 0.7152 + rgb[i * 3 + 2] * 0.0722; sn += bg[i * 3] * 0.2126 + bg[i * 3 + 1] * 0.7152 + bg[i * 3 + 2] * 0.0722; cnt++; }
  const gain = cnt && sn > 0 ? Math.min(1.6, Math.max(0.55, so / sn)) : 1;
  // the old surroundings next to each boundary pixel (from fully outside pixels only), for decontamination
  const vehicleAlpha = new Uint8Array(n); for (let i = 0; i < n; i++) vehicleAlpha[i] = 255 - accepted[i];
  const oldBg = localBackground(rgb, vehicleAlpha, w, h, Math.max(4, Math.round(Math.max(w, h) / 600)));
  const out = new Uint8Array(n * 3);
  let preserved = 0, changed = 0, vehiclePixels = 0, replaced = 0, blended = 0;
  for (let i = 0; i < n; i++) {
    const a = vehicleAlpha[i], o = i * 3;
    if (a >= PROTECT) { out[o] = rgb[o]; out[o + 1] = rgb[o + 1]; out[o + 2] = rgb[o + 2]; continue; }
    const x = i % w, y = (i / w) | 0;
    if (a === 0) { replaced++; for (let c = 0; c < 3; c++) out[o + c] = Math.max(0, Math.min(255, Math.round(bg[o + c] * gain))); continue; }
    blended++;
    for (let c = 0; c < 3; c++) {
      const nb = bg[o + c] * gain, ob = oldBg.at(x, y, c);
      out[o + c] = ob < 0 ? Math.round((a * rgb[o + c] + (255 - a) * nb) / 255) : Math.max(0, Math.min(255, Math.round(rgb[o + c] + ((255 - a) / 255) * (nb - ob))));
    }
  }
  for (let i = 0; i < n; i++) { if (vehicleAlpha[i] < PROTECT) continue; vehiclePixels++; const o = i * 3; if (out[o] === rgb[o] && out[o + 1] === rgb[o + 1] && out[o + 2] === rgb[o + 2]) preserved++; else changed++; }
  return { unchanged: false, out, gain: +gain.toFixed(3), outsideShare: +(outsidePx / n).toFixed(4), preservation: { vehiclePixels, preserved, changed, replaced, blended } };
}

/** Whole interior process for one photo, from the two outlines to the result (pure function, no files). */
export function processInterior({ rgb, w, h }, { primary, secondary }, shotType, studio, opts = {}) {
  const n = w * h;
  const cons = outsideConsensus(primary, secondary, n);
  const ver = verifyRegions(cons.outside, w, h, shotType, opts);
  const flags = new Set(ver.flags);
  if (!secondary) flags.add("single_outline"); // only one outline: never delivered without a person looking
  if (cons.disputedShare > 0.01) flags.add("outline_disagreement");
  const horizonFrac = interiorHorizon(ver.accepted, w, h, shotType, opts.galleryHorizon);
  const res = composeInterior({ rgb, w, h }, ver.accepted, studio, { ...opts, horizonFrac });
  if (!res.unchanged) flags.add("glass_review"); // reflections and tint on the replaced glass need a person's check
  const verdict = res.unchanged ? "unchanged" : res.preservation.changed ? "failed_preservation" : flags.size > 1 ? "flagged" : "needs_review";
  return { ...res, report: { engine: INTERIOR_ENGINE, shotType, verdict, flags: [...flags], disputedShare: +cons.disputedShare.toFixed(4),
    outsideShare: res.outsideShare, horizonFrac: +horizonFrac.toFixed(3), gain: res.gain ?? null, regions: ver.decisions, preservation: res.preservation } };
}

/** Files in, files out (runs in the engine worker). If nothing may change, the ORIGINAL FILE is copied byte for byte. */
export async function runInterior({ originalPath, primaryPath, secondaryPath, shotType, studio, outDir, galleryHorizon }) {
  const t0 = Date.now();
  fs.mkdirSync(outDir, { recursive: true });
  const img = await loadRgb(originalPath);
  // close-ups need no outline: they are never edited (the original file is returned)
  const primary = primaryPath ? (await loadMask(primaryPath, img.w, img.h)).alpha : new Uint8Array(img.w * img.h).fill(255);
  const secondary = secondaryPath ? (await loadMask(secondaryPath, img.w, img.h)).alpha : null;
  const r = processInterior(img, { primary, secondary }, shotType, studio, { galleryHorizon });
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
  const { data } = await sharp(file).rotate().resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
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
