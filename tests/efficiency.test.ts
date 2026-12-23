import { afterAll, beforeAll, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { ASSUME, efficiency } from "@/lib/efficiency";

let db: Db;
beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); });
it("shows nothing as measured without enough results, and labels the estimate's assumptions", async () => {
  const e = await efficiency(db);
  expect(e.processing.measured).toBe(false); expect(e.acceptable.value).toBeNull();
  expect(e.estimate.perVehicle).toBeCloseTo(ASSUME.photosPerVehicle * ASSUME.callsPerPhoto * ASSUME.pricePerCall);
  expect(e.estimate.basis.join(" ")).toMatch(/assumed/);
});
