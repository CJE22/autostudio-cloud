// Places a Photoroom cutout (vehicle + Photoroom's shadow, transparent) into one of the six signature environments,
// locally. Same framing as the flat native result (vehicle centred, 4:3, up to 2400 px wide). The cutout's pixels are
// composited unchanged on top; only the background (and an optional faint floor reflection beneath the vehicle) is
// added. The environment's floor line is set from where the tyres touch the ground, so perspective and ground contact
// stay consistent from vehicle to vehicle.
import fs from "node:fs";
import sharp, { type OverlayOptions } from "sharp";
import { ENV, platePath, type Environment } from "@/lib/photo/environments";

export interface Placement { outW: number; outH: number; left: number; top: number; sw: number; sh: number; box: { x0: number; y0: number; x1: number; y1: number } }

/** The same placement rule as the flat native result. */
export async function placeCutout(paddedPath: string, originalWidth: number, pad = 0.15, aspect = 4 / 3): Promise<Placement & { scaled: Buffer }> {
  const { data, info } = await sharp(paddedPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] >= 200) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = W - 1; y1 = H - 1; }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const outW = Math.min(originalWidth, 2400), outH = Math.round(outW / aspect);
  const s = Math.min((outW * (1 - 2 * pad)) / bw, (outH * (1 - 2 * pad)) / bh, (outW / W) * 4);
  const sw = Math.round(W * s), sh = Math.round(H * s);
  const left = Math.round(outW / 2 - (x0 + bw / 2) * s), top = Math.round(outH / 2 - (y0 + bh / 2) * s);
  const scaled = await sharp(paddedPath).resize(sw, sh).png().toBuffer();
  return { outW, outH, left, top, sw, sh, scaled, box: { x0: Math.round(left + x0 * s), y0: Math.round(top + y0 * s), x1: Math.round(left + (x1 + 1) * s), y1: Math.round(top + (y1 + 1) * s) } };
}

const f = (n: number) => n.toFixed(1);

