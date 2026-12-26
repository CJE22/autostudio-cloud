// Dealer branding as a separate layer: a slim bar with the dealer's own text is put on a COPY of a finished photo at
// download time. The finished photo and the original are never changed. Only text the dealer gave you is used.
import sharp from "sharp";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function brandedCopy(image: Buffer, text: string): Promise<Buffer> {
  const img = sharp(image).rotate();
  const { width = 1600, height = 1200 } = await img.metadata();
  const bar = Math.max(36, Math.round(height * 0.07));
  const font = Math.round(bar * 0.42);
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${bar}">
    <rect width="100%" height="100%" fill="#101828" fill-opacity="0.78"/>
    <text x="${Math.round(bar * 0.5)}" y="${Math.round(bar * 0.64)}" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="${font}" font-weight="600" fill="#ffffff">${esc(text.slice(0, 90))}</text>
  </svg>`);
  return img.composite([{ input: svg, top: height - bar, left: 0 }]).jpeg({ quality: 92 }).toBuffer();
}
