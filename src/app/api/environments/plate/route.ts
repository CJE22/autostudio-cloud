// The empty scene image of an environment (or its free sandbox preview), for checking it.
import fs from "node:fs";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { isEnvironment, platePath } from "@/lib/photo/environments";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const u = new URL(req.url), key = u.searchParams.get("env") ?? "";
  if (!isEnvironment(key)) return new NextResponse(null, { status: 404 });
  const file = u.searchParams.get("preview") === "1" ? platePath(key).replace(/\.png$/, "-sandbox-preview.png") : platePath(key);
  if (!fs.existsSync(file)) return new NextResponse(null, { status: 404 });
  const w = Math.min(1600, Number(u.searchParams.get("w")) || 800);
  return new NextResponse(new Uint8Array(await sharp(file).resize({ width: w, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer()), { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
}
