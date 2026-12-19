import { describe, expect, it } from "vitest";
import { triage } from "../src/lib/photo/triage";

const base = { shotType: "exterior", typeSettled: true, closeUp: false };
describe("inventory triage", () => {
  it("unconfirmed type always goes to a person", () => expect(triage({ ...base, typeSettled: false }).decision).toBe("manual_review"));
  it("unsuitable originals need a new photo", () => expect(triage({ ...base, screening: { verdict: "retake" } }).decision).toBe("retake"));
  it("close-ups are never edited", () => expect(triage({ ...base, shotType: "instrument_cluster", closeUp: true }).decision).toBe("no_external_background"));
  it("interior without outlines cannot be judged", () => expect(triage({ ...base, shotType: "dashboard" }).decision).toBe("manual_review"));
  it("interior with nothing outside stays unchanged", () => expect(triage({ ...base, shotType: "seats_rear", interior: { verdict: "unchanged", outsideShare: 0 } }).decision).toBe("no_external_background"));
  it("studio-like surroundings are left alone; a dealer lot is not", () => {
    expect(triage({ ...base, consistentEnvironment: false, border: { sd: 9, sat: 0.04, edges: 0.01, mean: 190 } }).decision).toBe("background_ok");
    // a good studio background is still replaced when one consistent environment is requested (the default)
    expect(triage({ ...base, border: { sd: 9, sat: 0.04, edges: 0.01, mean: 190 } }).decision).toBe("replace_background");
    expect(triage({ ...base, border: { sd: 48, sat: 0.2, edges: 0.15, mean: 140 } }).decision).toBe("replace_background");
  });
});
import { vehicleDescription } from "../src/lib/photo/describe";
describe("primary vehicle description", () => {
  it("uses colour and body type from tags", () => expect(vehicleDescription(["dealer lot", "sedan", "blue"], "x.jpg")).toBe("blue sedan"));
  it("falls back to the file name", () => expect(vehicleDescription([], "2022 Toyota Tundra in Celestial Silver Metallic.jpg")).toBe("silver car"));
});
