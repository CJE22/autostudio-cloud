import { describe, expect, it } from "vitest";
import { suggestFrom } from "@/lib/photo/suggest";

describe("AutoLearn suggestions", () => {
  it("needs at least 3 reviews", () => { expect(suggestFrom({ floating: 2 }, 2, {})).toEqual([]); });
  it("floating -> one step firmer shadow; cut off -> a little more margin", () => {
    const s = suggestFrom({ floating: 3, cut_off: 2 }, 6, { shadow: { default: "soft_studio" }, framing: { fill: 0.86 } });
    expect(s[0].change).toBe("Shadow: soft_studio → medium_studio");
    expect(s[1].params).toEqual({ framing: { fill: 0.83 } });
  });
  it("ignores rare flaws (under 25% of reviews)", () => { expect(suggestFrom({ floating: 1 }, 10, { shadow: { default: "soft_light" } })).toEqual([]); });
});

import { compareFindings } from "@/lib/photo/suggest";
describe("draft vs base on the same photos", () => {
  it("lists findings that only the draft has (new problems) and those it removed", () => {
    const d = new Map([["p1", new Set(["halo"])], ["p2", new Set(["floating"])], ["p3", new Set(["x"])]]);
    const b = new Map([["p1", new Set(["halo", "ground_left"])], ["p2", new Set<string>()]]);
    const r = compareFindings(d, b);
    expect(r).toEqual({ photos: 2, added: { floating: 1 }, fixed: { ground_left: 1 } });
  });
});

import { isHoldout } from "@/lib/photo/profiles";
describe("holdout split", () => {
  it("is fixed per photo and about 30% of photos", () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const share = ids.filter(isHoldout).length / ids.length;
    expect(share).toBeGreaterThan(0.25); expect(share).toBeLessThan(0.35);
    expect(isHoldout(ids[7])).toBe(isHoldout(ids[7]));
  });
});
