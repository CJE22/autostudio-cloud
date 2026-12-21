// End-to-end regression tests for every batch-preparation action, approval, the sending step (with a simulated
// Photoroom: no real request leaves the machine), original-file fingerprints, uncertain call outcomes and the
// known-missing-component approval block.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

class Redirect extends Error { constructor(public url: string) { super(`redirect ${url}`); } }
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Redirect(u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { claim, enqueue, recoverStale } from "@/lib/jobs/queue";
import { assertAllowed, jobScope } from "@/lib/spend";
import { runOnce } from "@/lib/jobs/runner";
import { saveOriginal, storageRoot } from "@/lib/photo/storage";
import * as A from "@/app/studio/actions";

let db: Db;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "as-batch-"));
const ID: Record<string, string> = {};
const SENDING = ["photo.segment", "photo.interior_outline", "photo.primary_outline", "photo.interior_reflection", "photo.sandbox_full"];

// simulated Photoroom: counts every request; answers with a tiny PNG
let calls: string[] = [];
let mode: "ok" | "timeout" | "refused" | "http500" = "ok";
let png: Buffer;
const fakeFetch = (async (url: string) => {
  calls.push(String(url));
  if (mode === "timeout") { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; throw e; }
  if (mode === "refused") throw new Error("fetch failed");
  if (mode === "http500") return new Response("server error", { status: 500 });
  return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png", "x-uncertainty-score": "0.1" } });
}) as unknown as typeof fetch;

async function go(fn: () => Promise<unknown>): Promise<string> {
  try { await fn(); } catch (e) { if (e instanceof Redirect) return decodeURIComponent(e.url); throw e; }
  throw new Error("expected a redirect");
}
const form = (o: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
  return f;
};
const batchOf = async (url: string) => (await db.query<{ id: string; photo_ids: string[]; operations: string[]; calls_planned: number; status: string; mode: string; sandbox: boolean }>(
  "SELECT * FROM photo_batches WHERE id = $1", [url.split("/").pop()!.split("?")[0]]))[0];
const names = (ids: string[]) => ids.map((i) => Object.keys(ID).find((k) => ID[k] === i)).sort();
async function drain(kinds = SENDING) {
  for (let i = 0; i < 200; i++) {
    await db.query("UPDATE jobs SET status = 'cancelled' WHERE status = 'queued' AND NOT (kind = ANY($1))", [kinds]);
    if (!(await runOnce(db, "test", fakeFetch))) return;
  }
}


