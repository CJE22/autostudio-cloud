import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { importLegacy, mapStage } from "@/lib/legacy/import";
import { discoverList, prospectList } from "@/lib/discover";
import { DEFAULT_BUSINESS, DEFAULT_PRICING, quote, salesPackage } from "@/lib/sales";

let db: Db; let file: string;
beforeAll(async () => {
  process.env.AUTOSTUDIO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "as-legacy-"));
  db = await openDb({ embeddedDir: ":memory:" }); await migrate(db);
  const { DatabaseSync } = await import("node:sqlite");
  file = path.join(process.env.AUTOSTUDIO_DATA_DIR, "orig.db");
  const s = new DatabaseSync(file);
  s.exec(`CREATE TABLE dealerships (id INTEGER PRIMARY KEY, name TEXT, website TEXT, domain TEXT, city TEXT, state TEXT, phone TEXT, email TEXT,
    inventory_size INTEGER, decision_maker TEXT, decision_maker_title TEXT, lead_score REAL, score_evidence TEXT, source_urls TEXT, verified_on TEXT,
    status TEXT, notes TEXT, created_at TEXT, updated_at TEXT, address TEXT, zip TEXT, phones TEXT, emails TEXT, phone_verified INTEGER, phone_note TEXT,
    platform TEXT, crawl_policy TEXT, policy_evidence TEXT, research TEXT, analysis TEXT, next_follow_up TEXT, liked INTEGER, saved INTEGER, stage TEXT,
    quoted_price REAL, personal_notes TEXT, is_test INTEGER);
    CREATE TABLE vehicles (id INTEGER PRIMARY KEY, dealership_id INTEGER, listing_url TEXT, vin TEXT, stock_number TEXT, title TEXT, year INTEGER, make TEXT,
    model TEXT, price REAL, mileage INTEGER, photo_urls TEXT, photo_count INTEGER, analysis TEXT, demo_score REAL, found_at TEXT);
    CREATE TABLE feedback (id INTEGER PRIMARY KEY, ts TEXT, dealership_id INTEGER, action TEXT, reasons TEXT, note TEXT, snapshot TEXT, active INTEGER);
    CREATE TABLE photo_feedback (id INTEGER PRIMARY KEY, dealership_id INTEGER, vehicle_id INTEGER, photo_url TEXT, action TEXT, reasons TEXT, measured TEXT, active INTEGER, created_at TEXT);
    CREATE TABLE search_history (id INTEGER PRIMARY KEY, ts TEXT, region TEXT, level TEXT, provider TEXT, status TEXT, found INTEGER, candidates INTEGER, added INTEGER, duplicates INTEGER, error TEXT, task_id INTEGER);
    INSERT INTO dealerships (id, name, website, domain, state, phone, inventory_size, lead_score, score_evidence, status, saved, liked, crawl_policy, analysis, created_at, is_test)
      VALUES (1, 'Alpha Motors', 'https://alpha.example', 'alpha.example', 'VT', '802', 29, 93, '[{"reason":"Measured: busy backgrounds","kind":"plus"},{"reason":"far away","kind":"minus"}]', 'New', 0, 0, 'allowed', '{"vehicles_analyzed":8}', '2026-12-16 19:29:26', 0),
             (2, 'Beta Auto', null, 'beta.example', 'NJ', null, null, 40, '[]', 'Awaiting Permission', 1, 1, 'blocked_terms', null, '2026-12-16 19:29:26', 0),
             (3, 'Gamma Cars', null, 'gamma.example', 'OH', null, null, 70, '[]', 'Lost', 0, 0, 'unknown', null, '2026-12-16 19:29:26', 0),
             (4, 'Test Dealer', null, 'test.example', 'OH', null, null, 70, '[]', 'New', 0, 0, null, null, '2026-12-16 19:29:26', 1);
    INSERT INTO vehicles (id, dealership_id, title, photo_urls) VALUES (1, 1, '2017 Honda Civic', '["https://x/1.jpg"]'), (2, 99, 'orphan', '[]');
    INSERT INTO feedback (id, ts, dealership_id, action, reasons, snapshot) VALUES (1, '2026-12-11 18:01:34', 2, 'save', '["Cluttered parking lots"]', '{"features":["inv:40-100"]}');
    INSERT INTO photo_feedback (id, dealership_id, photo_url, action, reasons, measured, created_at) VALUES (1, 1, 'https://x/1.jpg', 'like', '[]', '{"tags":["tag:cluttered_background"]}', '2026-12-11 18:21:50');
    INSERT INTO search_history (id, ts, region, status) VALUES (1, '2026-12-16 19:29:51', 'Spokane, WA', 'empty');`);
  s.close();
  // a dealership already in AutoStudio Cloud with the same website domain: must be merged, not duplicated
  await db.query("INSERT INTO dealerships (name, domain, stage, phone) VALUES ('Alpha Motors LLC', 'alpha.example', 'saved', '555')");
});
afterAll(async () => { await db.close(); });

