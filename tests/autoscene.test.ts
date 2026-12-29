// AutoScene: one environment per gallery, chosen so that it suits every usable photo, or the gallery is flagged.
import { describe, expect, it } from "vitest";
import { chooseForGallery, SCENE_CARDS, scenePrompt } from "@/lib/photo/autoscene";

const r = (collection: string, variant: string, score: number, against: string[] = []) => ({ collection, variant, score, against });
const indoorSpot = [r("showroom", "spotlight-grid", 5), r("gray-studio", "mid", -1, ["point lights"]), r("charcoal", "neutral", 1), r("landscape", "park-road", -2, ["indoor photo"])];
describe("AutoScene", () => {
  it("chooses the environment whose WORST match across the gallery is best", () => {
    const c = chooseForGallery([
      { photoId: "a", usable: true, place: "indoor", weather: null, ranked: indoorSpot },
      { photoId: "b", usable: true, place: "indoor", weather: null, ranked: [r("showroom", "spotlight-grid", 2), r("gray-studio", "mid", 3), r("charcoal", "neutral", 1), r("landscape", "park-road", -3)] },
    ]);
    expect(`${c.collection}/${c.variant}`).toBe("showroom/spotlight-grid");
    expect(c.minScore).toBe(2); expect(c.flagged).toEqual([]);
  });
  it("excludes unsuitable photos and never chooses a poor match for any usable one", () => {
    const c = chooseForGallery([
      { photoId: "a", usable: true, place: "indoor", weather: null, ranked: [r("showroom", "spotlight-grid", -3, ["green reflection"]), r("charcoal", "neutral", 2)] },
      { photoId: "b", usable: false, why: "table in front", place: "indoor", weather: null, ranked: [] },
    ]);
    expect(c.collection).toBe("charcoal"); expect(c.excluded).toEqual([{ photoId: "b", why: "table in front" }]);
  });
  it("flags a gallery that mixes indoor and outdoor originals, or has no compatible environment", () => {
    const mixed = chooseForGallery([
      { photoId: "a", usable: true, place: "indoor", weather: null, ranked: indoorSpot },
      { photoId: "b", usable: true, place: "outdoor", weather: "sun", ranked: [r("showroom", "spotlight-grid", -2), r("landscape", "park-road", 4)] },
    ]);
    expect(mixed.flagged.join(" ")).toMatch(/mixes indoor and outdoor/);
    const none = chooseForGallery([{ photoId: "a", usable: true, place: "indoor", weather: null, ranked: [r("showroom", "spotlight-grid", -2), r("charcoal", "neutral", -3)] }]);
    expect(none.flagged).toContain("no environment suits every usable photo");
  });
  it("outdoor galleries need one readable weather, otherwise a person chooses", () => {
    const c = chooseForGallery([
      { photoId: "a", usable: true, place: "outdoor", weather: "sun", ranked: [r("landscape", "park-road", 4)] },
      { photoId: "b", usable: true, place: "outdoor", weather: null, ranked: [r("landscape", "park-road", 3)] },
    ]);
    expect(c.weather).toBe("sun"); expect(c.flagged.join(" ")).toMatch(/weather by eye/);
  });
  it("the scene prompt names the floor, walls, lighting and colours exactly", () => {
    const p = scenePrompt("showroom", "spotlight-grid");
    expect(p).toMatch(/cool light-gray polished marble/); expect(p).toMatch(/frosted glass/); expect(p).toMatch(/no other vehicles/);
    expect(Object.keys(SCENE_CARDS).length).toBeGreaterThanOrEqual(8);
  });
});
