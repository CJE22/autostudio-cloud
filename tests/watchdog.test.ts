import { describe, expect, it } from "vitest";
import { fallbackReason, parallelError, LIMITS } from "@/lib/jobs/watchdog";

const ok = { rssMb: 800, freeMemPct: 40, lagP99Ms: 30, lagStrikes: 0, renderErrors: [] as string[], duplicates: [] as string[] };
describe("parallel rendering falls back to sequential", () => {
  it("stays parallel while everything is normal", () => expect(fallbackReason(ok)).toBeNull());
  it("duplicates, render errors, memory and lost responsiveness each switch it off", () => {
    expect(fallbackReason({ ...ok, duplicates: ["p3b-hero:abc"] })).toMatch(/duplicate/);
    expect(fallbackReason({ ...ok, renderErrors: ["Photoroom answered status 500"] })).toMatch(/failed/);
    expect(fallbackReason({ ...ok, rssMb: LIMITS.rssMb + 1 })).toMatch(/memory/);
    expect(fallbackReason({ ...ok, freeMemPct: 3 })).toMatch(/memory free/);
    expect(fallbackReason({ ...ok, lagP99Ms: 2600, lagStrikes: LIMITS.lagStrikes })).toMatch(/responding/);
  });
  it("only call problems count as parallel errors, not the safeguards' own refusals", () => {
    expect(parallelError("Paid render x: Photoroom answered status 502. Not retried.")).toBe(true);
    expect(parallelError("Paid render x: this photo already ran on paid credits (never sent twice). Not retried.")).toBe(true);
    expect(parallelError("Not sent: unsuitable original: cut off")).toBe(false);
    expect(parallelError("Paid render x: no credit allowance is set for 3b. Not retried.")).toBe(false);
  });
});
