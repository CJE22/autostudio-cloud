import { describe, expect, it } from "vitest";
import { routeFor } from "@/lib/photo/routes";

const m = { typeSource: "manual" };
describe("processing routes", () => {
  it("never processes an unconfirmed type", () => {
    expect(routeFor({ shotType: "exterior", typeSource: "auto" }).id).toBe("type_unconfirmed");
    expect(routeFor({ shotType: null, typeSource: null }).id).toBe("type_unconfirmed");
  });
  it("unsuitable, damaged or obstructed originals are never edited", () => {
    expect(routeFor({ shotType: "exterior", ...m, screening: "retake" }).id).toBe("unsuitable");
    expect(routeFor({ shotType: "dashboard", ...m, damaged: true }).id).toBe("unsuitable");
    expect(routeFor({ shotType: "exterior", ...m, missingParts: 1 }).id).toBe("unsuitable");
  });
  it("close-ups and interiors without scenery are returned unchanged", () => {
    expect(routeFor({ shotType: "instrument_cluster", ...m }).id).toBe("closeup_no_change");
    expect(routeFor({ shotType: "detail", ...m }).id).toBe("closeup_no_change");
    expect(routeFor({ shotType: "door_panel", ...m, triage: "no_external_background" }).id).toBe("interior_no_scenery");
  });
  it("interiors with scenery, mixed views and crowded exteriors always need a person", () => {
    expect(routeFor({ shotType: "dashboard", ...m, triage: "replace_background" }).id).toBe("interior_window");
    expect(routeFor({ shotType: "mixed", ...m }).id).toBe("mixed_opening");
    const c = routeFor({ shotType: "exterior", ...m, flags: ["second_vehicle"] });
    expect(c.id).toBe("exterior_crowded");
    expect(routeFor({ shotType: "exterior", ...m, outlineCheck: ["independent_extra_area"] }).id).toBe("exterior_crowded");
    for (const r of [c, routeFor({ shotType: "exterior", ...m, outlineCheck: [] })]) expect(r.autoApprovable).toBe(false);
  });
  it("cropped exteriors and standard exteriors", () => {
    expect(routeFor({ shotType: "exterior", ...m, flags: ["vehicle_cut_off"], outlineCheck: [] }).id).toBe("exterior_detail");
    const s = routeFor({ shotType: "exterior", ...m, flags: ["glass_review"], outlineCheck: [] });
    expect(s.id).toBe("exterior_standard");
    expect(routeFor({ shotType: "exterior", ...m }).review).toContain("independent outline check not run yet");
  });
});
