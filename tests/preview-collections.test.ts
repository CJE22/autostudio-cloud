import { describe, expect, it } from "vitest";
import { recommendPreview, scenePrompt, sceneSeed, previewFor, PREVIEW_COLLECTIONS, LIGHT } from "@/lib/photo/autoscene";
import { conceptPrompt2, findConcept } from "@/lib/photo/concepts";

const S = (o: Partial<{ bgLuma: number; darkShare: number; panels: number; brightShare: number; spots: number; tubes: number }>) =>
  ({ bgLuma: 0.5, darkShare: 0.1, tubes: 0, spots: 5, panels: 0, brightShare: 0.001, ...o });

describe("preview collections", () => {
  it("renders the exact tested concept wording and seed", () => {
    for (const p of PREVIEW_COLLECTIONS) {
      const c = findConcept(p.concept)!;
      for (const l of Object.keys(LIGHT) as (keyof typeof LIGHT)[])
        expect(scenePrompt(p.collection, p.variant, null, l)).toBe(conceptPrompt2(c, LIGHT[l]));
      expect(sceneSeed(p.collection, p.variant)).toBe(c.seed);
      expect(previewFor(p.collection, p.variant)?.key).toBe(p.key);
    }
    expect(previewFor("showroom", "daylight-grid")).toBeNull();
  });
  it("recommends from the originals' light (measured values of the round 2-4 cars)", () => {
    // Volvo XC40, underground car park
    expect(recommendPreview([{ place: "indoor", surroundings: S({ bgLuma: 0.195, darkShare: 0.514 }), pattern: "soft, diffuse light" },
      { place: "indoor", surroundings: S({ bgLuma: 0.212, darkShare: 0.462 }), pattern: null }])).toMatchObject({ key: "graphite", light: "dim" });
    // Toyota Innova, bright daylight showroom
    expect(recommendPreview([{ place: "indoor", surroundings: S({ bgLuma: 0.567, panels: 3, brightShare: 0.05 }), pattern: null },
      { place: "indoor", surroundings: S({ bgLuma: 0.439, darkShare: 0.218, panels: 2, brightShare: 0.0586 }), pattern: null }])).toMatchObject({ key: "daylight", light: "bright" });
    // KGM Musso outdoors (one photo misread as indoor): a tie goes to the daylight-outdoors reading
    expect(recommendPreview([{ place: "indoor", surroundings: S({ bgLuma: 0.502 }), pattern: "soft, diffuse light" },
      { place: "outdoor", surroundings: S({ bgLuma: 0.488 }), pattern: "soft, diffuse light" }])).toMatchObject({ key: "loft", light: "outdoor" });
    // Honda City, mall spotlights, no surroundings measured
    expect(recommendPreview([{ place: "indoor", surroundings: null, pattern: "many small point lights" }])).toMatchObject({ key: "daylight", light: "mall" });
  });
});

describe("background check diagnosis: finds that fill a whole search tile", async () => {
  // @ts-expect-error plain JS module
  const { fillsTile, tileGrid } = await import("@/photo-engine/detect.mjs");
  const g = tileGrid(1600, 1200, 6, 4);
  it("marks the round 2-4 false finds and none of the real ones (boxes measured on the actual results)", () => {
    for (const [b, t] of [[[1263, 831, 1600, 1200], 24], [[1263, 277, 1600, 646], 12], [[1010, 0, 1347, 369], 5], [[758, 0, 1095, 369], 4]] as const) expect(fillsTile(b, g[t], t)).toBe(true);
    for (const [b, t] of [[[1584, 564, 1600, 913], 18], [[1491, 393, 1528, 499], 12], [[1513, 462, 1600, 537], 12], [[1444, 472, 1472, 496], 12]] as const) expect(fillsTile(b, g[t], t)).toBe(false);
    expect(fillsTile([0, 0, 1600, 1200], g[0], 0)).toBe(false);          // the whole-picture pass is never a fragment
  });
});
