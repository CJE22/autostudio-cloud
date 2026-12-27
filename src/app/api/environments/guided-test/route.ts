// Research only (local): queue free SANDBOX tests of Photoroom's AI background guided by one of our environment images.
// POST {photoIds: string[], env: "env:showroom", scale: number}. Runs first when the free allowance is available.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { isEnvironment } from "@/lib/photo/environments";

export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const host = new URL(req.url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const ids: string[] = Array.isArray(b.photoIds) ? b.photoIds.filter((x: unknown) => typeof x === "string" && /^[0-9a-f-]{36}$/.test(x as string)).slice(0, 6) : [];
  const scale = Math.min(1, Math.max(0, Number(b.scale) || 0.7));
  if (!ids.length || !isEnvironment(String(b.env))) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const d = await db();
  for (const id of ids) await enqueue(d, "photo.guided_bg_test", { photoId: id, env: b.env, scale }, { key: `guided:${id}:${b.env}:${scale}:${Date.now()}`, maxAttempts: 2, priority: 10 });
  return NextResponse.json({ queued: ids.length });
}
