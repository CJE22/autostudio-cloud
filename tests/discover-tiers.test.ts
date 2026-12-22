import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { discoverList, tierWhy } from "@/lib/discover";

let db: Db;
const add = (name: string, pa: object | null, inv: number | null, extra = "") => db.query(
  `INSERT INTO dealerships (name, domain, stage, inventory_size, photo_assessment${extra ? ", is_test" : ""}) VALUES ($1, $2, 'discovered', $3, $4${extra ? ", true" : ""})`,
  [name, `${name.toLowerCase().replace(/\W/g, "")}.test`, inv, pa ? JSON.stringify(pa) : null]);
beforeAll(async () => {
  db = await openDb({ embeddedDir: ":memory:" }); await migrate(db);
  await add("Strong Lot", { cluttered_fraction: 0.8, photo_source: { best_width: 1600 } }, 40);
  await add("Small Photos Lot", { cluttered_fraction: 0.8, photo_source: { best_width: 640 } }, 40);
  await add("Clean Studio Lot", { cluttered_fraction: 0.1, studio_fraction: 0.9, photo_source: { best_width: 1600 } }, 40);
  await add("Unknown Lot", null, 30);
  await add("Big RV Camper Sales", { cluttered_fraction: 0.8, photo_source: { best_width: 1600 } }, 40);
  await add("Test Lot", { cluttered_fraction: 0.8, photo_source: { best_width: 1600 } }, 40, "test");
});
afterAll(async () => { await db.close(); });

describe("Discover opportunity tiers (facts only)", () => {
  it("classifies by measured evidence and keeps test records out", async () => {
    const r = await discoverList(db, { status: "all" });
    const tier = Object.fromEntries(r.rows.map((x) => [x.name, x.tier]));
    expect(tier).toEqual({ "Strong Lot": "strong", "Small Photos Lot": "potential", "Clean Studio Lot": "low", "Unknown Lot": "awaiting", "Big RV Camper Sales": "low" });
    expect(r.tierCounts).toEqual({ strong: 1, potential: 1, low: 2, awaiting: 1 });
    expect((await discoverList(db, { status: "all", tier: "strong" })).rows.map((x) => x.name)).toEqual(["Strong Lot"]);
    expect(r.rows[0].name).toBe("Strong Lot");
    expect((await discoverList(db, { status: "all", test: "1" })).rows.map((x) => x.name)).toEqual(["Test Lot"]);
    const s = r.rows.find((x) => x.name === "Small Photos Lot")!;
    expect(tierWhy(s)).toContain("640 px");
  });
});
