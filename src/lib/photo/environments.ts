// AutoStudio's six signature environments (approved reference: 26 Dec 2026). Each is a fixed, reusable template:
// the same environment for every vehicle and angle, never generated per photo. A vehicle is cut out by Photoroom once
// (one call) and placed into all six here, locally ($0). The vehicle pixels and Photoroom's shadow are never changed.
//  - Studios (classic gray, premium white, luxury charcoal) are drawn locally from the template.
//  - Showroom, outdoor lot and landscape use one empty scene image each ("plate"), generated once by Photoroom with
//    your approval and reused for every vehicle.
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { storageRoot } from "@/lib/photo/storage";

export interface Environment {
  key: string; name: string; desc: string; kind: "studio" | "plate";
  /** where the floor meets the wall / the horizon, as a share of the vehicle's height above the ground line */
  horizon: number;
  /** faint floor reflection under the vehicle (0 = none) */
  reflection: number;
  /** interior photos: the rendered studio shown through the windows */
  interiorStudio: string;
  prompt?: string; seed?: number;
  /** plates: the horizon line in the plate image (0 top .. 1 bottom), set after looking at the generated plate */
  plateHorizon?: number;
}

export const ENVIRONMENTS: Environment[] = [
  { key: "env:classic-gray", name: "Classic Gray Studio", desc: "Neutral, professional studio for any vehicle.", kind: "studio", horizon: 0.55, reflection: 0.08, interiorStudio: "soft-gray-booth" },
  { key: "env:premium-white", name: "Premium White Booth", desc: "Bright, clean booth with a curved wall and turntable.", kind: "studio", horizon: 0.62, reflection: 0.06, interiorStudio: "bright-white-studio" },
  { key: "env:luxury-charcoal", name: "Luxury Charcoal", desc: "Sophisticated dark studio for luxury and performance.", kind: "studio", horizon: 0.55, reflection: 0.12, interiorStudio: "charcoal-studio" },
  { key: "env:showroom", name: "Traditional Showroom", desc: "Realistic dealership showroom with clean finishes.", kind: "plate", horizon: 0.55, reflection: 0.07, interiorStudio: "soft-gray-booth", plateHorizon: 0.5, seed: 26122601,
    prompt: "empty modern car dealership showroom interior, no cars, no people, floor-to-ceiling windows on the left with green trees outside, warm vertical wood slat accent wall on the right, tall potted plant, glossy light beige porcelain floor tiles, white ceiling with recessed lights, bright natural daylight, wide open floor space in the center, eye-level photograph from about one meter high, straight horizon, realistic architectural photography" },
  { key: "env:outdoor-lot", name: "Professional Outdoor Lot", desc: "Clean outdoor dealership lot with a modern facade.", kind: "plate", horizon: 0.55, reflection: 0, interiorStudio: "soft-gray-booth", plateHorizon: 0.5, seed: 26122602,
    prompt: "empty clean dark asphalt parking area in front of a modern car dealership building, no cars, no people, light grey metal panel facade with large dark glass windows, a plain blank sign band above the entrance with no text, clear blue sky with a few soft clouds, bright daylight, wide open asphalt in the foreground, eye-level photograph from about one meter high, straight horizon, realistic architectural photography" },
  { key: "env:landscape", name: "Natural Landscape", desc: "Outdoor setting with greenery for an approachable look.", kind: "plate", horizon: 0.55, reflection: 0, interiorStudio: "soft-gray-booth", plateHorizon: 0.5, seed: 26122603,
    prompt: "empty light grey paved driveway area in a park setting, no cars, no people, lush green deciduous trees and trimmed shrubs behind, a low natural stone wall at the back, blue summer sky, soft natural daylight, wide open pavement in the foreground, eye-level photograph from about one meter high, straight horizon, realistic landscape photography" },
];
export const ENV = Object.fromEntries(ENVIRONMENTS.map((e) => [e.key, e])) as Record<string, Environment>;
export const isEnvironment = (k: string | null | undefined): k is string => !!k && k in ENV;

export function platePath(key: string) { return path.join(storageRoot(), "environments", `${key.slice(4)}.png`); }
export const plateReady = (key: string) => ENV[key]?.kind === "studio" || fs.existsSync(platePath(key));

export interface EnvState { validated: Record<string, string>; plateHorizon: Record<string, number> }
export async function envState(db: Db): Promise<EnvState> {
  const v = (await db.query<{ value: Partial<EnvState> }>("SELECT value FROM app_settings WHERE key = 'environments'"))[0]?.value ?? {};
  return { validated: v.validated ?? {}, plateHorizon: v.plateHorizon ?? {} };
}
export async function saveEnvState(db: Db, s: EnvState) {
  await db.query("INSERT INTO app_settings (key, value) VALUES ('environments', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()", [JSON.stringify(s)]);
}
