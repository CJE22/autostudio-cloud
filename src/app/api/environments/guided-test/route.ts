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
  const scale = Math.min(1, Math.max(0, b.scale === 0 ? 0 : Number(b.scale) || 0.7));
  if (!ids.length || !isEnvironment(String(b.env))) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const prompt = typeof b.prompt === "string" && b.prompt.length > 20 && b.prompt.length < 1200 ? b.prompt : undefined;
  const expand = b.expand === "auto" ? "auto" : "never";
  const model = ["3", "background-studio-beta-2025-03-17"].includes(String(b.model)) ? String(b.model) : undefined;
  const label = typeof b.label === "string" ? b.label.slice(0, 40) : undefined;
  const priority = Math.min(10, Math.max(8, Number(b.priority) || 10));
  const d = await db();
  for (const id of ids) await enqueue(d, "photo.guided_bg_test", { photoId: id, env: b.env, scale, prompt, expand, model, label },
    { key: `guided:${id}:${label ?? scale}:${Date.now()}`, maxAttempts: 2, priority });
  return NextResponse.json({ queued: ids.length });
}

/** Read-only status of the labelled experiment jobs (used to confirm they survive restarts). Local only. */
export async function GET(req: Request) {
  const host = new URL(req.url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const d = await db();
  const jobs = await d.query(
    "SELECT id, payload->>'label' AS label, payload->>'photoId' AS photo, status, attempts, run_after, priority FROM jobs WHERE kind = 'photo.guided_bg_test' AND payload->>'label' IS NOT NULL ORDER BY id");
  return NextResponse.json({ jobs });
}

/** Cancels queued guided tests that are not part of the labelled experiment (other photos). */
export async function DELETE(req: Request) {
  const host = new URL(req.url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const d = await db();
  const r = await d.query("UPDATE jobs SET status = 'cancelled', finished_at = now(), last_error = 'cancelled: not part of the one-photo experiment' WHERE kind = 'photo.guided_bg_test' AND status = 'queued' AND payload->>'label' IS NULL RETURNING id");
  return NextResponse.json({ cancelled: r.length });
}
