import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { reviewQueue } from "@/lib/visual-review";
import { discoverList } from "@/lib/discover";

let db: Db;
const add = async (name: string, o: { access?: string; photos?: boolean; inv?: number; width?: number; cf?: number; test?: boolean } = {}) => {
  const id = (await db.query<{ id: string }>(`INSERT INTO dealerships (name, domain, stage, access_status, inventory_size, photo_assessment, is_test, phone_verified)
    VALUES ($1, $2, 'discovered', $3, $4, $5, $6, true) RETURNING id`, [name, `${name.replace(/\W/g, "").toLowerCase()}.test`, o.access ?? "allowed", o.inv ?? 40,
    JSON.stringify({ cluttered_fraction: o.cf ?? 0.8, photo_source: { best_width: o.width ?? 1600 } }), !!o.test]))[0].id;
  if (o.photos !== false) await db.query("INSERT INTO dealer_listings (dealership_id, listing_url, photo_urls) VALUES ($1, 'https://x/v', '[\"https://x/1.jpg\"]')", [id]);
  return id;
};
beforeAll(async () => {
  db = await openDb({ embeddedDir: ":memory:" }); await migrate(db);
  await add("Strong Lot"); await add("Potential Lot", { width: 640 }); await add("No Photos Lot", { photos: false });
  await add("Blocked Lot", { access: "blocked_terms" }); await add("Test Lot", { test: true }); await add("Harley Powersports");
});
afterAll(async () => { await db.close(); });

describe("visual review queue", () => {
  it("offers only permitted, photo-ready, real dealerships, strongest first", async () => {
    const q = await reviewQueue(db);
    expect(q.d?.name).toBe("Strong Lot"); expect(q.remaining).toBe(2); expect(q.photos.length).toBe(1);
    expect(q.waiting).toBe(1);   // only the one without photos yet (blocked, test and non-car businesses are not counted)
  });
  it("after a review the next one is offered; your 'already professional' moves it to Low priority", async () => {
    const s = (await reviewQueue(db)).d!.id;
    await db.query("INSERT INTO visual_reviews (dealership_id, decision, photo_class) VALUES ($1, 'maybe', 'professional')", [s]);
    await db.query("UPDATE dealerships SET photo_assessment = photo_assessment || '{\"visual_class\":\"professional\",\"clutter_method\":\"visual\",\"cluttered_fraction\":0}' WHERE id = $1", [s]);
    expect((await reviewQueue(db)).d?.name).toBe("Potential Lot");
    expect((await reviewQueue(db, { maybe: true })).d?.name).toBe("Strong Lot");
    const r = await discoverList(db, { status: "all", q: "Strong Lot" });
    expect(r.rows[0].tier).toBe("low");
  });
});
