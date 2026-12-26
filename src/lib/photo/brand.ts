// Dealer branding, added LOCALLY to a copy of a finished photo (no Photoroom call, no AI). The dealer's logo file is
// used exactly as supplied (only scaled); the finished photo and the original are never changed.
// The vehicle is never covered:
//  - banner and frame ADD space around the photo (the photo itself is untouched);
//  - wall and corner logos are placed only in empty studio background, away from the vehicle and its shadow. Where
//    the empty space cannot be measured (interiors, unchanged originals, other backgrounds) or is too small, the logo
//    is left off that photo and the reason is reported.
import fs from "node:fs";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { storageRoot } from "@/lib/photo/storage";

export type BrandStyle = "none" | "wall" | "corner" | "banner" | "frame";
export interface Branding {
  style: BrandStyle; logo?: string | null; primary?: string; secondary?: string; phone?: string; website?: string; location?: string;
  position?: "left" | "center" | "right" | "tl" | "tr" | "bl" | "br"; size?: number; opacity?: number; text?: string;
}
export const STYLES: Record<BrandStyle, string> = { none: "No branding", wall: "Logo on the studio wall", corner: "Corner logo", banner: "Bottom banner", frame: "Branded frame" };
export const DEFAULT_BRANDING: Branding = { style: "none", primary: "#101828", secondary: "#ffffff", position: "center", size: 18, opacity: 85 };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const hex = (h: string | undefined, d: string) => (/^#[0-9a-f]{6}$/i.test(h ?? "") ? h! : d);
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const contrast = (h: string) => { const [r, g, b] = rgb(h); return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#101828" : "#ffffff"; };

export function brandDir(clientId: string) { return path.join(storageRoot(), "branding", clientId); }
export function logoPath(clientId: string) { return path.join(brandDir(clientId), "logo.png"); }

/** Stores the dealer's logo: the original file is kept as supplied; a PNG rendering (max 1600 px) is used for layout.
 *  SVG is rendered locally, so no script inside it ever runs. */
export async function saveLogo(clientId: string, buf: Buffer, filename: string): Promise<{ width: number; height: number }> {
  const ext = path.extname(filename).toLowerCase();
  if (![".png", ".svg", ".jpg", ".jpeg"].includes(ext)) throw new Error("Use a PNG, SVG or JPEG logo.");
  if (buf.length > 10 * 1024 * 1024) throw new Error("Logo file is larger than 10 MB.");
  const dir = brandDir(clientId); fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.startsWith("logo")) fs.rmSync(path.join(dir, f));
  fs.writeFileSync(path.join(dir, `logo-original${ext === ".jpeg" ? ".jpg" : ext}`), buf);
  const png = await sharp(buf, ext === ".svg" ? { density: 300 } : {}).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: ext !== ".svg" }).png().toBuffer();
  fs.writeFileSync(logoPath(clientId), png);
  const m = await sharp(png).metadata();
  return { width: m.width ?? 0, height: m.height ?? 0 };
}

