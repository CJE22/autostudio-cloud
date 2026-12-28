// The paid run of the five authorized experiments (network fully mocked: no request leaves the machine).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-gpaid-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { productionCallsThisMonth } from "@/lib/photo/production";
import { GET, POST } from "@/app/api/environments/guided-test/route";

let db: Db;
const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 300, confirmed_at: "", attestation: "" };
const CONFIRM = "five-paid-calls-authorized-2026-12-27";
function fake(o: { status?: number } = {}) {
  let available = 974.2, edits = 0; const bodies: FormData[] = []; const heads: Record<string, string>[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: "plus", images: { available, subscription: 1000 } }), { status: 200 });
    edits++; bodies.push(init?.body as FormData); heads.push(init?.headers as Record<string, string>);
    if (o.status) return new Response("Expected available in 30 seconds", { status: o.status });
    available -= 1;
    const png = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } }).png().toBuffer();
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, edits: () => edits, bodies, heads };
}
const local = (body?: unknown) => new Request("http://127.0.0.1:3000/api/environments/guided-test", body ? { method: "POST", body: JSON.stringify(body) } : undefined);
const run = async (f: typeof fetch) => { for (let i = 0; i < 12; i++) if (!(await runOnce(db, "t", f, ["photo.guided_bg_paid"]))) break; };
const auth = async () => (await db.query<{ value: { used: number; done: string[] } }>("SELECT value FROM app_settings WHERE key = 'guided_paid_authorization'"))[0]?.value;
let photoId = "";
const LABELS = ["E1-noguide-sameprompt", "E2-noguide-newprompt", "E3-noguide-newprompt-expand", "E4-noguide-newprompt-model3", "E5-noguide-lightingmatched"];

beforeAll(async () => { db = await getDb(); });
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  for (const t of ["jobs", "usage_events", "photo_versions", "photos"]) await db.query(`DELETE FROM ${t}`);
  await db.query("DELETE FROM app_settings WHERE key IN ('photoroom_production', 'guided_paid_authorization')");
  await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1)", [JSON.stringify(PLAN)]);
  fs.rmSync(path.join(TMP, "storage", "work", "guided-tests"), { recursive: true, force: true });
  const jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 80, b: 90 } } }).jpeg().toBuffer();
  photoId = (await addPhoto(db, { buf: jpg, name: "city.jpg", basis: "own_photos", shotType: "exterior" })).id;
  await db.query("UPDATE photos SET shot_type_source = 'manual' WHERE id = $1", [photoId]);
  const later = new Date(Date.now() + 86400_000);
  for (const [i, label] of LABELS.entries())
    await enqueue(db, "photo.guided_bg_test", { photoId, env: "env:showroom", scale: 0, prompt: `prompt number ${i} for the showroom background test`, expand: i === 2 ? "auto" : "never", model: i === 3 ? "3" : undefined, label },
      { key: `g:${label}`, maxAttempts: 2, priority: 10, runAfter: later });
});

describe("paid run of the five experiments", () => {
  it("cancels the five sandbox jobs, then makes exactly five paid calls with the same settings", async () => {
    const r = await (await POST(local({ mode: "paid", confirm: CONFIRM }))).json();
    expect(r.cancelled).toHaveLength(5); expect(r.queued).toEqual(LABELS);
    const sandbox = await db.query<{ status: string }>("SELECT status FROM jobs WHERE kind = 'photo.guided_bg_test'");
    expect(sandbox.every((j) => j.status === "cancelled")).toBe(true);
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(5);
    expect((await auth()).used).toBe(5);
    // same request as the sandbox experiment: its prompt, seed, no guidance, expand / model as queued
    expect(fk.bodies[0].get("background.prompt")).toBe("prompt number 0 for the showroom background test");
    expect(fk.bodies[0].get("background.guidance.imageFile")).toBeNull();
    expect(fk.bodies[2].get("background.expandPrompt.mode")).toBeNull();
    expect(fk.bodies[1].get("background.expandPrompt.mode")).toBe("ai.never");
    expect(fk.heads[3]["pr-ai-background-model-version"]).toBe("3");
    expect(fk.heads[0]["x-api-key"]).toBe("PRODKEY_0123456789abcdef");
    for (const l of LABELS) expect(fs.existsSync(path.join(TMP, "storage", "work", "guided-tests", `${photoId}-${l}-paid.png`))).toBe(true);
    expect(await productionCallsThisMonth(db)).toBe(5);   // counted against your monthly maximum
    // nothing more can be sent: a second switch is refused, and extra or repeated jobs make no call
    expect((await POST(local({ mode: "paid", confirm: CONFIRM }))).status).toBe(409);
    const j = (await db.query<{ payload: Record<string, unknown> }>("SELECT payload FROM jobs WHERE kind = 'photo.guided_bg_paid' LIMIT 1"))[0];
    fs.rmSync(path.join(TMP, "storage", "work", "guided-tests"), { recursive: true, force: true });
    await enqueue(db, "photo.guided_bg_paid", j.payload, { key: "again", maxAttempts: 1 });
    await enqueue(db, "photo.guided_bg_paid", { ...j.payload, label: "E6-extra" }, { key: "extra", maxAttempts: 1 });
    const fk2 = fake(); await run(fk2.f);
    expect(fk2.edits()).toBe(0);
    const g = await (await GET(local())).json();
    expect(g.authorization.used).toBe(5);
  });

  it("a refused or throttled call counts, is never retried and never re-queued", async () => {
    await POST(local({ mode: "paid", confirm: CONFIRM }));
    const fk = fake({ status: 429 }); await run(fk.f);
    expect(fk.edits()).toBe(5);                     // each experiment tried once, none twice
    const jobs = await db.query<{ status: string; attempts: number }>("SELECT status, attempts FROM jobs WHERE kind = 'photo.guided_bg_paid'");
    expect(jobs.every((x) => x.status === "failed")).toBe(true);
    expect((await auth()).used).toBe(5);
    expect(await productionCallsThisMonth(db)).toBe(5);
    const fk2 = fake(); await run(fk2.f);
    expect(fk2.edits()).toBe(0);
  });

  it("sends nothing without the paid key or a confirmed plan, or when switching is not confirmed", async () => {
    expect((await POST(local({ mode: "paid" }))).status).toBe(400);
    await POST(local({ mode: "paid", confirm: CONFIRM }));
    delete process.env.PHOTOROOM_PRODUCTION_KEY;
    const fk = fake(); await run(fk.f);
    expect(fk.edits()).toBe(0);
    expect((await auth()).used).toBe(0);
  });
});
