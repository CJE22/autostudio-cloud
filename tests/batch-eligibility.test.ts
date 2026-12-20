import { describe, expect, it } from "vitest";
import { batchEligible, type PhotoRow } from "../src/lib/photo/policy";

const P = (o: Partial<PhotoRow & { shot_type: string | null; shot_type_source: string | null }>) =>
  ({ id: "x", original_name: "x.jpg", original_path: "x", authorization_basis: "test_image", client_id: null, status: "ready", screening: null, triage: null,
    shot_type: "exterior", shot_type_source: "manual", ...o }) as PhotoRow & { shot_type: string | null; shot_type_source: string | null };
const OK = { ok: true }, NO = { ok: false, reason: "no permission" };

describe("batch eligibility, every batch type (regression for the inverted condition)", () => {
  for (const kind of ["exterior", "interior", "reflection"] as const) {
    const good = kind === "exterior" ? P({}) : P({ shot_type: "dashboard" });
    it(`${kind}: an eligible photo is accepted`, () => expect(batchEligible(kind, good, OK, true).ok).toBe(true));
    it(`${kind}: a photo not authorized for outside services is never submitted`, () => expect(batchEligible(kind, good, NO, true).ok).toBe(false));
    it(`${kind}: a photo the triage says needs no editing is skipped`, () => {
      for (const decision of ["background_ok", "no_external_background", "retake"]) expect(batchEligible(kind, { ...good, triage: { decision } }, OK, true).ok).toBe(false);
    });
    it(`${kind}: an unsuitable original (retake) is skipped`, () => expect(batchEligible(kind, { ...good, screening: { verdict: "retake" } }, OK, true).ok).toBe(false));
    it(`${kind}: an unconfirmed type is protected`, () => expect(batchEligible(kind, good, OK, false).ok).toBe(false));
  }
  it("interior photos never enter an exterior batch (any interior type, even confirmed)", () => {
    for (const t of ["dashboard", "seats_front", "seats_rear", "door_panel", "cargo", "sunroof", "steering_console", "interior_other", "instrument_cluster", "detail"])
      expect(batchEligible("exterior", P({ shot_type: t }), OK, true).ok).toBe(false);
  });
  it("exterior photos never enter an interior batch; close-ups are never sent", () => {
    expect(batchEligible("interior", P({ shot_type: "exterior" }), OK, true).ok).toBe(false);
    for (const t of ["instrument_cluster", "infotainment", "engine", "detail"]) expect(batchEligible("interior", P({ shot_type: t }), OK, true).ok).toBe(false);
  });
  it("a mixed view enters the exterior process only when confirmed by a person, never the interior one", () => {
    expect(batchEligible("exterior", P({ shot_type: "mixed", shot_type_source: "manual" }), OK, true).ok).toBe(true);
    expect(batchEligible("exterior", P({ shot_type: "mixed", shot_type_source: "auto" }), OK, true).ok).toBe(false);
    expect(batchEligible("interior", P({ shot_type: "mixed" }), OK, true).ok).toBe(false);
  });
});
