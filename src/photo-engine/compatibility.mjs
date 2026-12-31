// Background compatibility, measured from the ORIGINAL photo only ($0, local). The vehicle's genuine reflections and
// shading are evidence of where it really was; the environment must be one that could have produced them. Nothing
// here ever changes the vehicle or its reflections: an incompatible photo gets a different environment, or a person.
import sharp from "sharp";
import { measureOutdoorLight } from "./outdoor-light.mjs";

const hueName = (h) => (h < 15 || h >= 330 ? "red" : h < 45 ? "orange/warm" : h < 70 ? "yellow" : h < 165 ? "green" : h < 200 ? "cyan" : h < 255 ? "blue" : "purple");

/** Measures reflections, highlights, paint, shadow and framing inside / around the vehicle outline. */
export async function measureCompatibility({ originalPath, vehicleMaskPath }) {
  const t0 = Date.now();
  const { data, info } = await sharp(originalPath, { failOn: "none" }).rotate().resize(1200, 1200, { fit: "inside" }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const mk = await sharp(vehicleMaskPath).resize(W, H, { fit: "fill" }).greyscale().extractChannel(0).raw().toBuffer();
  const { growMask } = await import("./detect.mjs");
  for (let i = 0; i < mk.length; i++) mk[i] = mk[i] > 127 ? 255 : 0;
  const body = await growMask(mk, W, H, 4, 250);   // eroded (narrowed) outline: the body without its edges
  let x1 = W, y1 = H, x2 = 0, y2 = 0, vn = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mk[y * W + x] > 127) { vn++; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  if (!vn) return { ok: false, reason: "no vehicle outline" };
  const vh = y2 - y1 + 1, vw = x2 - x1 + 1;
  const hsv = (r, g, b) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
    if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360; return [h, mx ? d / mx : 0, mx / 255]; };
  // paint: the body's typical colour (mid-brightness pixels)
  const vals = [], sats = [], hues = [];
  for (let i = 0; i < W * H; i++) if (body[i] > 127) { const [h, s, v] = hsv(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]); vals.push(v); sats.push(s); hues.push([h, s, v]); }
  const sorted = [...vals].sort((a, b) => a - b), q = (p) => sorted[Math.floor(p * (sorted.length - 1))] ?? 0;
  const paintV = q(0.5), mids = hues.filter(([, , v]) => v >= q(0.3) && v <= q(0.7));
  const paintS = mids.reduce((a, [, s]) => a + s, 0) / Math.max(1, mids.length);
  let hx = 0, hy = 0; for (const [h, s] of mids) { hx += Math.cos(h * Math.PI / 180) * s; hy += Math.sin(h * Math.PI / 180) * s; }
  const paintH = (Math.atan2(hy, hx) * 180 / Math.PI + 360) % 360;
  const paint = { lightness: +paintV.toFixed(2), saturation: +paintS.toFixed(2), hue: Math.round(paintH), name: paintS < 0.28 ? (paintV > 0.7 ? "white/silver" : paintV > 0.38 ? "grey/silver" : "black/dark") : hueName(paintH) };
  // coloured reflections: clearly saturated colour that is not the paint's own colour, upper 60 % of the body
  const refl = {}; let upperN = 0;
  const yCut = y1 + 0.6 * vh;
  for (let y = y1; y < yCut; y++) for (let x = x1; x <= x2; x++) { const i = y * W + x; if (body[i] <= 127) continue; upperN++;
    const [h, s, v] = hsv(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
    if (s < 0.3 || v < 0.25) continue;
    const dh = Math.min(Math.abs(h - paintH), 360 - Math.abs(h - paintH));
    if (paint.saturation >= 0.28 && dh < 35) continue;
    const n = hueName(h); refl[n] = (refl[n] ?? 0) + 1; }
  const reflections = Object.entries(refl).map(([name, n]) => ({ name, share: +(n / Math.max(1, upperN)).toFixed(4) })).filter((r) => r.share >= 0.005).sort((a, b) => b.share - a.share);
  // highlights on the glossy upper half (hood, roof, glass): small round clipped dots = point lights (spotlights),
  // long thin streaks = tubes, panels or windows. Measured 29 Dec 2026 on 26 photos: a density of >= 2 dots per
  // 10,000 body pixels separated spotlit mall photos from outdoor ones; very bright paint (white cars in sun) clips
  // everywhere and cannot be read.
  const up = new Uint8Array(W * H), yHalf = y1 + 0.5 * vh; let upN = 0;
  for (let y = y1; y < yHalf; y++) for (let x = x1; x <= x2; x++) { const i = y * W + x; if (body[i] > 127) { up[i] = 1; upN++; } }
  const clip = new Uint8Array(W * H); let clipN = 0;
  for (let i = 0; i < W * H; i++) if (up[i] && Math.min(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]) >= 240) { clip[i] = 1; clipN++; }
  const seen = new Uint8Array(W * H); let points = 0, lines = 0; const st = [];
  for (let s0 = 0; s0 < clip.length; s0++) {
    if (!clip[s0] || seen[s0]) continue;
    let n = 0, bx1 = W, by1 = H, bx2 = 0, by2 = 0; st.push(s0); seen[s0] = 1;
    while (st.length) { const i = st.pop(); n++; const x = i % W, y = (i / W) | 0; if (x < bx1) bx1 = x; if (x > bx2) bx2 = x; if (y < by1) by1 = y; if (y > by2) by2 = y;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < clip.length && clip[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    const bw = bx2 - bx1 + 1, bh = by2 - by1 + 1;
    if (n >= 3 && n <= 60 && Math.max(bw, bh) <= 3 * Math.min(bw, bh) + 1) points++;
    if (n >= 10 && Math.max(bw, bh) >= 0.04 * vw && Math.max(bw, bh) >= 4 * Math.min(bw, bh)) lines++;
  }
  const density = points / Math.max(1, upN / 1e4), clipPct = 100 * clipN / Math.max(1, upN);
  const highlights = { points, lines, density: +density.toFixed(2), clippedPct: +clipPct.toFixed(2),
    // thresholds set 29 Dec 2026 on 30 hand-labelled indoor photos (17 right, 7 wrong, 6 undecided; tuning data, not validated)
    pattern: clipPct > 10 ? "unreadable (very bright paint)" : lines >= 4 ? "long light lines (tubes, panels or windows)" : density >= 2.5 ? "many small point lights"
      : density < 2 && clipPct < 1.5 && lines <= 2 ? "soft, diffuse light" : "mixed" };
  // ground shadow beside / under the vehicle: darkness left vs right of the vehicle at its base -> light direction
  const lum = (i) => 0.299 * data[i * 3] + 0.587 * data[i * 3 + 1] + 0.114 * data[i * 3 + 2];
  const band = (xa, xb) => { const v = []; for (let y = Math.min(H - 1, y2 - Math.round(0.03 * vh)); y < Math.min(H, y2 + Math.round(0.08 * vh)); y++) for (let x = Math.max(0, xa); x < Math.min(W, xb); x++) { const i = y * W + x; if (mk[i] <= 127) v.push(lum(i)); } v.sort((a, b) => a - b); return v.length > 50 ? v[Math.floor(v.length / 2)] : null; };
  const far = (() => { const v = []; for (let y = Math.min(H - 1, y2 + Math.round(0.1 * vh)); y < Math.min(H, y2 + Math.round(0.25 * vh)); y++) for (let x = 0; x < W; x++) v.push(lum(y * W + x)); v.sort((a, b) => a - b); return v.length > 50 ? v[Math.floor(v.length / 2)] : null; })();
  const L = band(x1 - Math.round(0.15 * vw), x1 + Math.round(0.1 * vw)), R = band(x2 - Math.round(0.1 * vw), x2 + Math.round(0.15 * vw)), U = band(x1 + Math.round(0.3 * vw), x2 - Math.round(0.3 * vw));
  const shadow = { underVsGround: U && far ? +(U / far).toFixed(2) : null, leftVsRight: L && R ? +(L / R).toFixed(2) : null,
    direction: L && R ? (L / R < 0.8 ? "shadow falls to the left (light from the right)" : R / L < 0.8 ? "shadow falls to the right (light from the left)" : "even (light from above or soft)") : "unknown" };
  // framing: how much of the frame the vehicle fills and how much ground shows below it
  const framing = { fill: +(vw * vh / (W * H)).toFixed(2), groundBelow: +((H - 1 - y2) / H).toFixed(2), wide: vw / W > 0.85 || vh / H > 0.8 };
  const light = await measureOutdoorLight(originalPath, vehicleMaskPath).catch(() => null);
  const surroundings = measureSurroundings(data, W, H, await growMask(mk, W, H, 6, 8));
  return { ok: true, ms: Date.now() - t0, paint, reflections, highlights, shadow, framing, outdoorLight: light, surroundings };
}

/** The ORIGINAL surroundings' light (added 30 Dec 2026 after Stage 3a): how bright the place is, and what the visible
 *  light sources look like above the vehicle line (long tubes, small spotlights, large windows or panels). It only
 *  steers which environment is suggested; a person confirms the choice, and the vehicle is never changed. */
export function measureSurroundings(data, W, H, vmask) {
  const lumAt = (i) => (0.299 * data[i * 3] + 0.587 * data[i * 3 + 1] + 0.114 * data[i * 3 + 2]) / 255;
  const vals = []; let dark = 0;
  for (let i = 0; i < W * H; i++) if (vmask[i] <= 127) { const l = lumAt(i); vals.push(l); if (l < 0.2) dark++; }
  vals.sort((a, b) => a - b);
  const bgLuma = vals.length ? vals[Math.floor(vals.length / 2)] : null;
  // bright light sources in the upper 60 % of the frame, outside the vehicle
  const yMax = Math.round(H * 0.6), bright = new Uint8Array(W * H);
  for (let y = 0; y < yMax; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (vmask[i] <= 127 && Math.min(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]) >= 235) bright[i] = 1; }
  const seen = new Uint8Array(W * H), st = []; let tubes = 0, spots = 0, panels = 0, brightN = 0;
  for (let s0 = 0; s0 < W * yMax; s0++) {
    if (!bright[s0] || seen[s0]) continue;
    let n = 0, bx1 = W, by1 = H, bx2 = 0, by2 = 0; st.push(s0); seen[s0] = 1;
    while (st.length) { const i = st.pop(); n++; const x = i % W, y = (i / W) | 0; if (x < bx1) bx1 = x; if (x > bx2) bx2 = x; if (y < by1) by1 = y; if (y > by2) by2 = y;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < W * yMax && bright[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    brightN += n;
    const bw = bx2 - bx1 + 1, bh = by2 - by1 + 1, len = Math.max(bw, bh), wid = Math.min(bw, bh);
    const fill = n / (bw * bh);
    if (len >= 0.06 * W && len >= 5 * wid) tubes++;
    else if (n >= 4 && n <= 0.0006 * W * H && len <= 2.5 * wid + 2) spots++;
    else if (n > 0.004 * W * H && fill > 0.35) panels++;
  }
  return { bgLuma: bgLuma == null ? null : +bgLuma.toFixed(3), darkShare: +(dark / Math.max(1, vals.length)).toFixed(3), tubes, spots, panels,
    brightShare: +(brightN / (W * yMax)).toFixed(4) };
}

/** Ranks environments for a photo. `place` is "indoor" | "outdoor" (SigLIP). Pure (tested). */
export function recommend(m, place, collections) {
  const greens = m.reflections.filter((r) => r.name === "green").reduce((a, r) => a + r.share, 0);
  const blues = m.reflections.filter((r) => r.name === "blue" || r.name === "cyan").reduce((a, r) => a + r.share, 0);
  const strong = m.reflections.filter((r) => r.share >= 0.03 && r.name !== "green" && r.name !== "blue" && r.name !== "cyan");
  const pts = m.highlights.pattern.startsWith("many small"), lines = m.highlights.pattern.startsWith("long"), soft = m.highlights.pattern.startsWith("soft");
  const out = [];
  for (const c of collections) for (const v of c.variants) {
    const reasons = [], against = [];
    let s = 0;
    const outdoorC = c.key === "outdoor-lot" || c.key === "landscape";
    if (place === "indoor" && outdoorC) { s -= 3; against.push("indoor photo: the paint reflects ceilings and indoor lights, not open sky"); }
    if (place === "outdoor" && !outdoorC) { s -= 3; against.push("outdoor photo: the paint reflects sky and surroundings, not a room"); }
    if (place === "indoor" && !outdoorC) { s += 1; reasons.push("indoor photo, indoor environment"); }
    if (place === "outdoor" && outdoorC) { s += 1; reasons.push("outdoor photo, outdoor environment"); }
    // light sources the paint shows
    if (c.key === "showroom") {
      if (v.key === "spotlight-grid") { if (pts) { s += 3; reasons.push("many point-light reflections match a spotlight grid"); } else if (soft) s -= 1; }
      if (v.key === "tube-ceiling") { if (lines) { s += 3; reasons.push("long light-line reflections match linear ceiling tubes"); } else if (pts) { s -= 1; against.push("point-light reflections, not tubes"); } }
      if (v.key === "daylight-grid") { if (soft || lines) { s += 2; reasons.push("soft or panel-like reflections suit a luminous ceiling"); } else if (pts) s -= 1; }
    }
    if (c.key === "charcoal") { if (lines) { s += 2; reasons.push("light-line reflections match the ceiling light panels"); } if (pts) { s -= 1; against.push("many point lights in the paint, the panels give long highlights"); } }
    if (c.key === "gray-studio" || c.key === "white-booth") {
      if (soft) { s += 2; reasons.push("soft, diffuse reflections suit a studio's large soft light"); }
      if (pts) { s -= 2; against.push("the paint shows many small point lights a studio softbox would not make"); }
    }
    // paint vs walls
    if (c.key === "gray-studio") {
      const dark = m.paint.lightness < 0.38, light = m.paint.name === "white/silver";
      if (v.key === "lighter" && dark) { s += 1; reasons.push("light walls separate a dark car"); }
      if (v.key === "darker" && light) { s += 1; reasons.push("darker walls separate a white or silver car"); }
      if (v.key === "darker" && dark) s -= 1; if (v.key === "lighter" && light) s -= 1;
    }
    if (c.key === "white-booth" && v.key === "contrast" && m.paint.name === "white/silver") { s += 1; reasons.push("contrast version keeps a white car from disappearing"); }
    // coloured reflections from the real surroundings
    if (greens >= 0.02) {
      if (c.key === "landscape") { s += 3; reasons.push(`green foliage reflected in the paint (${(greens * 100).toFixed(0)}% of the upper body) fits trees and lawns`); }
      else if (v.key === "modern-dealership") { s += 1; reasons.push("trees in this scene can explain some green reflection"); }
      else { s -= 3; against.push(`green reflection in the paint (${(greens * 100).toFixed(0)}%) has no source in this environment`); }
    }
    if (blues >= 0.03 && outdoorC) { s += 1; reasons.push("blue sky reflected in the paint"); }
    for (const r of strong) { if (c.key !== "landscape" && !(r.name.includes("warm") && c.key === "showroom" && v.key === "spotlight-grid")) { s -= 2; against.push(`strong ${r.name} reflection (${(r.share * 100).toFixed(0)}%) from the original surroundings`); } }
    // outdoor weather
    let weather = null;
    if (outdoorC && m.outdoorLight) {
      weather = m.outdoorLight.light === "sun" ? "sun" : m.outdoorLight.light === "overcast" ? "overcast" : null;
      if (!weather) against.push("sun or overcast could not be told reliably: choose the weather by eye");
    }
    out.push({ collection: c.key, collectionName: c.name, variant: v.key, variantName: v.name, weather, score: s, reasons, against });
  }
  out.sort((a, b) => b.score - a.score);
  const best = out[0];
  const certain = best && best.score >= 3 && !best.against.length && (out[1]?.score ?? -99) <= best.score;
  // nothing suits this photo well enough: flag it rather than produce an unrealistic result
  const noCompatible = !best || best.score < 1;
  return { ranked: out, best, needsPerson: !certain || noCompatible, noCompatible, note: "Recommendations never change the vehicle or its reflections; an incompatible photo gets another environment or goes to a person." };
}
