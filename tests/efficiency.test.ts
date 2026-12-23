import { afterAll, beforeAll, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { ASSUME, efficiency } from "@/lib/efficiency";

let db: Db;
beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); });
it("shows nothing as measured without results, labels assumptions, and does not assume every photo needs a call", async () => {
  const e = await efficiency(db);
  expect(e.labor.acceptable.value).toBeNull(); expect(e.paidCalls).toBe(0);
  expect(e.pricingTest.callsPerVehicle).toBeCloseTo(20 * (ASSUME.exteriorShare + 2 * ASSUME.interiorShare));
  expect(e.pricingTest.callsPerVehicle).toBeLessThan(20);
  expect(e.pricingTest.breakEvenVehicles).toBe(7);
  expect(e.pricingTest.basis.join(" ")).toMatch(/assumed/);
});