describe("original AutoStudio import", () => {
  it("maps stages to Discover and the pipeline", () => {
    expect(mapStage({ status: "Lost" })).toEqual({ stage: "lost", pipeline: "not_interested" });
    expect(mapStage({ saved: 1, status: "Interested" })).toEqual({ stage: "saved", pipeline: "interested" });
    expect(mapStage({ liked: -1 })).toEqual({ stage: "rejected", pipeline: null });
    expect(mapStage({ lead_score: 61 }).stage).toBe("qualified");
  });
  it("imports without duplicates, keeps existing values, verifies, and is safe to run twice", async () => {
    const r = await importLegacy(db, { dbFile: file });
    expect(r.dealerships).toEqual({ inserted: 2, merged: 1, unchanged: 0, skipped: 0 });
    expect(r.listings).toEqual({ inserted: 1, existing: 0, orphan: 1 });
    expect(r.verification.mismatches).toEqual([]);
    expect(r.verification.duplicateDomains).toBe(0);
    const alpha = (await db.query<{ name: string; phone: string; stage: string; inventory_size: number; legacy_id: number }>("SELECT * FROM dealerships WHERE domain = 'alpha.example'"))[0];
    expect(alpha).toMatchObject({ name: "Alpha Motors LLC", phone: "555", stage: "saved", inventory_size: 29, legacy_id: 1 });
    const beta = (await db.query<{ stage: string; pipeline: string; preference: number }>("SELECT * FROM dealerships WHERE legacy_id = 2"))[0];
    expect(beta).toMatchObject({ stage: "saved", pipeline: "new", preference: 1 });
    expect((await db.query("SELECT * FROM dealership_decisions WHERE reason LIKE 'original%'")).length).toBe(1);
    const again = await importLegacy(db, { dbFile: file });
    expect(again.dealerships).toEqual({ inserted: 0, merged: 0, unchanged: 3, skipped: 0 });
    expect(again.listings.inserted).toBe(0); expect(again.feedback.inserted).toBe(0); expect(again.searches.inserted).toBe(0);
    expect(Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM dealerships"))[0].n)).toBe(3);
  });

  it("Discover filters, learned preferences and prospects work on imported data", async () => {
    const all = await discoverList(db, { status: "all" });
    expect(all.total).toBe(3);
    expect((await discoverList(db, { status: "all", state: "vt" })).rows.map((r) => r.name)).toEqual(["Alpha Motors LLC"]);
    expect((await discoverList(db, { status: "all", inv: "20-39" })).total).toBe(1);
    expect((await discoverList(db, { status: "all", access: "blocked" })).rows.map((r) => r.name)).toEqual(["Beta Auto"]);
    expect((await discoverList(db, { status: "open" })).total).toBe(0);
    expect((await discoverList(db, { status: "all", sort: "match" })).liked).toContain("inv:40-100");
    expect((await prospectList(db)).map((p) => p.name)).toEqual(["Beta Auto"]);
  });
  it("sales package uses only recorded facts and labels gaps", () => {
    const pkg = salesPackage({ name: "Alpha", city: "Williston", state: "VT", phone: "802", phone_verified: false, decision_maker: null, decision_maker_title: null,
      inventory_size: 29, photo_assessment: { evidence: ["8 of 8 analysed vehicles have busy backgrounds behind the car"] }, research: null }, DEFAULT_BUSINESS, DEFAULT_PRICING, false);
    // an old automatic measurement is never stated to the dealer as an observation; only your own visual review is
    expect(pkg.script).not.toContain("8 of 8 analysed");
    expect(pkg.script).toContain("I took a look at how your cars are presented online");
    expect(pkg.script).not.toMatch(/48 hours/);
    expect(pkg.script).toContain("not verified");
    expect(pkg.warnings.join(" ")).toContain("Add your name");
    expect(quote(29, DEFAULT_PRICING).full).toBe(100 + 19 * 15);   // $15 per vehicle, up to 20 photos included
    expect(quote(null, DEFAULT_PRICING).lines[0]).toContain("unknown");
  });
});
