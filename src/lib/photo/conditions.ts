// Photography conditions of an original photo, measured locally (no paid API, nothing leaves the computer).
//
// What was measured (28 Dec 2026, 47 hand-labelled library photos):
//  - indoor vs outdoor: SigLIP zero-shot with the SCENE prompts was right on 47 of 47 (the old measurements: 43 of 47).
//  - sun vs overcast: no reflection, shadow or glint measure separated them (all near chance). The vehicle's own
//    reflections mix sky, buildings and chrome, and many lot photos are taken in hazy or partly sunny light, so even a
//    person's label is uncertain. Two scene measures did carry signal: how saturated the background is, and how much
//    of the upper background is flat grey/white sky. Used cautiously (deciding only when both agree, otherwise
//    "uncertain"), they decided 12 of 17 outdoor photos and were right on 11; the thresholds were set on those same
//    17 photos, so this is not yet a validated accuracy. "Uncertain" never picks a weather: you choose by eye.
// The implementation lives in the photo engine (plain JavaScript, also used by the compatibility analysis).
// @ts-expect-error plain JS module
import { measureOutdoorLight as m, outdoorLight as o } from "@/photo-engine/outdoor-light.mjs";

export type OutdoorLight = { light: "sun" | "overcast" | "uncertain"; reason: string; bgSaturation: number; greySky: number };
export const outdoorLight = o as (bgSaturation: number, greySky: number) => OutdoorLight;
export const measureOutdoorLight = m as (file: string, maskFile: string | null) => Promise<OutdoorLight>;
