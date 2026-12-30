// Original-photo suitability, checked locally BEFORE any Photoroom credit is used ($0). Finds:
//  - objects in front of / attached to the vehicle that a background remover would keep with it (tables, stands,
//    brochures, people, plants, chairs, a second vehicle),
//  - a vehicle cut off by the frame,
//  - photos where the vehicle itself is not recognised confidently.
// It never repairs anything: a clear problem stops the photo, an uncertain one goes to a person.
import sharp from "sharp";
import { detectInstances, growMask, rasterise, VEHICLE_CLASSES } from "./detect.mjs";
import { independentOutline } from "./independent.mjs";

export let HIDDEN_BLOCK = 0.05, HIDDEN_REVIEW = 0.02;
export function setHiddenThresholds(b, r) { HIDDEN_BLOCK = b; HIDDEN_REVIEW = r; }
/** Pure decision from the measurements (tested). */
export function suitabilityDecision(m) {
  const reasons = [], review = [];
  if (!m.vehicleFound) return { verdict: "block", reasons: ["no vehicle recognised"], review };
  if (m.vehicleScore < 0.5) review.push(`vehicle recognised with low confidence (${Math.round(m.vehicleScore * 100)}%)`);
  for (const o of m.obstructions) {
    const t = `${o.name} in front of the vehicle, hiding ${(o.hides * 100).toFixed(1)}% of it`;
    if (o.hides >= 0.02 && o.score >= 0.45) reasons.push(t); else review.push(t);
  }
  // class-agnostic: something the background remover would keep (salient) standing INSIDE the vehicle's outline
  // where the vehicle is hidden (a display stand, an easel, a sign, a table, any unknown object)
  if ((m.hiddenBySalient ?? 0) >= HIDDEN_BLOCK) reasons.push(`an object in front hides part of the vehicle (${((m.hiddenBySalient) * 100).toFixed(1)}% of it)`);
  else if ((m.hiddenBySalient ?? 0) >= HIDDEN_REVIEW) review.push(`something may be standing in front of the vehicle (${((m.hiddenBySalient) * 100).toFixed(1)}% of it)`);
  if (m.attachedSalient >= 0.06) reasons.push(`other objects joined to the vehicle would be kept with it (${(m.attachedSalient * 100).toFixed(0)}% of the vehicle's size)`);
  else if (m.attachedSalient >= 0.025) review.push(`possible objects joined to the vehicle (${(m.attachedSalient * 100).toFixed(1)}% of its size)`);
  for (const [side, share] of Object.entries(m.cut)) {
    if (side === "bottom") { if (share >= 0.25) review.push(`vehicle touches the bottom of the frame along ${(share * 100).toFixed(0)}% of its width (wheels or bumper may be cut off)`); continue; }
    if (share >= 0.25) reasons.push(`vehicle cut off at the ${side} of the frame`);
    else if (share >= 0.05) review.push(`vehicle may be cut off at the ${side} of the frame`);
  }
  for (const v of m.otherVehicles ?? []) {
    const t = `another vehicle ${v.relation} (${Math.round(v.sizeVsMain * 100)}% of its size)`;
    if (v.relation === "beside it" && v.sizeVsMain >= 0.4) reasons.push(t); else if (v.sizeVsMain >= 0.15) review.push(t);
  }
  return { verdict: reasons.length ? "block" : review.length ? "review" : "ok", reasons, review };
}

