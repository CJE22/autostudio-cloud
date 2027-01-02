// Showroom concept test: queues FREE sandbox renders only, one per concept and photo, once; concept scenes stay out of
// Studio's job list; the description carries the concept's proportions and the photo's own light.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-concepts-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;
import { db as getDb, type Db } from "@/lib/db";
import { addPhoto } from "@/lib/photo/library";
import { CONCEPTS, queueConceptTest } from "@/lib/photo/concepts";

let db: Db; const ids: string[] = [];
beforeAll(async () => {
  db = await getDb();
  for (let i = 0; i < 2; i++) { const jpg = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 50 + i * 40, g: 60, b: 70 } } }).jpeg().toBuffer(); ids.push((await addPhoto(db, { buf: jpg, name: `c${i}.jpg`, basis: "test_image", shotType: "exterior" } as never)).id); }
});
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

describe("concept test", () => {
  it("queues 6 x photos free renders once, hidden from jobs, with the photo's light in the description", async () => {
    const runs = [{ photoId: ids[0], light: "bright even daylight" }, { photoId: ids[1], light: "dim ceiling light" }];
    expect((await queueConceptTest(db, { round: "r1", runs })).queued).toBe(CONCEPTS.length * 2);
    expect((await queueConceptTest(db, { round: "r1", runs })).queued).toBe(0);
    const jobs = await db.query<{ kind: string; payload: { promptOverride: string; photoId: string } }>("SELECT kind, payload FROM jobs WHERE kind LIKE 'photo.scene_render%'");
    expect(jobs.every((j) => j.kind === "photo.scene_render")).toBe(true);          // the sandbox renderer only
    expect(jobs.find((j) => j.payload.photoId === ids[1])!.payload.promptOverride).toContain("dim ceiling light");
    expect((await db.query("SELECT 1 FROM scenes WHERE id LIKE 'concept-%' AND status <> 'retired'")).length).toBe(0);
  });
});

describe("concept galleries (Stage 2)", () => {
  it("queue one sandbox gallery run per concept and vehicle, hidden from jobs, with the refined description", async () => {
    const { queueConceptGallery } = await import("@/lib/photo/concepts");
    const r = await queueConceptGallery(db, { round: "r2", key: "c3v2", vehicle: "Test Car", photoIds: ids, light: "bright light" });
    expect(r.queued).toBe(true);
    expect((await queueConceptGallery(db, { round: "r2", key: "c3v2", vehicle: "Test Car", photoIds: ids, light: "bright light" })).queued).toBe(false);
    const sc = (await db.query<{ prompt: string; status: string }>("SELECT prompt, status FROM scenes WHERE id = $1", [r.sceneId]))[0];
    expect(sc.prompt).toContain("completely bare");
    expect(r.sceneId.startsWith("concept-")).toBe(true);
    const job = (await db.query<{ payload: { paid?: boolean } }>("SELECT payload FROM jobs WHERE kind = 'scene.run_gallery'"))[0];
    expect(job.payload.paid).toBeFalsy();
  });
});
