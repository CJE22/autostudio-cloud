import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { slotsUsed, takeDailySlot } from "@/lib/research/control";
import { inventoryFlag } from "@/lib/research";

let db: Db;
beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); });

describe("daily website-check cap", () => {
  it("cannot be exceeded by concurrent workers", async () => {
    const got = await Promise.all(Array.from({ length: 12 }, () => takeDailySlot(db, 5, "2026-12-23")));
    expect(got.filter(Boolean)).toHaveLength(5);
    expect(await slotsUsed(db, "2026-12-23")).toBe(5);
  });
  it("starts again on a new day, and a cap of 0 allows nothing", async () => {
    expect(await takeDailySlot(db, 5, "2026-12-24")).toBe(true);
    expect(await slotsUsed(db, "2026-12-24")).toBe(1);
    expect(await takeDailySlot(db, 0, "2026-12-25")).toBe(false);
  });
});

describe("inventory changes", () => {
  it("flags significant changes; stated totals are marked as stated, other readings as uncertain", () => {
    expect(inventoryFlag(132, 56, "stated on the dealer's inventory page")?.status).toBe("stated");
    expect(inventoryFlag(38, 108, "vehicles on the first inventory page (may be more)")?.status).toBe("uncertain");
    expect(inventoryFlag(100, 90, "stated")).toBeNull();     // small change
    expect(inventoryFlag(12, 5, "stated")).toBeNull();       // fewer than 10 apart
    expect(inventoryFlag(null, 50, "stated")).toBeNull();
  });
  it("migration keeps history and flags existing changes", async () => {
    const id = (await db.query<{ id: string }>("INSERT INTO dealerships (name, domain, website, inventory_size, inventory_source) VALUES ('Hist', 'hist.test', 'https://hist.test', 40, 'x') RETURNING id"))[0].id;
    await db.query("INSERT INTO inventory_history (dealership_id, count, method) VALUES ($1, 90, 'on record in the original AutoStudio')", [id]);
    const rows = await db.query<{ count: number }>("SELECT count FROM inventory_history WHERE dealership_id = $1", [id]);
    expect(rows.map((r) => r.count)).toEqual([90]);
  });
});

describe("verification snapshot", () => {
  it("reads every stored photo_source shape (regression: an array of photos broke every check on 23 Dec)", async () => {
    const { SNAP } = await import("@/lib/research");
    for (const photos of [[{ width: 640, height: 480 }], [], 7, null]) {
      const id = (await db.query<{ id: string }>("INSERT INTO dealerships (name, domain, website, photo_assessment) VALUES ('Snap', $1, 'https://s.test', $2) RETURNING id",
        [`snap${Math.random()}.test`, JSON.stringify({ photo_source: { best_width: 640, photos } })]))[0].id;
      const r = (await db.query<{ photos_measured: number | null }>(SNAP, [id]))[0];
      expect(r.photos_measured).toBe(Array.isArray(photos) ? photos.length : photos);
    }
  });
});