/** Locally drawn studio, from the template. hy: floor line; the vehicle box is used for the turntable only. */
export function studioSvg(key: string, W: number, H: number, hy: number, box: Placement["box"]): string {
  const cx = (box.x0 + box.x1) / 2, vw = box.x1 - box.x0;
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs>`;
  if (key === "env:classic-gray") return `${head}
    <linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fa2a6"/><stop offset="1" stop-color="#c9cbce"/></linearGradient>
    <linearGradient id="fl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c4c6c9"/><stop offset="1" stop-color="#e2e3e5"/></linearGradient>
    <radialGradient id="side" cx="0.5" cy="0.35" r="0.75"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.22"/></radialGradient>
    <linearGradient id="cove" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c9cbce" stop-opacity="0"/><stop offset="0.5" stop-color="#cfd1d4"/><stop offset="1" stop-color="#c4c6c9" stop-opacity="0"/></linearGradient>
    </defs><rect width="${W}" height="${f(hy)}" fill="url(#w)"/><rect y="${f(hy)}" width="${W}" height="${f(H - hy)}" fill="url(#fl)"/>
    <rect y="${f(hy - H * 0.05)}" width="${W}" height="${f(H * 0.1)}" fill="url(#cove)"/><rect width="${W}" height="${H}" fill="url(#side)"/></svg>`;
  if (key === "env:premium-white") {
    const rx = Math.max(vw * 0.62, W * 0.3), ry = rx * 0.17, ty = box.y1 - ry * 0.35, th = H * 0.016;
    return `${head}
    <linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e6e8eb"/><stop offset="1" stop-color="#f6f7f8"/></linearGradient>
    <linearGradient id="fl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eceef0"/><stop offset="1" stop-color="#f8f9fa"/></linearGradient>
    <radialGradient id="side" cx="0.5" cy="0.4" r="0.8"><stop offset="0.6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.10"/></radialGradient>
    <filter id="glow" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="${f(H * 0.008)}"/></filter>
    <linearGradient id="tt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#eef0f2"/></linearGradient>
    </defs><rect width="${W}" height="${f(hy)}" fill="url(#w)"/><rect y="${f(hy)}" width="${W}" height="${f(H - hy)}" fill="url(#fl)"/><rect width="${W}" height="${H}" fill="url(#side)"/>
    <ellipse cx="${f(W / 2)}" cy="${f(H * 0.035)}" rx="${f(W * 0.4)}" ry="${f(H * 0.055)}" fill="none" stroke="#ffffff" stroke-width="${f(H * 0.016)}" filter="url(#glow)"/>
    <ellipse cx="${f(W / 2)}" cy="${f(H * 0.035)}" rx="${f(W * 0.4)}" ry="${f(H * 0.055)}" fill="none" stroke="#ffffff" stroke-width="${f(H * 0.006)}"/>
    <ellipse cx="${f(cx)}" cy="${f(ty + th)}" rx="${f(rx)}" ry="${f(ry)}" fill="#cfd2d6"/>
    <ellipse cx="${f(cx)}" cy="${f(ty)}" rx="${f(rx)}" ry="${f(ry)}" fill="url(#tt)" stroke="#dfe2e5" stroke-width="${f(H * 0.002)}"/></svg>`;
  }
  // luxury charcoal: panelled wall with downlights, dark glossy tiled floor in perspective
  const seams = Array.from({ length: 6 }, (_, i) => (W * (i + 1)) / 7).map((x) => `<rect x="${f(x)}" y="0" width="${f(Math.max(1, W * 0.0012))}" height="${f(hy)}" fill="#18191b"/><rect x="${f(x + Math.max(1, W * 0.0012))}" y="0" width="${f(Math.max(1, W * 0.0008))}" height="${f(hy)}" fill="#3a3c40" opacity="0.5"/>`).join("");
  const lights = [0.14, 0.38, 0.62, 0.86].map((p) => `<path d="M ${f(W * p - W * 0.012)} 0 L ${f(W * p + W * 0.012)} 0 L ${f(W * p + W * 0.06)} ${f(hy * 0.62)} L ${f(W * p - W * 0.06)} ${f(hy * 0.62)} Z" fill="url(#cone)" filter="url(#soft)"/><ellipse cx="${f(W * p)}" cy="${f(H * 0.006)}" rx="${f(W * 0.012)}" ry="${f(H * 0.005)}" fill="#fff6e6"/>`).join("");
  const n = 7, rows = Array.from({ length: n }, (_, k) => hy + (H - hy) * Math.pow((k + 1) / n, 1.8)).map((y) => `<line x1="0" y1="${f(y)}" x2="${W}" y2="${f(y)}" stroke="#34363a" stroke-width="${f(Math.max(1, H * 0.0012))}"/>`).join("");
  const cols = Array.from({ length: 13 }, (_, k) => (k - 6) * W * 0.28).map((dx) => `<line x1="${f(W / 2 + dx * 0.08)}" y1="${f(hy)}" x2="${f(W / 2 + dx)}" y2="${H}" stroke="#34363a" stroke-width="${f(Math.max(1, H * 0.0012))}"/>`).join("");
  return `${head}
    <linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#202124"/><stop offset="1" stop-color="#2c2d31"/></linearGradient>
    <linearGradient id="fl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#232427"/><stop offset="1" stop-color="#34363a"/></linearGradient>
    <linearGradient id="cone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3df" stop-opacity="0.30"/><stop offset="1" stop-color="#fff3df" stop-opacity="0"/></linearGradient>
    <filter id="soft" x="-50%" y="-10%" width="200%" height="120%"><feGaussianBlur stdDeviation="${f(W * 0.012)}"/></filter>
    </defs><rect width="${W}" height="${f(hy)}" fill="url(#w)"/>${seams}${lights}<rect y="${f(hy)}" width="${W}" height="${f(H - hy)}" fill="url(#fl)"/>${rows}${cols}
    <rect y="${f(hy - Math.max(1, H * 0.002))}" width="${W}" height="${f(Math.max(2, H * 0.004))}" fill="#151618"/></svg>`;
}

/** One environment result. Returns the JPEG and the vehicle box in output pixels (used to keep logos off the vehicle). */
export async function composeEnvironment(paddedPath: string, originalWidth: number, key: string, plateHorizon?: number): Promise<{ buf: Buffer; box: Placement["box"]; size: { W: number; H: number } }> {
  const env: Environment | undefined = ENV[key];
  if (!env) throw new Error(`Unknown environment ${key}`);
  const p = await placeCutout(paddedPath, originalWidth);
  const { outW: W, outH: H, box } = p;
  const vh = box.y1 - box.y0, hy = Math.max(H * 0.08, Math.min(H * 0.92, box.y1 - env.horizon * vh));
  let bg: Buffer;
  if (env.kind === "studio") bg = await sharp(Buffer.from(studioSvg(key, W, H, hy, box))).flatten({ background: "#888" }).png().toBuffer();
  else {
    const file = platePath(key);
    if (!fs.existsSync(file)) throw new Error(`${env.name}: the empty environment image has not been generated yet.`);
    const m = await sharp(file).metadata(); const pw = m.width!, ph = m.height!, phz = plateHorizon ?? env.plateHorizon ?? 0.5;
    const k = Math.max(W / pw, hy / (phz * ph), (H - hy) / ((1 - phz) * ph));
    const rw = Math.ceil(pw * k), rh = Math.ceil(ph * k), top = Math.round(hy - phz * rh), left = Math.round((rw - W) / 2);
    bg = await sharp(file).resize(rw, rh).extract({ left: Math.max(0, left), top: Math.max(0, -top), width: W, height: H }).png().toBuffer();
  }
  // the cutout, clipped to the canvas
  const cl = Math.max(0, -p.left), ct = Math.max(0, -p.top), cw = Math.min(p.sw - cl, W - Math.max(0, p.left)), ch = Math.min(p.sh - ct, H - Math.max(0, p.top));
  const piece = await sharp(p.scaled).extract({ left: cl, top: ct, width: cw, height: ch }).png().toBuffer();
  const px = Math.max(0, p.left), py = Math.max(0, p.top);
  const layers: OverlayOptions[] = [];
  if (env.reflection > 0) {
    // faint mirror image below the ground line, fading out over a third of the vehicle's height
    const fh = Math.round(vh * 0.33), ry = box.y1, rh = Math.min(fh, H - ry);
    if (rh > 4) {
      const fy = Math.max(0, 2 * box.y1 - (py + ch));            // top of the mirrored piece
      const vis = Math.min(ch, H - fy);
      const flipped = await sharp(await sharp(piece).flip().png().toBuffer()).extract({ left: 0, top: 0, width: cw, height: Math.max(1, vis) }).png().toBuffer();
      const canvas = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: flipped, left: px, top: fy }]).png().toBuffer();
      const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity="${env.reflection}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
        <rect x="0" y="${ry}" width="${W}" height="${rh}" fill="url(#g)"/></svg>`);
      layers.push({ input: await sharp(canvas).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer() });
    }
  }
  layers.push({ input: piece, left: px, top: py });
  const buf = await sharp(bg).composite(layers).jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toBuffer();
  return { buf, box, size: { W, H } };
}

/** The environment as an empty scene image for interiors (seen through the windows): the plate itself, or the studio
 *  drawn without a vehicle (no turntable). Returns its file and where its horizon is (0 top .. 1 bottom). */
export async function sceneForInteriors(key: string, workDir: string, plateHorizon?: number): Promise<{ path: string; horizon: number }> {
  const env = ENV[key];
  if (!env) throw new Error(`Unknown environment ${key}`);
  if (env.kind === "plate") {
    if (!fs.existsSync(platePath(key))) throw new Error(`${env.name}: the empty environment image has not been generated yet.`);
    return { path: platePath(key), horizon: plateHorizon ?? env.plateHorizon ?? 0.5 };
  }
  const file = `${workDir}/scene-${key.slice(4)}.png`;
  if (!fs.existsSync(file)) {
    fs.mkdirSync(workDir, { recursive: true });
    const W = 2400, H = 1800, hy = H * 0.5;
    await sharp(Buffer.from(studioSvg(key, W, H, hy, { x0: 0, y0: H * 3, x1: 1, y1: H * 4 }))).flatten({ background: "#888" }).png().toFile(file);
  }
  return { path: file, horizon: 0.5 };
}
