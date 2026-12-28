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
  if (b.mode === "paid") return switchToPaid(b);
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
    "SELECT id, kind, payload->>'label' AS label, payload->>'photoId' AS photo, status, attempts, run_after, priority, last_error, result, payload FROM jobs WHERE kind IN ('photo.guided_bg_test', 'photo.guided_bg_paid') AND payload->>'label' IS NOT NULL ORDER BY id");
  const auth = (await d.query<{ value: unknown }>("SELECT value FROM app_settings WHERE key = 'guided_paid_authorization'"))[0]?.value ?? null;
  return NextResponse.json({ jobs, authorization: auth });
}

/** Cancels queued guided tests that are not part of the labelled experiment (other photos). */
export async function DELETE(req: Request) {
  const host = new URL(req.url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) return NextResponse.json({ error: "local only" }, { status: 403 });
  const d = await db();
  const r = await d.query("UPDATE jobs SET status = 'cancelled', finished_at = now(), last_error = 'cancelled: not part of the one-photo experiment' WHERE kind = 'photo.guided_bg_test' AND status = 'queued' AND payload->>'label' IS NULL RETURNING id");
  return NextResponse.json({ cancelled: r.length });
}

/** Your authorization of Dec 27, 2026 (23:35 ET): run the five labelled experiments tonight as PAID calls (at most five,
 *  from the existing Plus subscription) instead of waiting for the free sandbox. In one transaction: the five queued
 *  sandbox jobs are cancelled (no duplicate processing), the authorization (max 5) is recorded, and five paid jobs with
 *  exactly the same settings are queued (one attempt each, never retried). Can be done once. */
async function switchToPaid(b: { confirm?: string }) {
  if (b.confirm !== "five-paid-calls-authorized-2026-12-27") return NextResponse.json({ error: "confirmation missing" }, { status: 400 });
  const d = await db();
  if ((await d.query("SELECT 1 FROM app_settings WHERE key = 'guided_paid_authorization'")).length) return NextResponse.json({ error: "already switched" }, { status: 409 });
  const queued = await d.query<{ id: number; payload: Record<string, unknown> }>(
    "SELECT id, payload FROM jobs WHERE kind = 'photo.guided_bg_test' AND status = 'queued' AND payload->>'label' IS NOT NULL ORDER BY id");
  if (queued.length !== 5) return NextResponse.json({ error: `expected 5 queued experiments, found ${queued.length}` }, { status: 409 });
  const jobs = queued.map((q) => ({ label: String(q.payload.label), payload: q.payload }));
  await d.tx(async (t) => {
    await t.query("UPDATE jobs SET status = 'cancelled', finished_at = now(), last_error = 'cancelled: replaced by the paid run you authorized on Dec 27, 2026' WHERE id = ANY($1::bigint[]) AND status = 'queued'", [queued.map((q) => q.id)]);
    await t.query("INSERT INTO app_settings (key, value) VALUES ('guided_paid_authorization', $1)",
      [JSON.stringify({ max: 5, used: 0, done: [], jobs, authorized_at: new Date().toISOString(), by: "owner (chat, Dec 27, 2026 23:35 ET)", replaces: queued.map((q) => q.id) })]);
    for (const j of jobs) await enqueue(t, "photo.guided_bg_paid", j.payload, { key: `guided_paid:${j.label}`, maxAttempts: 1, priority: 10 });
    await t.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'experiment.paid_authorized', 'guided_bg_test', $1)",
      [JSON.stringify({ max_calls: 5, cancelled_sandbox_jobs: queued.map((q) => q.id), labels: jobs.map((j) => j.label) })]);
  });
  return NextResponse.json({ cancelled: queued.map((q) => q.id), queued: jobs.map((j) => j.label) });
}