let n = 0;
async function addPhoto(name: string, o: { basis?: string; client?: string | null; type?: string | null; src?: string | null; conf?: number | null;
  triage?: object | null; screening?: object | null; missingFile?: boolean } = {}) {
  n++;
  const buf = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: (n * 37) % 255, g: (n * 91) % 255, b: (n * 13) % 255 } } }).jpeg().toBuffer();
  const s = saveOriginal(buf, "jpg");
  const r = await db.query<{ id: string }>(
    `INSERT INTO photos (client_id, original_path, original_name, sha256, width, height, authorization_basis, shot_type, shot_type_source, shot_type_confidence, triage, screening, tags)
     VALUES ($1, $2, $3, $4, 64, 48, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [o.client ?? null, o.missingFile ? "originals/zz/missing.jpg" : s.rel, `${name}.jpg`, s.sha, o.basis ?? "test_image", o.type === undefined ? "exterior" : o.type,
      o.src === undefined ? "manual" : o.src, o.conf === undefined ? 1 : o.conf, o.triage ? JSON.stringify(o.triage) : null,
      o.screening ? JSON.stringify(o.screening) : null, ["gallery:test"]]);
  ID[name] = r[0].id;
}

beforeAll(async () => {
  process.env.AUTOSTUDIO_DATA_DIR = tmp;
  process.env.PHOTOROOM_API_KEY = "sandbox_test_placeholder_not_a_key";
  db = await openDb({ embeddedDir: ":memory:" });
  await migrate(db);
  (globalThis as unknown as { __asDb?: Promise<Db> }).__asDb = Promise.resolve(db);
  png = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 255, g: 255, b: 255 } } }).grayscale().png().toBuffer();
});
afterAll(async () => { await db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

beforeEach(async () => {
  calls = []; mode = "ok";
  process.env.PHOTOROOM_API_KEY = "sandbox_test_placeholder_not_a_key";
  for (const t of ["jobs", "usage_events", "missing_components", "version_reviews", "photo_versions", "masks", "photo_batches", "photos", "permissions", "clients", "dealerships"])
    await db.query(`DELETE FROM ${t}`).catch(() => undefined);
  await db.query("DELETE FROM app_settings WHERE key = 'photoroom_throttle'");
  for (const k of Object.keys(ID)) delete ID[k];
  const dOk = (await db.query<{ id: string }>("INSERT INTO dealerships (name, domain) VALUES ('Permitted', 'ok.test') RETURNING id"))[0].id;
  const dNo = (await db.query<{ id: string }>("INSERT INTO dealerships (name, domain) VALUES ('No permission', 'no.test') RETURNING id"))[0].id;
  const cOk = (await db.query<{ id: string }>("INSERT INTO clients (dealership_id) VALUES ($1) RETURNING id", [dOk]))[0].id;
  const cNo = (await db.query<{ id: string }>("INSERT INTO clients (dealership_id) VALUES ($1) RETURNING id", [dNo]))[0].id;
  await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'external_ai', true, 'test')", [dOk]);
  await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'external_ai', false, 'refused')", [dNo]);
  await addPhoto("ext");                                                       // confirmed exterior, test photo
  await addPhoto("ext_own", { basis: "own_photos" });
  await addPhoto("dealer_ok", { basis: "dealer_provided_folder", client: cOk }); // dealership with recorded permission
  await addPhoto("mixed_manual", { type: "mixed" });                         // mixed view confirmed by you
  await addPhoto("mixed_auto", { type: "mixed", src: "auto", conf: 0.95 });  // mixed view only suggested
  await addPhoto("unconfirmed", { type: "exterior", src: "auto", conf: 0.3 });
  await addPhoto("untyped", { type: null, src: null, conf: null });
  await addPhoto("unauth", { basis: "dealer_provided_folder", client: cNo });
  await addPhoto("unauth_noclient", { basis: "dealer_written_permission", client: null });
  await addPhoto("unauth_int", { basis: "dealer_provided_folder", client: cNo, type: "dashboard" });
  await addPhoto("bg_ok", { triage: { decision: "background_ok" } });
  await addPhoto("retake", { screening: { verdict: "retake", issues: [] } });
  await addPhoto("int", { type: "dashboard" });
  await addPhoto("int_seats", { type: "seats_front" });
  await addPhoto("closeup", { type: "instrument_cluster" });
  await addPhoto("int_unconfirmed", { type: "dashboard", src: "auto", conf: 0.3 });
  await addPhoto("no_ext_bg", { type: "door_panel", triage: { decision: "no_external_background" } });
});

const ALL = () => Object.values(ID);
const EXT_OK = ["dealer_ok", "ext", "ext_own", "mixed_manual"];
const INT_OK = ["int", "int_seats"];

describe("every batch-preparation action selects only allowed, correctly routed photos", () => {
  it("prepareBatch (exterior)", async () => {
    const b = await batchOf(await go(() => A.prepareBatch(form({ photo: ALL() }))));
    expect(names(b.photo_ids)).toEqual(EXT_OK);
    expect(b.calls_planned).toBe(4);
    expect(b.status).toBe("awaiting_approval");
    expect(await db.query("SELECT 1 FROM jobs")).toHaveLength(0); // nothing is queued, let alone sent, before approval
  });
  it("prepareBatch refuses when no selected photo may be sent", async () => {
    await expect(A.prepareBatch(form({ photo: [ID.unauth, ID.int, ID.bg_ok, ID.unconfirmed] }))).rejects.toThrow(/None of the selected photos/);
    expect(await db.query("SELECT 1 FROM photo_batches")).toHaveLength(0);
  });
  it("prepareShadowStyleBatch", async () => {
    await expect(A.prepareShadowStyleBatch(form({ photo: ALL().slice(0, 9) }))).rejects.toThrow(/at most 8/);
    const b = await batchOf(await go(() => A.prepareShadowStyleBatch(form({ photo: [ID.ext, ID.unauth, ID.int, ID.mixed_auto, ID.retake, ID.bg_ok, ID.unconfirmed, ID.closeup] }))));
    expect(names(b.photo_ids)).toEqual(["ext"]);
  });
  it("prepareSandboxTestBatch (full pipeline)", async () => {
    const b = await batchOf(await go(() => A.prepareSandboxTestBatch(form({ photo: ALL(), full_test: "on" }))));
    expect(names(b.photo_ids)).toEqual(EXT_OK);
    expect(b.operations).toEqual(["segment", "full_test"]);
    expect(b.calls_planned).toBe(8);
  });
  it("prepareLiveTrialBatch refuses any disallowed or misrouted photo and never makes a sandbox batch", async () => {
    for (const bad of ["unauth", "unauth_noclient", "int", "mixed_auto", "unconfirmed", "bg_ok", "closeup"])
      await expect(A.prepareLiveTrialBatch(form({ live_test: "compare", photo: [ID[bad]] }))).rejects.toThrow(/cannot be sent/);
    await expect(A.prepareLiveTrialBatch(form({ live_test: "compare", photo: [ID.ext] }))).rejects.toThrow(/free photo check/); // not screened yet
    await db.query("UPDATE photos SET screening = '{\"verdict\":\"ok\",\"issues\":[]}' WHERE id = $1", [ID.ext]);
    const b = await batchOf(await go(() => A.prepareLiveTrialBatch(form({ live_test: "compare", photo: [ID.ext] }))));
    expect(names(b.photo_ids)).toEqual(["ext"]);
    expect(b.mode).toBe("live_trial");
    expect(b.status).toBe("awaiting_approval");
  });
  it("prepareInteriorBatch (interiors only, never close-ups, exteriors or mixed views)", async () => {
    const b = await batchOf(await go(() => A.prepareInteriorBatch(form({ photo: ALL() }))));
    expect(names(b.photo_ids)).toEqual(INT_OK);
    expect(b.operations).toEqual(["segment", "interior_outline"]);
    expect(b.calls_planned).toBe(4);
  });
  it("preparePrimaryOutlineBatch (crowded lot)", async () => {
    for (const k of ["ext", "unauth", "unconfirmed", "bg_ok", "retake", "int", "mixed_manual"])
      await db.query("INSERT INTO photo_versions (photo_id, kind, path, provider, checks) VALUES ($1, 'composite', 'x', 'local', '{\"flags\":[{\"code\":\"second_vehicle\"}]}')", [ID[k]]);
    await db.query("INSERT INTO masks (photo_id, provider, path) VALUES ($1, 'photoroom', 'm.png')", [ID.ext]);
    const b = await batchOf(await go(() => A.preparePrimaryOutlineBatch()));
    expect(names(b.photo_ids)).toEqual(["ext"]);
    expect(b.calls_planned).toBe(1); // existing outline reused
  });
  it("prepareReflectionBatch (confirmed interiors with both outlines only)", async () => {
    for (const k of ["int", "closeup", "unauth_int", "ext", "mixed_manual", "int_unconfirmed", "no_ext_bg"]) {
      await db.query("INSERT INTO masks (photo_id, provider, path) VALUES ($1, 'photoroom', 'm.png')", [ID[k]]);
      await db.query("INSERT INTO masks (photo_id, provider, path) VALUES ($1, 'photoroom-interior', 'i.png')", [ID[k]]);
    }
    const b = await batchOf(await go(() => A.prepareReflectionBatch()));
    expect(names(b.photo_ids)).toEqual(["int"]);
    expect(b.calls_planned).toBe(1);
  });
  it("prepareGalleryTest (exterior + mixed batch, interior batch; close-ups and no-edit photos in neither)", async () => {
    await go(() => A.prepareGalleryTest(form({ gallery: "test" })));
    const bs = await db.query<{ photo_ids: string[]; operations: string[]; calls_planned: number }>("SELECT * FROM photo_batches ORDER BY created_at");
    expect(bs).toHaveLength(2);
    const ext = bs.find((b) => b.operations.includes("full_test"))!, int = bs.find((b) => b.operations.includes("interior_outline"))!;
    expect(names(ext.photo_ids)).toEqual(EXT_OK);
    expect(names(int.photo_ids)).toEqual(INT_OK);
    expect(ext.calls_planned).toBe(8);
    expect(int.calls_planned).toBe(4);
    for (const k of ["closeup", "bg_ok", "no_ext_bg", "retake", "unauth", "unauth_int", "mixed_auto", "unconfirmed", "untyped"])
      expect([...ext.photo_ids, ...int.photo_ids]).not.toContain(ID[k]);
  });
});

describe("approval: only authorized requests are queued, never twice", () => {
  it("needs the confirmation box and a sandbox key; a second approval adds nothing", async () => {
    const url = await go(() => A.prepareBatch(form({ photo: [ID.ext, ID.ext_own] })));
    const id = url.split("/").pop()!;
    expect(await go(() => A.approveBatch(form({ id })))).toMatch(/error=.*confirmation/);
    process.env.PHOTOROOM_API_KEY = "live_placeholder";
    expect(await go(() => A.approveBatch(form({ id, confirm: "on" })))).toMatch(/error=.*sandbox/);
    process.env.PHOTOROOM_API_KEY = "sandbox_test_placeholder_not_a_key";
    expect(await db.query("SELECT 1 FROM jobs")).toHaveLength(0);
    expect(await go(() => A.approveBatch(form({ id, confirm: "on" })))).not.toMatch(/error/);
    expect(await db.query("SELECT 1 FROM jobs WHERE kind = 'photo.segment'")).toHaveLength(2);
    expect(await go(() => A.approveBatch(form({ id, confirm: "on" })))).toMatch(/error=.*not waiting/);
    expect(await db.query("SELECT 1 FROM jobs")).toHaveLength(2);
  });
});

async function approve(url: string) {
  const id = url.split("/").pop()!;
  expect(await go(() => A.approveBatch(form({ id, confirm: "on" })))).not.toMatch(/error/);
  return id;
}

describe("sending step (simulated Photoroom)", () => {
  it("sends exactly one call per approved photo; repeated jobs and re-approved batches send nothing again", async () => {
    const id = await approve(await go(() => A.prepareBatch(form({ photo: ALL() }))));
    await drain();
    expect(calls).toHaveLength(4);
    expect(await db.query("SELECT 1 FROM masks WHERE provider = 'photoroom'")).toHaveLength(4);
    // the same job enqueued again (new key), and a new batch for the same photos: outlines are reused, no call
    for (const k of EXT_OK) await enqueue(db, "photo.segment", { batchId: id, photoId: ID[k] }, { key: `dup:${k}` });
    const id2 = await approve(await go(() => A.prepareBatch(form({ photo: [ID.ext] }))));
    expect((await batchOf(id2)).calls_planned).toBe(0);
    await drain();
    expect(calls).toHaveLength(4);
    const u = await db.query<{ n: number }>("SELECT COALESCE(SUM(units),0)::int n FROM usage_events");
    expect(Number(u[0].n)).toBe(4);
  });
  it("a job outside an approved batch, or for a disallowed / unconfirmed photo, sends nothing", async () => {
    const r = await db.query<{ id: string }>(
      "INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox, status) VALUES ('photoroom', $1, $2, 9, true, 'approved') RETURNING id",
      [[ID.unauth, ID.unauth_noclient, ID.unconfirmed, ID.untyped], ["segment", "full_test"]]);
    const pending = await db.query<{ id: string }>(
      "INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, 1, true) RETURNING id", [[ID.ext], ["segment"]]);
    for (const k of ["unauth", "unauth_noclient", "unconfirmed", "untyped"]) await enqueue(db, "photo.segment", { batchId: r[0].id, photoId: ID[k] }, { key: `t:${k}` });
    await enqueue(db, "photo.segment", { batchId: r[0].id, photoId: ID.ext }, { key: "t:not-in-batch" });         // photo not in the batch
    await enqueue(db, "photo.segment", { batchId: pending[0].id, photoId: ID.ext }, { key: "t:not-approved" });    // batch not approved
    await drain();
    expect(calls).toHaveLength(0);
    const failed = await db.query<{ last_error: string }>("SELECT last_error FROM jobs WHERE status = 'failed'");
    expect(failed).toHaveLength(6);
    for (const f of failed) expect(f.last_error).toMatch(/nothing was sent|Nothing was sent/i);
  });
  it("routing: exterior processes refuse interiors and unconfirmed mixed views; interior processes refuse exteriors", async () => {
    const r = await db.query<{ id: string }>(
      "INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox, status) VALUES ('photoroom', $1, $2, 9, true, 'approved') RETURNING id",
      [[ID.int, ID.mixed_auto, ID.ext, ID.closeup], ["segment", "full_test", "primary_outline", "interior_outline", "interior_reflection"]]);
    const b = r[0].id;
    await enqueue(db, "photo.sandbox_full", { batchId: b, photoId: ID.int }, { key: "r1" });
    await enqueue(db, "photo.sandbox_full", { batchId: b, photoId: ID.mixed_auto }, { key: "r2" });
    await enqueue(db, "photo.primary_outline", { batchId: b, photoId: ID.int }, { key: "r3" });
    await enqueue(db, "photo.interior_outline", { batchId: b, photoId: ID.ext }, { key: "r4" });
    await enqueue(db, "photo.interior_reflection", { batchId: b, photoId: ID.ext }, { key: "r5" });
    await drain();
    expect(calls).toHaveLength(0);
    expect(await db.query("SELECT 1 FROM jobs WHERE status = 'failed'")).toHaveLength(5);
  });
  it("a confirmed mixed view goes on to the exterior full test after its outline (regression: was routed as an interior)", async () => {
    await go(() => A.prepareGalleryTest(form({ gallery: "test" })));
    const ext = (await db.query<{ id: string }>("SELECT id FROM photo_batches WHERE 'full_test' = ANY(operations)"))[0].id;
    await approve(ext);
    await drain(["photo.segment"]);
    const q = await db.query<{ payload: { photoId: string } }>("SELECT payload FROM jobs WHERE kind = 'photo.sandbox_full'");
    expect(q.map((j) => j.payload.photoId)).toContain(ID.mixed_manual);
    expect(await db.query("SELECT 1 FROM jobs WHERE kind = 'photo.interior_outline'")).toHaveLength(0);
  });
  it("an HD full-test result already stored for a photo is reused by a later approved batch: no second call", async () => {
    const b1 = await approve(await go(() => A.prepareSandboxTestBatch(form({ photo: [ID.ext], full_test: "on" }))));
    await drain();
    const first = calls.length;
    expect(first).toBeGreaterThan(0);
    const b2 = await approve(await go(() => A.prepareSandboxTestBatch(form({ photo: [ID.ext], full_test: "on" }))));
    expect(b2).not.toBe(b1);
    await drain();
    expect(calls.length).toBe(first); // nothing sent again
    const q = await db.query<{ payload: { batchId: string } }>("SELECT payload FROM jobs WHERE kind = 'photo.live_analysis'");
    expect(q.map((j) => j.payload.batchId)).toContain(b2); // the local analysis still runs for the new batch
  });
  it("an approved crowded-lot batch sends one main-vehicle outline per exterior photo (regression: never queued for exteriors)", async () => {
    await db.query("INSERT INTO photo_versions (photo_id, kind, path, provider, checks) VALUES ($1, 'composite', 'x', 'local', '{\"flags\":[{\"code\":\"second_vehicle\"}]}')", [ID.ext]);
    await approve(await go(() => A.preparePrimaryOutlineBatch()));
    await drain();
    expect(calls).toHaveLength(2); // the normal outline + the main-vehicle outline
    expect(await db.query("SELECT 1 FROM masks WHERE provider = 'photoroom-primary'")).toHaveLength(1);
    await drain();
    expect(calls).toHaveLength(2);
  });
  it("interior gallery batch: two outlines per interior, none for close-ups, none repeated", async () => {
    await go(() => A.prepareGalleryTest(form({ gallery: "test" })));
    const int = (await db.query<{ id: string }>("SELECT id FROM photo_batches WHERE 'interior_outline' = ANY(operations)"))[0].id;
    await approve(int);
    await drain();
    expect(calls).toHaveLength(4);
    expect(await db.query("SELECT 1 FROM masks WHERE provider = 'photoroom-interior'")).toHaveLength(2);
    await enqueue(db, "photo.interior_outline", { batchId: int, photoId: ID.int }, { key: "again" });
    await drain();
    expect(calls).toHaveLength(4);
  });
  it("originals are byte-for-byte unchanged (SHA-256 fingerprints) and read-only after processing", async () => {
    await approve(await go(() => A.prepareBatch(form({ photo: ALL() }))));
    await go(() => A.prepareGalleryTest(form({ gallery: "test" })));
    const int = (await db.query<{ id: string }>("SELECT id FROM photo_batches WHERE 'interior_outline' = ANY(operations)"))[0].id;
    await approve(int);
    const before = fs.readdirSync(path.join(storageRoot(), "originals"), { recursive: true }).length;
    await drain();
    expect(calls.length).toBeGreaterThan(0);
    const rows = await db.query<{ original_path: string; sha256: string }>("SELECT original_path, sha256 FROM photos");
    for (const r of rows) {
      const f = path.join(storageRoot(), r.original_path);
      expect(crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")).toBe(r.sha256);
      expect(fs.statSync(f).mode & 0o222).toBe(0);
    }
    expect(fs.readdirSync(path.join(storageRoot(), "originals"), { recursive: true }).length).toBe(before); // nothing written among originals
    const masks = await db.query<{ path: string }>("SELECT path FROM masks");
    for (const m of masks) expect(m.path.startsWith("masks/")).toBe(true);
  });
});

describe("interrupted processing and uncertain outcomes", () => {
  it("a call that timed out after sending is counted as uncertain; a second one stops the job (no uncontrolled retries)", async () => {
    await approve(await go(() => A.prepareBatch(form({ photo: [ID.ext] }))));
    mode = "timeout";
    await drain();
    let u = await db.query<{ units: number; state: string }>("SELECT units, state FROM usage_events");
    expect(u).toEqual([{ units: 1, state: "uncertain" }]);
    expect((await db.query<{ status: string }>("SELECT status FROM jobs"))[0].status).toBe("queued");
    await db.query("UPDATE jobs SET run_after = now()");
    await drain();
    u = await db.query<{ units: number; state: string }>("SELECT units, state FROM usage_events");
    expect(u.filter((x) => x.state === "uncertain")).toHaveLength(2);
    const j = (await db.query<{ status: string; last_error: string }>("SELECT status, last_error FROM jobs"))[0];
    expect(j.status).toBe("failed");
    expect(j.last_error).toMatch(/Not retried automatically/);
    await db.query("UPDATE jobs SET run_after = now()");
    await drain();
    expect(calls).toHaveLength(2); // never a third attempt
  });
  it("a refused connection never reached the provider: not counted, waits without using an attempt", async () => {
    await approve(await go(() => A.prepareBatch(form({ photo: [ID.ext] }))));
    mode = "refused";
    await drain();
    const u = await db.query<{ units: number; state: string }>("SELECT units, state FROM usage_events");
    expect(u).toEqual([{ units: 0, state: "done" }]);
    const j = (await db.query<{ status: string; attempts: number }>("SELECT status, attempts FROM jobs"))[0];
    expect(j).toEqual({ status: "queued", attempts: 0 });
  });
  it("an HTTP error answer is a known outcome (not charged by the provider)", async () => {
    await approve(await go(() => A.prepareBatch(form({ photo: [ID.ext] }))));
    mode = "http500";
    await drain();
    expect(await db.query("SELECT units, state FROM usage_events")).toEqual([{ units: 0, state: "done" }]);
  });
  it("an unreadable original fails before anything is sent (nothing counted, clear error)", async () => {
    await addPhoto("broken_file", { missingFile: true });
    await approve(await go(() => A.prepareBatch(form({ photo: [ID.broken_file] }))));
    await drain();
    expect(calls).toHaveLength(0);
    expect(await db.query("SELECT units, state FROM usage_events")).toEqual([{ units: 0, state: "done" }]);
  });
  it("a crash while a call is on its way (app closed, PC restarted) is counted as uncertain; a second crash stops the job", async () => {
    await approve(await go(() => A.prepareBatch(form({ photo: [ID.ext] }))));
    for (let round = 1; round <= 2; round++) {
      const job = (await claim(db, "crashing-worker"))!;
      expect(job.kind).toBe("photo.segment");
      await jobScope.run({ jobId: job.id }, () => assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true })); // reserved, then the process "dies"
      await db.query("UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = $1", [job.id]);
      await recoverStale(db, 10);
    }
    const u = await db.query<{ units: number; state: string }>("SELECT units, state FROM usage_events");
    expect(u).toEqual([{ units: 1, state: "uncertain" }, { units: 1, state: "uncertain" }]);
    const j = (await db.query<{ status: string }>("SELECT status FROM jobs"))[0];
    expect(j.status).toBe("failed");
    await drain();
    expect(calls).toHaveLength(0); // not retried automatically
  });
});

describe("known missing components block approval", () => {
  async function setup() {
    const old = new Date(Date.now() - 3600_000).toISOString();
    const m = (await db.query<{ id: string }>("INSERT INTO masks (photo_id, provider, path, created_at) VALUES ($1, 'photoroom', 'masks/x.png', $2) RETURNING id", [ID.ext, old]))[0].id;
    await db.query("INSERT INTO missing_components (photo_id, component, source) VALUES ($1, 'roof antenna', 'review')", [ID.ext]);
    const v = (await db.query<{ id: string }>("INSERT INTO photo_versions (photo_id, kind, path, provider, params, checks) VALUES ($1, 'composite', 'r.png', 'local', $2, '{\"verdict\":\"ok\",\"flags\":[]}') RETURNING id",
      [ID.ext, JSON.stringify({ maskId: m, maskProvider: "photoroom" })]))[0].id;
    return { m, v };
  }
  it("a confirmation checkbox alone does not override a known missing component", async () => {
    const { v } = await setup();
    await expect(A.reviewVersion(form({ version: v, verdict: "acceptable", components_present: "yes" }))).rejects.toThrow(/cannot be approved/);
    expect((await db.query<{ review: string }>("SELECT review FROM photo_versions WHERE id = $1", [v]))[0].review).toBe("pending");
  });
  it("a rebuilt outline without your confirmation is still blocked; rebuilt + confirmed is approved and resolves the defect", async () => {
    const { m, v } = await setup();
    await db.query("UPDATE masks SET created_at = now() + interval '1 minute' WHERE id = $1", [m]);
    await expect(A.reviewVersion(form({ version: v, verdict: "acceptable" }))).rejects.toThrow(/cannot be approved/);
    await A.reviewVersion(form({ version: v, verdict: "acceptable", components_present: "yes" }));
    expect((await db.query<{ review: string }>("SELECT review FROM photo_versions WHERE id = $1", [v]))[0].review).toBe("approved");
    expect(await db.query("SELECT 1 FROM missing_components WHERE resolved_at IS NULL")).toHaveLength(0);
  });
  it("reporting a missing part records a defect that then blocks approval", async () => {
    const v = (await db.query<{ id: string }>("INSERT INTO photo_versions (photo_id, kind, path, provider, checks) VALUES ($1, 'composite', 'r.png', 'local', '{\"verdict\":\"ok\",\"flags\":[]}') RETURNING id", [ID.ext_own]))[0].id;
    await A.reviewVersion(form({ version: v, verdict: "needs_correction", flaw: "missing_part", note: "mirror" }));
    await expect(A.reviewVersion(form({ version: v, verdict: "acceptable", components_present: "yes" }))).rejects.toThrow(/cannot be approved/);
  });
  it("a damaged original blocks approval", async () => {
    await db.query("UPDATE photos SET triage = '{\"decision\":\"manual_review\",\"damaged\":\"corrupt JPEG\"}' WHERE id = $1", [ID.int]);
    const v = (await db.query<{ id: string }>("INSERT INTO photo_versions (photo_id, kind, path, provider, checks) VALUES ($1, 'composite', 'r.png', 'local', '{\"verdict\":\"ok\",\"flags\":[]}') RETURNING id", [ID.int]))[0].id;
    await expect(A.reviewVersion(form({ version: v, verdict: "acceptable", components_present: "yes" }))).rejects.toThrow(/cannot be approved/);
  });
});

