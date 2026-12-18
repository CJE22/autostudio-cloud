import { describe, expect, it } from "vitest";
import { checkGallery } from "@/lib/photo/gallery";
import { nextUtcDay } from "@/lib/spend";

const m = (o: Partial<{ width: number; height: number; ground: number; horizon: number; left: number; right: number; top: number }> = {}) =>
  ({ width: 0.86, height: 0.5, ground: 0.86, horizon: 0.4, left: 0.07, right: 0.07, top: 0.3, ...o });

describe("gallery consistency", () => {
  it("a consistent set passes", () => {
    const c = checkGallery([{ m: m(), studio: "a", shadowStyle: "s", angle: "front" }, { m: m({ height: 0.35 }), studio: "a", shadowStyle: "s", angle: "side" }]);
    expect(c.map((x) => x.code)).toEqual(["consistent"]);
  });
  it("flags a moving floor line, mixed studios and a tight margin", () => {
    const c = checkGallery([{ m: m(), studio: "a", shadowStyle: "s", angle: "front" }, { m: m({ ground: 0.95, left: 0.01 }), studio: "b", shadowStyle: "s", angle: "rear" }]);
    expect(c.map((x) => x.code)).toEqual(expect.arrayContaining(["mixed_studios", "ground_varies", "tight_margin"]));
  });
});

describe("free allowance", () => {
  it("waits until just after the next UTC midnight", () => {
    expect(nextUtcDay(new Date("2026-12-18T07:30:00Z")).toISOString()).toBe("2026-12-19T00:05:00.000Z");
  });
});