export type Box = { x0: number; y0: number; x1: number; y1: number };
/** Bounding box of everything that is not the flat studio colour (the vehicle and its shadow), in image pixels. */
export async function vehicleBox(image: Buffer, bgHex: string, W: number, H: number): Promise<Box | null> {
  const w = 400, h = Math.round((400 * H) / W);
  const { data } = await sharp(image).resize(w, h, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const [br, bg, bb] = rgb(bgHex);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    if (Math.max(Math.abs(data[i] - br), Math.abs(data[i + 1] - bg), Math.abs(data[i + 2] - bb)) > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const s = W / w;
  return { x0: Math.floor(x0 * s), y0: Math.floor(y0 * s), x1: Math.ceil((x1 + 1) * s), y1: Math.ceil((y1 + 1) * s) };
}

async function logoLayer(file: string | null, maxW: number, maxH: number, opacity = 100) {
  if (!file || !fs.existsSync(file)) return null;
  const img = sharp(file).resize({ width: Math.max(1, Math.round(maxW)), height: Math.max(1, Math.round(maxH)), fit: "inside" }).ensureAlpha();
  const out = opacity >= 100 ? await img.png().toBuffer({ resolveWithObject: true })
    : await img.linear([1, 1, 1, opacity / 100], [0, 0, 0, 0]).png().toBuffer({ resolveWithObject: true });
  return { buf: out.data, w: out.info.width, h: out.info.height };
}

function textSvg(width: number, height: number, text: string, colour: string, anchor: "start" | "end", x: number) {
  const font = Math.round(height * 0.32);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="${x}" y="${Math.round(height * 0.6)}" text-anchor="${anchor}"
    font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="${font}" font-weight="600" fill="${colour}">${esc(text.slice(0, 120))}</text></svg>`);
}

/** A branded copy. geo: the flat studio colour of a native exterior result, or the vehicle box an environment result
 *  recorded when it was made (null when the empty background is unknown). */
export async function brandedCopy(image: Buffer, b: Branding, logoFile: string | null, geo: string | { box: Box; size?: { W: number; H: number } } | null = null): Promise<{ buf: Buffer; applied: boolean; note?: string }> {
  const base = sharp(image).rotate();
  const { width: W = 1600, height: H = 1200 } = await base.metadata();
  const src = await base.jpeg({ quality: 95 }).toBuffer();
  const primary = hex(b.primary, "#101828"), ink = contrast(primary);
  const line = [b.phone, b.website, b.location].filter(Boolean).join("   ·   ") || (b.text ?? "");
  if (b.style === "none") return { buf: src, applied: false, note: "No branding chosen." };

  if (b.style === "banner" || b.style === "frame") {
    const bar = Math.max(48, Math.round(H * 0.09)), pad = b.style === "frame" ? Math.max(12, Math.round(W * 0.022)) : 0;
    const CW = W + 2 * pad, CH = H + pad + bar + (b.style === "frame" ? pad : 0);
    const layers: OverlayOptions[] = [{ input: src, left: pad, top: pad }];
    const logo = await logoLayer(logoFile, CW * 0.3, bar * 0.72);
    const ly = pad + H + Math.round((bar - (logo?.h ?? 0)) / 2);
    if (logo) layers.push({ input: logo.buf, left: pad + Math.round(bar * 0.3), top: ly });
    if (line) layers.push({ input: textSvg(CW, bar, line, ink, "end", CW - pad - Math.round(bar * 0.3)), left: 0, top: pad + H });
    const buf = await sharp({ create: { width: CW, height: CH, channels: 3, background: primary } }).composite(layers).jpeg({ quality: 92 }).toBuffer();
    return { buf, applied: true };
  }

  // wall or corner: only into measured empty studio background
  const bgHex = typeof geo === "string" ? geo : null;
  if (!geo) return { buf: src, applied: false, note: "Logo left off: the empty background can't be measured on this photo (interior or unchanged original). Use the banner or frame for every photo." };
  if (!logoFile || !fs.existsSync(logoFile)) return { buf: src, applied: false, note: "No logo uploaded." };
  let box: Box | null;
  if (typeof geo === "object" && geo) {                       // recorded at composition; scaled if the image was resized
    const k = geo.size ? W / geo.size.W : 1;
    box = { x0: geo.box.x0 * k, y0: geo.box.y0 * k, x1: geo.box.x1 * k, y1: geo.box.y1 * k };
  } else box = await vehicleBox(src, bgHex!, W, H);
  if (!box) return { buf: src, applied: false, note: "Vehicle not found on the background." };
  const m = Math.round(Math.min(W, H) * 0.03);
  const keep = { x0: box.x0 - m, y0: box.y0 - m, x1: box.x1 + m, y1: box.y1 + m };
  const want = (Math.min(40, Math.max(5, b.size ?? 18)) / 100) * W;
  const op = Math.min(100, Math.max(20, b.opacity ?? 85));
  if (b.style === "wall") {
    const space = keep.y0 - m;                                  // studio wall above the vehicle
    if (space < H * 0.05) return { buf: src, applied: false, note: "Logo left off: not enough wall above the vehicle." };
    const logo = await logoLayer(logoFile, want, space * 0.8, op);
    if (!logo) return { buf: src, applied: false, note: "No logo uploaded." };
    const pos = b.position === "left" ? m * 2 : b.position === "right" ? W - logo.w - m * 2 : Math.round((W - logo.w) / 2);
    const top = Math.round((space - logo.h) / 2) + Math.round(m / 2);
    return { buf: await sharp(src).composite([{ input: logo.buf, left: pos, top }]).jpeg({ quality: 92 }).toBuffer(), applied: true };
  }
  const corner = ["tl", "tr", "bl", "br"].includes(b.position ?? "") ? b.position! : "tr";
  for (const scale of [1, 0.75, 0.5]) {
    const logo = await logoLayer(logoFile, want * scale, H * 0.25 * scale, op);
    if (!logo) break;
    const left = corner.endsWith("l") ? m : W - logo.w - m, top = corner.startsWith("t") ? m : H - logo.h - m;
    const hits = left < keep.x1 && left + logo.w > keep.x0 && top < keep.y1 && top + logo.h > keep.y0;
    if (!hits) return { buf: await sharp(src).composite([{ input: logo.buf, left, top }]).jpeg({ quality: 92 }).toBuffer(), applied: true, note: scale < 1 ? "Logo made smaller to stay clear of the vehicle." : undefined };
  }
  return { buf: src, applied: false, note: "Logo left off: that corner would touch the vehicle. Try another corner, the wall or the banner." };
}

/** A clearly fictional sample logo for portfolio examples (never presented as a real dealer's logo). */
export async function sampleLogo(): Promise<string> {
  const file = path.join(storageRoot(), "branding", "_sample", "logo.png");
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="260"><rect x="0" y="20" rx="34" width="220" height="220" fill="#1d4ed8"/>
    <text x="110" y="168" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="120" font-weight="700" fill="#fff">YD</text>
    <text x="260" y="128" font-family="Segoe UI, Arial, sans-serif" font-size="78" font-weight="700" fill="#101828">Your Dealership</text>
    <text x="262" y="200" font-family="Segoe UI, Arial, sans-serif" font-size="44" fill="#475467">Quality pre-owned vehicles</text></svg>`;
  fs.writeFileSync(file, await sharp(Buffer.from(svg), { density: 200 }).png().toBuffer());
  return file;
}
