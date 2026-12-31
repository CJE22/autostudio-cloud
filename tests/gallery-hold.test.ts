// Gallery hold (31 Dec 2026): a hero result with a defect is not copied into the guided angles.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-hold-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { runOnce } from "@/lib/jobs/runner";
import { addPhoto } from "@/lib/photo/library";
import { ensureRules, setRuleStatus } from "@/lib/photo/qc";
import { scenePrompt } from "@/lib/photo/autoscene";

let db: Db; let ids: string[] = [];
const noFetch = (async () => { throw new Error("no network in this test"); }) as unknown as typeof fetch;
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(async () => {
  db = await getDb(); await ensureRules(db);
  for (const x of ["jobs", "photo_versions", "scenes", "photos", "audit_log"]) await db.query(`DELETE FROM ${x}`);
  ids = [];
  for (let i = 0; i < 2; i++) {
    const jpg = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 100 + i * 30, g: 80, b: 90 } } }).jpeg().toBuffer();
    ids.push((await addPhoto(db, { buf: jpg, name: `car${i}.jpg`, basis: "own_photos", shotType: "exterior" })).id);
  }
  await db.query(`INSERT INTO scenes (id, vehicle, photo_ids, collection, variant, weather, seed, card, prompt, status, analysis) VALUES ('s1', 'Test car', $1, 'showroom', 'daylight-grid', NULL, 1, '{}', $2, 'locked', '{}')`,
    [ids, scenePrompt("showroom" as never, "daylight-grid", null)]);
});
async function hero(checks: Record<string, unknown>) {
  await db.query(`INSERT INTO photo_versions (photo_id, kind, provider, path, params, checks, sandbox) VALUES ($1, 'composite', 'autoscene', 'results/x/result.jpg', $2, $3, true)`,
    [ids[0], JSON.stringify({ sceneId: "s1", expId: "g1-hero" }), JSON.stringify(checks)]);
}
const finish = () => enqueue(db, "scene.finish_gallery", { sceneId: "s1", expPrefix: "g1", guidance: { scale: 0.6 }, hero: ids[0], heroExp: "g1-hero", others: [ids[1]] }, { key: `f:${Date.now()}`, maxAttempts: 5 });
const renders = async () => Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE kind = 'photo.scene_render'"))[0].n);
const flagged = { qc: { notes: [] }, autoVerdict: "auto_rejected", flags: [{ code: "kept_object", severity: "critical", label: "Object kept from the original photo at the middle left" }] };

describe("gallery hold when the hero result has a defect", () => {
  it("holds the gallery and renders nothing more when the rule is enabled", async () => {
    await setRuleStatus(db, "gallery.hold_on_flagged_hero", "enabled", "test", "");
    await hero(flagged); await finish();
    await runOnce(db, "t", noFetch, ["scene.finish_gallery"]);
    expect(await renders()).toBe(0);
    const sc = (await db.query<{ analysis: { hold?: { reasons: string[] } }; status: string }>("SELECT analysis, status FROM scenes WHERE id = 's1'"))[0];
    expect(sc.analysis.hold?.reasons[0]).toContain("Object kept");
    expect(sc.status).toBe("locked");     // still confirmed: releasing it can render the other angles
  });
  it("only logs what it would have done while the rule is being tested", async () => {
    await setRuleStatus(db, "gallery.hold_on_flagged_hero", "testing", "test", "");
    await hero(flagged); await finish();
    await runOnce(db, "t", noFetch, ["scene.finish_gallery"]);
    expect(await renders()).toBe(1);
    expect((await db.query("SELECT 1 FROM audit_log WHERE action = 'gallery.would_hold'")).length).toBe(1);
  });
  it("waits for the hero's checks before deciding", async () => {
    await setRuleStatus(db, "gallery.hold_on_flagged_hero", "enabled", "test", "");
    await hero({}); await finish();
    await runOnce(db, "t", noFetch, ["scene.finish_gallery"]);
    expect(await renders()).toBe(0);
    const j = (await db.query<{ status: string; last_error: string; wait: number }>("SELECT status, last_error, EXTRACT(EPOCH FROM run_after - now())::int wait FROM jobs WHERE kind = 'scene.finish_gallery'"))[0];
    expect(j.status).toBe("queued"); expect(j.last_error).toContain("waiting for the hero photo's checks");
    expect(j.wait).toBeLessThanOrEqual(25);   // polls again soon, not after an hour
  });
  it("a clean hero lets the gallery continue", async () => {
    await setRuleStatus(db, "gallery.hold_on_flagged_hero", "enabled", "test", "");
    await hero({ qc: { notes: [] }, autoVerdict: "needs_person", flags: [] }); await finish();
    await runOnce(db, "t", noFetch, ["scene.finish_gallery"]);
    expect(await renders()).toBe(1);
  });
});