/** Measures an original. Writes the vehicle outline (rfdetr) and the salient outline (ISNet) next to `workPrefix`. */
export async function suitability({ originalPath, rfModel, isnetModel, workPrefix }) {
  const t0 = Date.now();
  const det = await detectInstances({ imagePath: originalPath, modelPath: rfModel, tiles: [1, 1], threshold: 0.3 });
  const { W, H } = det;
  // main vehicle: the same rule as the independent outline (large, central, confident)
  const sc = (d) => { const [a, b, c, e] = d.box; const area = (c - a) * (e - b) / (W * H), cx = ((a + c) / 2 - W / 2) / W, cy = ((b + e) / 2 - H / 2) / H;
    return area * (1 - 1.2 * Math.abs(cx)) * (1 - 0.8 * Math.abs(cy)) * d.score; };
  const vehicles = det.instances.filter((d) => VEHICLE_CLASSES.has(d.cls));
  const main = vehicles.sort((a, b) => sc(b) - sc(a))[0];
  if (!main) return { ms: Date.now() - t0, decision: suitabilityDecision({ vehicleFound: false }), measures: { vehicleFound: false } };
  const vm = rasterise(main, W, H);
  let vn = 0, bx1 = W, by1 = H, bx2 = 0, by2 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (vm[y * W + x]) { vn++; if (x < bx1) bx1 = x; if (x > bx2) bx2 = x; if (y < by1) by1 = y; if (y > by2) by2 = y; }
  const vw = bx2 - bx1 + 1, vh = by2 - by1 + 1;
  // the vehicle's silhouette with holes filled: inside both its row span and its column span. Pixels of another object
  // inside it but not part of the vehicle are pixels where that object hides the vehicle (a person seen THROUGH the
  // windows is inside the vehicle outline and does not count).
  const rowL = new Int32Array(H).fill(W), rowR = new Int32Array(H).fill(-1), colT = new Int32Array(W).fill(H), colB = new Int32Array(W).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (vm[y * W + x]) { if (x < rowL[y]) rowL[y] = x; if (x > rowR[y]) rowR[y] = x; if (y < colT[x]) colT[x] = y; if (y > colB[x]) colB[x] = y; }
  const inSil = (x, y) => x >= rowL[y] && x <= rowR[y] && y >= colT[x] && y <= colB[x];
  // widened vehicle zone for "touching"
  const near = await growMask(Buffer.from(vm.map((v) => v * 255)), W, H, 8, 10);
  // 1. recognised objects over or touching the vehicle (not the vehicle itself)
  const obstructions = [], otherVehicles = [];
  for (const d of det.instances) {
    if (d === main) continue;
    const m = rasterise(d, W, H);
    let n = 0, overBox = 0, touch = 0, hides = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (!m[i]) continue; n++;
      if (x >= bx1 && x <= bx2 && y >= by1 && y <= by2) overBox++; if (near[i] > 127) touch++; if (!vm[i] && inSil(x, y)) hides++; }
    if (!n || !touch) continue;
    // depth from the ground line: something standing in front of (or level with) the vehicle reaches down to about the
    // vehicle's lowest point; something behind it ends higher up (its base is hidden by the vehicle or further away)
    const front = d.box[3] >= by2 - 0.12 * vh;
    if (VEHICLE_CLASSES.has(d.cls)) {
      if (front && n >= 0.4 * vn) { otherVehicles.push({ name: d.name, relation: "beside it", sizeVsMain: +(n / vn).toFixed(2), box: d.box }); continue; }
      if (n < 0.05 * vn || overBox / n < 0.1) continue;
      otherVehicles.push({ name: d.name, relation: front ? "beside it" : "behind it, overlapping", sizeVsMain: +(n / vn).toFixed(2), box: d.box });
      continue;
    }
    const hideShare = hides / vn;
    if (hideShare < 0.004 && !(front && overBox / vn >= 0.01)) continue;
    obstructions.push({ name: d.name, score: +d.score.toFixed(2), hides: +Math.max(hideShare, front ? overBox / vn / 4 : 0).toFixed(4), front, box: d.box });
  }
  // 2. salient-object outline (what a background remover keeps): parts outside the widened vehicle but connected to it
  const salPath = `${workPrefix}-isnet.png`;
  await independentOutline({ originalPath, modelPath: isnetModel, outPath: salPath, model: "isnet-general-use" });
  const sal = await sharp(salPath).resize(W, H, { fit: "fill" }).greyscale().raw().toBuffer();
  const wide = await growMask(Buffer.from(vm.map((v) => v * 255)), W, H, 14, 10);
  // connected components of salient pixels outside the widened vehicle, keep those touching the widened vehicle edge
  const outside = new Uint8Array(W * H); for (let i = 0; i < outside.length; i++) outside[i] = sal[i] > 127 && wide[i] <= 127 ? 1 : 0;
  const lab = new Int32Array(W * H); let attached = 0, next = 1;
  const stack = [];
  for (let s0 = 0; s0 < outside.length; s0++) {
    if (!outside[s0] || lab[s0]) continue;
    let size = 0, touches = false; stack.push(s0); lab[s0] = next;
    while (stack.length) { const i = stack.pop(); size++; const x = i % W, y = (i / W) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const j = Y * W + X;
        if (wide[j] > 127) touches = true; else if (outside[j] && !lab[j]) { lab[j] = next; stack.push(j); } } }
    if (touches && size > 0.002 * vn) attached += size;
    next++;
  }
  // 2b. salient pixels inside the vehicle's filled outline that are not the vehicle (the vehicle outline widened by
  // a few pixels first, because the model's outline is coarse)
  const vmWide = await growMask(Buffer.from(vm.map((v) => v * 255)), W, H, 3, 40);
  let hidden = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (sal[i] > 127 && vmWide[i] <= 127 && inSil(x, y)) hidden++; }
  // 3. frame edges: share of the vehicle's side touched by its outline
  // the model's outline is coarse (about 15 px steps at 1600 px), so "touching" means reaching a band at the edge
  const band = Math.max(3, Math.round(0.012 * Math.max(W, H)));
  let left = 0, right = 0, top = 0, bottom = 0;
  for (let y = 0; y < H; y++) { let l = 0, r = 0; for (let k = 0; k < band; k++) { l |= vm[y * W + k]; r |= vm[y * W + W - 1 - k]; } left += l; right += r; }
  for (let x = 0; x < W; x++) { let t = 0, b = 0; for (let k = 0; k < band; k++) { t |= vm[k * W + x]; b |= vm[(H - 1 - k) * W + x]; } top += t; bottom += b; }
  const measures = { vehicleFound: true, vehicleScore: +main.score.toFixed(3), vehicleShare: +(vn / (W * H)).toFixed(3), vehicleBox: [bx1, by1, bx2, by2],
    obstructions, attachedSalient: +(attached / vn).toFixed(4), hiddenBySalient: +(hidden / vn).toFixed(4), otherVehicles,
    cut: { left: +(left / vh).toFixed(3), right: +(right / vh).toFixed(3), top: +(top / vw).toFixed(3), bottom: +(bottom / vw).toFixed(3) } };
  return { ms: Date.now() - t0, decision: suitabilityDecision(measures), measures, W, H };
}
