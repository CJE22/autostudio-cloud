import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import { combine, nearest, normalize, zeroShot, SIGLIP } from "../src/photo-engine/siglip.mjs";

const v = (...x: number[]) => Array.from(normalize(Float32Array.from(x)));
describe("SigLIP decision functions (no model needed)", () => {
  const prompts = { exterior: v(1, 0, 0), dashboard: v(0, 1, 0), cargo: v(0, 0, 1) };
  it("zero-shot picks the closest description", () => {
    const r = zeroShot(v(0.1, 0.9, 0.1), prompts);
    expect(r.type).toBe("dashboard");
    expect(r.confidence).toBeGreaterThan(0.9);
  });
  it("examples: leave-one-vehicle-out never uses the same vehicle's photos", () => {
    const ex = [{ id: "a", type: "cargo", group: "g1", emb: v(0, 0.2, 1) }, { id: "b", type: "dashboard", group: "g2", emb: v(0, 1, 0.3) }];
    expect(nearest(v(0, 0.3, 1), ex).type).toBe("cargo");
    expect(nearest(v(0, 0.3, 1), ex, { excludeGroup: "g1" }).type).toBe("dashboard");
  });
  it("disagreement between the two methods is never confident", () => {
    const c = combine({ type: "exterior", confidence: 0.99 }, { type: "cargo", confidence: 0.95 });
    expect(c.confidence).toBeLessThan(0.8);
    expect(combine({ type: "cargo", confidence: 0.9 }, { type: "cargo", confidence: 0.85 }).confidence).toBeGreaterThanOrEqual(0.8);
  });
  it("pins the model revision", () => { expect(SIGLIP.revision).toMatch(/^[0-9a-f]{40}$/); });
});

import { siglipDecision } from "../src/lib/jobs/siglip-handlers";
describe("SigLIP decision rule", () => {
  it("exterior is confident only at >= 90% with both methods agreeing and no interior word in the name", () => {
    expect(siglipDecision({ type: "exterior", confidence: 0.85, source: "both agree" }, null).confidence).toBeLessThan(0.8);
    expect(siglipDecision({ type: "exterior", confidence: 0.95, source: "both agree" }, null).confidence).toBeGreaterThanOrEqual(0.9);
    expect(siglipDecision({ type: "exterior", confidence: 0.97, source: "both agree" }, "dashboard").confidence).toBeLessThan(0.8);
  });
  it("disagreement is never confident; interior agreement can be", () => {
    expect(siglipDecision({ type: "cargo", confidence: 0.9, source: "examples (zero-shot disagrees)" }, null).confidence).toBeLessThan(0.8);
    expect(siglipDecision({ type: "cargo", confidence: 0.9, source: "both agree" }, null).confidence).toBeGreaterThanOrEqual(0.8);
  });
});
describe("mixed views", () => {
  it("a mixed view is never confident", () => {
    expect(siglipDecision({ type: "mixed", confidence: 0.97, source: "both agree" }, null).confidence).toBeLessThan(0.8);
  });
});
