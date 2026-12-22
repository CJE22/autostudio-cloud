// Portfolio examples as a ZIP (before and after files, full resolution) to attach to an email yourself.
import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { portfolioItems } from "@/lib/portfolio";
import { abs } from "@/lib/photo/storage";
import { zip } from "@/lib/zip";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const items = await portfolioItems(await db(), { type: q.get("type") ?? undefined, view: q.get("view") ?? undefined, bg: q.get("bg") ?? undefined });
  const files: Array<{ name: string; data: Buffer }> = [];
  items.forEach((i, n) => {
    const base = `${String(n + 1).padStart(2, "0")} ${(i.caption ?? i.vehicle_type ?? "example").replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 60)}`;
    for (const [k, p] of [["before", i.before], ["after", i.after]] as const) { const f = abs(p); if (fs.existsSync(f)) files.push({ name: `${base} ${k}${path.extname(f).toLowerCase()}`, data: fs.readFileSync(f) }); }
  });
  const credits = items.filter((i) => i.attribution).map((i) => i.attribution).join("\n");
  if (credits) files.push({ name: "Credits.txt", data: Buffer.from(credits) });
  return new Response(new Uint8Array(zip(files)), { headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="Portfolio examples.zip"' } });
}
