import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";

let db: Db;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "as-qm-"));
beforeAll(async () => {
  process.env.AUTOSTUDIO_DATA_DIR = tmp;
  db = await openDb({ embeddedDir: ":memory:" });
  await migrate(db);
  (globalThis as unknown as { __asDb?: Promise<Db> }).__asDb = Promise.resolve(db);
  const add = async (name: string, type: string, status: string, verdict: string | null, altered = false) => {
    const id = (await db.query<{ id: string }>(`INSERT INTO photos (original_path, original_name, sha256, authorization_basis, shot_type, shot_type_source, tags)
      VALUES ('o/' || $1, $1, md5($1), 'test_image', $2, 'manual', '{gallery:t}') RETURNING id`, [name, type]))[0].id;
    if (verdict) await db.query(`INSERT INTO photo_versions (photo_id, kind, path, provider, checks) VALUES ($1, 'composite', 'r', 'hybrid-photoroom-shadow', $2)`,
      [id, JSON.stringify({ verdict, preservation: { changed: 0 }, flags: [] })]);
    await db.query("INSERT INTO photo_evaluations (photo_id, evaluator, status, altered) VALUES ($1, 'test', $2, $3)", [id, status, altered]);
  };
  await add("a", "exterior", "edited_ok", "flagged");
  await add("b", "exterior", "edited_ok", "flagged_critical");       // false rejection
  await add("c", "exterior", "needs_correction", "needs_review");    // false approval
  await add("d", "dashboard", "unchanged_ok", "unchanged");          // correctly unchanged: not a success
  await add("e", "instrument_cluster", "unchanged_ok", null);
  await add("f", "door_panel", "needs_correction", "flagged", true); // altered part
});
afterAll(async () => { await db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe("AutoQuality metrics", () => {
  it("never counts unchanged photos as successful edits; counts false approvals, false rejections and alterations", async () => {
    const { GET } = await import("@/app/api/studio/quality-metrics/route");
    const j = await (await GET(new Request("http://x/api/studio/quality-metrics"))).json();
    expect(j.overall.editedOk).toBe(2);
    expect(j.overall.correctlyUnchanged).toBe(2);
    expect(j.overall.editingSuccessRate).toBe(0.5); // 2 of (2 + 2 needing correction); unchanged excluded
    expect(j.overall.falseApprovals).toEqual({ count: 1, ofLeastSevere: 1 });
    expect(j.overall.falseRejections).toEqual({ count: 1, ofCritical: 1 });
    expect(j.overall.vehiclePreservation.visualAlterations).toBe(1);
    expect(j.byRoute.find((r: { key: string }) => r.key === "closeup_no_change").photos).toBe(1);
  });
});
