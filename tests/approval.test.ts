import { describe, expect, it } from "vitest";
import { approvalBlockers } from "../src/lib/photo/approval";

describe("approval gate", () => {
  it("a known missing component: the checkbox alone never clears it; a new outline AND confirmation are needed", () => {
    expect(approvalBlockers({ flaws: [], checks: {}, missing: [{ component: "antenna", rebuilt: false }], confirmed: true }).length).toBe(1);
    expect(approvalBlockers({ flaws: [], checks: {}, missing: [{ component: "antenna", rebuilt: true }], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: [], checks: {}, missing: [{ component: "antenna", rebuilt: true }], confirmed: true })).toEqual([]);
  });
  it("marking a missing part or an altered vehicle contradicts 'acceptable'", () => {
    expect(approvalBlockers({ flaws: ["missing_part"], checks: {}, missing: [] as { component: string; rebuilt: boolean }[], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: ["vehicle_altered"], checks: {}, missing: [] as { component: string; rebuilt: boolean }[], confirmed: false }).length).toBe(1);
  });
  it("critical automatic findings block; passing checks alone never approve", () => {
    expect(approvalBlockers({ flaws: [], checks: { verdict: "failed_preservation" }, missing: [] as { component: string; rebuilt: boolean }[], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: [], checks: { flags: [{ code: "outline_misaligned", severity: "critical" }] }, missing: [] as { component: string; rebuilt: boolean }[], confirmed: false }).length).toBe(1);
    expect(approvalBlockers({ flaws: [], checks: { verdict: "needs_review" }, missing: [] as { component: string; rebuilt: boolean }[], confirmed: false })).toEqual([]);
  });
  it("a damaged original blocks approval", () => {
    expect(approvalBlockers({ flaws: [], checks: {}, missing: [], confirmed: false, damaged: "Corrupt JPEG data" }).length).toBe(1);
  });
});
