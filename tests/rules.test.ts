import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { interiorRuleOptions, revertedCorrections, rules, setRuleStatus } from "@/lib/photo/rules";

let db: Db;
beforeAll(async () => { db = await openDb({ embeddedDir: ":memory:" }); await migrate(db); });
afterAll(async () => { await db.close(); });

describe("engine rule registry (AutoLearn version tracking)", () => {
  it("every correction is listed with its version and status", async () => {
    const r = await rules(db);
    expect(r.find((x) => x.rule === "interiorDarkArea")).toMatchObject({ introduced_in: "v1.5", status: "validated" });
    expect(r.find((x) => x.rule === "removalAudit")?.status).toBe("proposed");
  });
  it("reverting a rule turns it off for later results and is recorded; restoring turns it back on", async () => {
    await setRuleStatus(db, "irregularHoles", "reverted", "test");
    expect(await revertedCorrections(db)).toEqual({ irregularHoles: false, removalAudit: "shadow" });
    await setRuleStatus(db, "interiorDarkArea", "reverted", "test");
    expect(await interiorRuleOptions(db)).toEqual({ dark: { median: -1, darkShare: 2 } });
    await setRuleStatus(db, "irregularHoles", "active", "restored");
    await setRuleStatus(db, "interiorDarkArea", "validated", "restored");
    expect(await revertedCorrections(db)).toEqual({ removalAudit: "shadow" });
    const h = await db.query<{ status: string }>("SELECT status FROM engine_rule_history WHERE rule = 'irregularHoles' ORDER BY id");
    expect(h.map((x) => x.status)).toEqual(["reverted", "active"]);
  });
});
