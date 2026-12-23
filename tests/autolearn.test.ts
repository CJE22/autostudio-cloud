import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { auc, evaluate, features, learn } from "@/lib/autolearn";

describe("AutoLearn pieces", () => {
  it("auc is 1 for a perfect order, 0.5 for ties", () => {
    expect(auc([{ label: 1, s: 2 }, { label: -1, s: 1 }])!.auc).toBe(1);
    expect(auc([{ label: 1, s: 1 }, { label: -1, s: 1 }])!.auc).toBe(0.5);
    expect(auc([{ label: 1, s: 1 }])).toBeNull();
  });
  it("never uses your visual review's own judgement as a ranking feature", () => {
    const f = features({ id: "a", inventory_size: 50, state: "OH", phone_verified: true, score: 0,
      pa: { clutter_method: "visual", visual_class: "busy", measured_tags: ["cluttered_background"], photo_source: { best_width: 1200 } }, prev: { measured_tags: [] } });
    expect(f).not.toContain("tag:cluttered_background");
    expect(f).toEqual(expect.arrayContaining(["res:large", "inv:40-100", "contact:verified"]));
  });
  it("learned weights follow your saves and are smoothed", () => {
    const w = learn([...Array(8)].map(() => ({ label: 1, f: ["res:large"] })).concat([...Array(8)].map(() => ({ label: -1, f: ["res:small"] }))));
    expect(w.get("res:large")!).toBeGreaterThan(0.5); expect(w.get("res:small")!).toBeLessThan(-0.5);
  });
});

let db: Db;
beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); });
describe("AutoLearn evaluation", () => {
  it("reports not enough decisions with few labels, and uses the profile only", async () => {
    const ev = await evaluate(db);
    expect(ev.n).toBe(0); expect(ev.mode).toBe("profile"); expect(ev.verdict).toMatch(/Not enough/);
  });
  it("measures leave-one-out ranking on decisions", async () => {
    // you save Ohio dealers and reject Texas ones; the stated profile cannot know this, learning can
    for (let i = 0; i < 30; i++) {
      const st = i % 2 ? "OH" : "TX"; const stage = i % 2 ? "saved" : "rejected";
      await db.query("INSERT INTO dealerships (name, domain, website, state, stage, inventory_size) VALUES ($1, $2, $3, $4, $5, 50)", [`D${i}`, `d${i}.test`, `https://d${i}.test`, st, stage]);
    }
    const ev = await evaluate(db);
    expect(ev.saved).toBe(15); expect(ev.rejected).toBe(15);
    expect(ev.profile!.auc).toBe(0.5);
    expect(ev.learned!.auc).toBeGreaterThan(0.9);
    // state is learned but the profile has no state weight: combined beats profile, so learning is used
    expect(ev.mode).toBe("combined");
  });
});
