import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { HANDLERS } from "@/lib/jobs/handlers";
import { claim } from "@/lib/jobs/queue";
import { holdLease, jobAuthorized, queueCheck, setResearch } from "@/lib/research/control";
import { researchSettings, researchTick } from "@/lib/research";

let db: Db; let dealer: string; let testDealer: string;
const calls: string[] = [];
const spyFetch = (async (u: string) => { calls.push(String(u)); return new Response("", { status: 404 }); }) as unknown as typeof fetch;
async function runQueued() {
  let n = 0;
  for (let job = await claim(db, "w1"); job; job = await claim(db, "w1")) {
    const r = await HANDLERS[job.kind]({ db, job, fetch: spyFetch });
    await db.query("UPDATE jobs SET status = 'succeeded', result = $2 WHERE id = $1", [job.id, JSON.stringify(r ?? null)]); n++;
  }
  return n;
}
beforeAll(async () => {
  db = await openDb({ embeddedDir: ":memory:" }); await migrate(db);
  dealer = (await db.query<{ id: string }>("INSERT INTO dealerships (name, domain, website, stage) VALUES ('Lot', 'lot.test', 'https://lot.test', 'qualified') RETURNING id"))[0].id;
  testDealer = (await db.query<{ id: string }>("INSERT INTO dealerships (name, domain, website, stage, is_test) VALUES ('TEST', 'test.example', 'https://example.com', 'discovered', true) RETURNING id"))[0].id;
});
beforeEach(async () => { calls.length = 0; await db.query("DELETE FROM jobs"); await db.query("DELETE FROM app_settings WHERE key IN ('research', 'research_scheduler')"); });
afterAll(async () => { await db.close(); });

describe("website research safeguards", () => {
  it("off by default: nothing can be queued and nothing is requested", async () => {
    expect(await queueCheck(db, dealer)).toBe("off");
    await researchTick(db, "w1");
    expect(await runQueued()).toBe(0); expect(calls).toEqual([]);
  });
  it("switching off cancels queued jobs and the handler refuses anything left", async () => {
    await setResearch(db, { website_checks: true });
    expect(await queueCheck(db, dealer)).toBe("queued");
    await setResearch(db, { website_checks: false });
    expect((await db.query("SELECT 1 FROM jobs WHERE status = 'queued'")).length).toBe(0);
    // even a job slipped in by hand (e.g. by an older version of the app) is refused
    await db.query("INSERT INTO jobs (kind, payload) VALUES ('research.check_site', $1)", [JSON.stringify({ id: dealer })]);
    await runQueued(); expect(calls).toEqual([]);
  });
  it("jobs queued under an earlier authorization never run (outdated settings)", async () => {
    await setResearch(db, { website_checks: true });
    await queueCheck(db, dealer);
    await setResearch(db, { website_checks: false }); await setResearch(db, { website_checks: true });   // new generation
    await db.query("UPDATE jobs SET status = 'queued' WHERE kind = 'research.check_site'");               // resurrect the old job
    const job = (await db.query<{ payload: Record<string, unknown> }>("SELECT payload FROM jobs LIMIT 1"))[0];
    expect(await jobAuthorized(db, "research.check_site", job.payload)).toMatch(/earlier authorization/);
    await runQueued(); expect(calls).toEqual([]);
    expect(await jobAuthorized(db, "research.check_site", { id: dealer })).toMatch(/earlier authorization/);   // no generation at all
  });
  it("test records and refused websites are never contacted", async () => {
    await setResearch(db, { website_checks: true });
    expect(await queueCheck(db, testDealer)).toBe("test");
    const s = await researchSettings(db);
    expect(await jobAuthorized(db, "research.check_site", { id: testDealer, gen: s.generation })).toMatch(/test record/);
    await db.query("UPDATE dealerships SET access_status = 'blocked_terms' WHERE id = $1", [dealer]);
    expect(await jobAuthorized(db, "research.check_site", { id: dealer, gen: s.generation })).toMatch(/refused/);
    await db.query("UPDATE dealerships SET access_status = NULL WHERE id = $1", [dealer]);
  });
  it("only one scheduler: a second worker cannot queue while the lease is held", async () => {
    expect(await holdLease(db, "A")).toBe(true);
    expect(await holdLease(db, "B")).toBe(false);
    expect(await holdLease(db, "A")).toBe(true);
    expect(await holdLease(db, "B", Date.now() + 11 * 60_000)).toBe(true);   // A stopped renewing: B takes over
    await setResearch(db, { website_checks: true, verify_plan: true, sites_per_day: 10 });
    await db.query("DELETE FROM app_settings WHERE key = 'research_scheduler'");
    const a = await researchTick(db, "A"), b = await researchTick(db, "B");
    expect(a.lease).toBe(true); expect(b.lease).toBe(false); expect(b.sites).toBe(0);
    expect(a.sites).toBe(1);   // the test dealership is skipped
  });
  it("recently verified dealerships are reused, not fetched again", async () => {
    await setResearch(db, { website_checks: true });
    await db.query("INSERT INTO research_checks (dealership_id, policy) VALUES ($1, 'allowed')", [dealer]);
    expect(await queueCheck(db, dealer)).toBe("recent");
    expect(await queueCheck(db, dealer, { force: true })).toBe("queued");
    await db.query("DELETE FROM research_checks");
  });
});
