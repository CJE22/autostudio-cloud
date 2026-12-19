import { describe, expect, it } from "vitest";
import { approvalBlockers } from "../src/lib/photo/approval";

describe("approval gate", () => {
  it("a known missing component blocks approval until confirmed present for this result", () => {
    expect(approvalBlockers({ flaws: [], checks: {}, missing: ["antenna"], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: [], checks: {}, missing: ["antenna"], confirmed: true })).toEqual([]);
  });
  it("marking a missing part or an altered vehicle contradicts 'acceptable'", () => {
    expect(approvalBlockers({ flaws: ["missing_part"], checks: {}, missing: [], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: ["vehicle_altered"], checks: {}, missing: [], confirmed: false }).length).toBe(1);
  });
  it("critical automatic findings block; passing checks alone never approve", () => {
    expect(approvalBlockers({ flaws: [], checks: { verdict: "failed_preservation" }, missing: [], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: [], checks: { flags: [{ code: "outline_misaligned", severity: "critical" }] }, missing: [], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: [], checks: { verdict: "needs_review" }, missing: [], confirmed: false })).toEqual([]);
  });
});
