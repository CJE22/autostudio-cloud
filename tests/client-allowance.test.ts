// Paying-client production allowance (prepared 31 Dec 2026, NOT authorized): nothing paid runs for a client until the
// owner approves an allowance with the agreement and permission recorded; demonstration records stay out of client lists.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-client-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { runOnce } from "@/lib/jobs/runner";
import { enqueue } from "@/lib/jobs/queue";
import { addPhoto } from "@/lib/photo/library";
import { ensureRules, setRuleStatus } from "@/lib/photo/qc";
import { scenePrompt } from "@/lib/photo/autoscene";
import { approveAllowance, clientAllowance, CLIENT_KEY, proposeAllowance, startClientJob, withdrawAllowance } from "@/lib/client-allowance";
import { authorizeDemos, DEMO_KEY, ensureDemoRecord, prepareDemo } from "@/lib/demos";
import { clientList } from "@/lib/clients";

const PLAN = { plan: "plus", subscription: 1000, fields: ["images", "plan"], monthly_price_usd: 100, monthly_max_calls: 300, confirmed_at: "", attestation: "" };
let db: Db;
function fake() {
  let edits = 0;
  const f = (async (url: string) => {
    if (String(url).endsWith("/v2/account")) return new Response(JSON.stringify({ plan: "plus", images: { available: 900, subscription: 1000 } }), { status: 200 });
    edits++;
    const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 30, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
    return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return { f, edits: () => edits };
}
async function client(name: string, n: number, { permitted = true, agreement = true } = {}) {
  const d = (await db.query<{ id: string }>("INSERT INTO dealerships (name) VALUES ($1) RETURNING id", [name]))[0].id;
  const c = (await db.query<{ id: string }>("INSERT INTO clients (dealership_id, status) VALUES ($1, 'active') RETURNING id", [d]))[0].id;
  if (permitted) await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'external_ai', true, 'signed agreement')", [d]);
  if (agreement) await db.query("INSERT INTO service_agreements (client_id, plan, price_usd, interval) VALUES ($1, 'Monthly', 300, 'month')", [c]);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 90 + i * 10, g: 80, b: 70 } } }).jpeg().toBuffer();
    const id = (await addPhoto(db, { buf: jpg, name: `${name}-${i}.jpg`, basis: "dealer_written_permission", shotType: "exterior", clientId: c, tags: [`gallery:${name.toLowerCase()}-car`] } as never)).id;
    await db.query("UPDATE photos SET client_id = $2 WHERE id = $1", [id, c]);
    ids.push(id);
  }
  const sid = `sc-${name.toLowerCase()}`;
  await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis) VALUES ($1, 'Car', $2, 'showroom', 'daylight-grid', NULL, 1, '{}', $3, 'locked', $4)`,
    [sid, ids, scenePrompt("showroom" as never, "daylight-grid", null), JSON.stringify({ confirmation: { photos: ids } })]);
  return { d, c, sid, ids };
}
const KINDS = ["scene.run_gallery", "scene.finish_gallery", "photo.scene_render_paid"];

afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  db = await getDb();
  process.env.PHOTOROOM_PRODUCTION_KEY = "PRODKEY_0123456789abcdef";
  await ensureRules(db); await setRuleStatus(db, "qc.suitability_gate", "disabled", "test", "no models in tests");
  for (const x of ["jobs", "usage_events", "photo_versions", "scenes", "photos", "permissions", "service_agreements", "clients", "dealerships"]) await db.query(`DELETE FROM ${x}`);
  await db.query("DELETE FROM app_settings WHERE key IN ('photoroom_production', $1, $2) OR key LIKE 'client_allowance_proposal:%'", [CLIENT_KEY, DEMO_KEY]);
  await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_production', $1)", [JSON.stringify(PLAN)]);
  const { setMonthlyLimit } = await import("@/lib/spend"); await setMonthlyLimit(db, "photoroom", 50);
});

describe("client production allowance", () => {
  it("is not authorized by default: nothing paid runs, even if a job is queued by hand", async () => {
    const a = await client("A", 2);
    expect((await clientAllowance(db, a.c)).active).toBe(false);
    await expect(startClientJob(db, { sceneId: a.sid, by: "t" })).rejects.toThrow(/No production allowance/);
    await enqueue(db, "scene.run_gallery", { sceneId: a.sid, expPrefix: "x", paid: true, stage: `client:${a.c}`, auth: "client" }, { key: "x", maxAttempts: 1 });
    const { f, edits } = fake();
    for (let i = 0; i < 10; i++) if (!(await runOnce(db, "t", f, KINDS))) break;
    expect(edits()).toBe(0);
  });
  it("approval needs the proposal, agreement, permission and the credits typed exactly", async () => {
    const a = await client("A", 2, { agreement: false });
    await expect(approveAllowance(db, a.c, "APPROVE 6", "t")).rejects.toThrow(/Prepare a proposal/);
    await proposeAllowance(db, a.c, 6, "first month");
    await expect(approveAllowance(db, a.c, "APPROVE 6", "t")).rejects.toThrow(/no service agreement/);
    await db.query("INSERT INTO service_agreements (client_id, plan, price_usd, interval) VALUES ($1, 'Monthly', 300, 'month')", [a.c]);
    await expect(approveAllowance(db, a.c, "approve", "t")).rejects.toThrow(/type APPROVE 6/);
    await approveAllowance(db, a.c, "APPROVE 6", "t");
    const s = await clientAllowance(db, a.c);
    expect(s.active).toBe(true); expect(s.left).toBe(6);
  });
  it("once approved, uses only that client's credits, one per photo, and withdrawal stops it", async () => {
    const a = await client("A", 2), b = await client("B", 7);
    for (const x of [a, b]) { await proposeAllowance(db, x.c, 6, ""); await approveAllowance(db, x.c, "APPROVE 6", "t"); }
    await expect(startClientJob(db, { sceneId: b.sid, by: "t" })).rejects.toThrow(/only 6 approved credits/);
    await startClientJob(db, { sceneId: a.sid, by: "t" });
    const { f, edits } = fake();
    for (let i = 0; i < 20; i++) if (!(await runOnce(db, "t", f, KINDS))) break;
    const s = await clientAllowance(db, a.c);
    expect(edits()).toBeGreaterThanOrEqual(1);
    expect(s.used).toBe(edits());
    expect((await clientAllowance(db, b.c)).used).toBe(0);
    await withdrawAllowance(db, a.c);
    expect((await clientAllowance(db, a.c)).active).toBe(false);
  });
});

describe("demonstration records", () => {
  it("hold a prospect's photos without listing it as a client, and the guided demo checks permission and credits", async () => {
    await authorizeDemos(db, "test");
    const d = (await db.query<{ id: string }>("INSERT INTO dealerships (name) VALUES ('Prospect Motors') RETURNING id"))[0].id;
    const c = await ensureDemoRecord(db, d);
    expect(await ensureDemoRecord(db, d)).toBe(c);
    expect((await clientList(db)).some((r) => r.id === c)).toBe(false);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const jpg = await sharp({ create: { width: 200, height: 150, channels: 3, background: { r: 10 * i, g: 80, b: 70 } } }).jpeg().toBuffer();
      ids.push((await addPhoto(db, { buf: jpg, name: `p${i}.jpg`, basis: "dealer_provided_folder", clientId: c, tags: ["gallery:civic"] } as never)).id);
    }
    await db.query("UPDATE photos SET client_id = $2 WHERE id = ANY($1::uuid[])", [ids, c]);
    await expect(prepareDemo(db, { dealershipId: d, tag: "gallery:civic", photoIds: ids.slice(0, 3), by: "t" })).rejects.toThrow(/permission/);
    await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'external_ai', true, 'email')", [d]);
    await expect(prepareDemo(db, { dealershipId: d, tag: "gallery:civic", photoIds: ids, by: "t" })).rejects.toThrow(/at most 6/);
    const r = await prepareDemo(db, { dealershipId: d, tag: "gallery:civic", photoIds: ids.slice(0, 4), by: "t" });
    expect(r.sceneId).toBe("civic-prospect-motors");
    expect((await db.query("SELECT 1 FROM jobs WHERE kind = 'scene.analyse'")).length).toBe(1);
  });
});
