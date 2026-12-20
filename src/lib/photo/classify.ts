// Automatic photo-type suggestion (local, $0, no AI service, nothing leaves the computer).
//
// Two sources, strongest first:
//  1. the file name (dealers and cameras often name photos "dash", "rear seats", "engine", "trunk", "odometer"...);
//  2. simple image measurements (brightness by band, edges, dark share, saturation): a coarse split between
//     exterior, cabin and close-up photos.
// The suggestion carries a confidence. Below CONFIDENT, nothing is processed until you confirm the type on the photo
// page (or in bulk on the vehicle set page): a wrong type could send an interior through the exterior process.
import type { Db } from "@/lib/db";

export const SHOT_TYPES = ["exterior", "mixed", "dashboard", "seats_front", "seats_rear", "steering_console", "instrument_cluster", "infotainment",
  "door_panel", "cargo", "sunroof", "engine", "detail", "interior_other"] as const;
export type ShotType = (typeof SHOT_TYPES)[number];
export const SHOT_LABELS: Record<ShotType, string> = {
  exterior: "Exterior", mixed: "Mixed view (door, tailgate or hood open)", dashboard: "Dashboard / cockpit", seats_front: "Front seats", seats_rear: "Rear seats",
  steering_console: "Steering wheel / centre console", instrument_cluster: "Instrument cluster / odometer", infotainment: "Infotainment screen",
  door_panel: "Door panel", cargo: "Trunk / cargo area", sunroof: "Sunroof", engine: "Engine compartment",
  detail: "Feature / condition close-up", interior_other: "Other interior",
};
/** Close-ups are never edited by the interior process (same list as the engine's CLOSE_UP_TYPES). */
export const CLOSE_UPS: readonly string[] = ["instrument_cluster", "infotainment", "engine", "detail"];
/** At or above this confidence a suggestion is used without confirmation. */
export const CONFIDENT = 0.8;

export type Features = { top: number; mid: number; bottom: number; center: number; border: number; edges: number; dark: number; bright: number; sat: number };
export type Suggestion = { type: ShotType; confidence: number; reason: string };

// order matters: the more specific words first ("rear seat" before "rear", "door panel" before "door")
const NAME_RULES: [RegExp, ShotType][] = [
  [/odometer|instrument[ _-]?cluster|gauge|speedo|mileage|\bcluster\b|\bkm\b|\bmiles\b/i, "instrument_cluster"],
  [/infotainment|navigation|\bnav\b|touch ?screen|carplay|android ?auto|head ?unit|\bdisplay\b|\bscreen\b/i, "infotainment"],
  [/sun ?roof|moon ?roof|panoramic ?roof|glass ?roof/i, "sunroof"],
  [/engine|motor ?bay|under ?(the )?hood|under ?bonnet|\bbay\b/i, "engine"],
  [/trunk|\bboot\b|cargo|luggage|tailgate|hatch ?open|load ?space|\bbed\b/i, "cargo"],
  [/rear ?seats?|back ?seats?|2nd ?row|second ?row|3rd ?row|third ?row/i, "seats_rear"],
  [/front ?seats?|driver ?seat|passenger ?seat|\bseats?\b|upholstery|headrest/i, "seats_front"],
  [/door ?(panel|trim|card)|inside ?door/i, "door_panel"],
  [/steering|wheel ?controls|centre ?console|center ?console|\bconsole\b|shifter|gear ?(lever|stick|selector)/i, "steering_console"],
  [/dash(board)?|cockpit|interior|cabin|inside/i, "dashboard"],
  [/alloy|\brims?\b|\btyres?\b|\btires?\b|\bwheels?\b|badge|emblem|head ?lights?|tail ?lights?|lamp|exhaust|scratch|dent|damage|chip|close ?up|detail|key ?fob|\bkeys?\b/i, "detail"],
  [/exterior|front|rear|side|profile|three[ -]?quarter|3[ _-]?4|\bleft\b|\bright\b|\bfl\b|\bfr\b|\brl\b|\brr\b/i, "exterior"],
];

export function fromName(name: string): Suggestion | null {
  const base = name.replace(/\.[a-z0-9]+$/i, "").replace(/[_]+/g, " ");
  for (const [re, type] of NAME_RULES) if (re.test(base)) return { type, confidence: type === "exterior" ? 0.6 : 0.85, reason: `file name mentions "${base.match(re)?.[0]}"` };
  return null;
}

/** Coarse split from image measurements. Deliberately modest confidences: never enough on its own to skip confirmation. */
export function fromFeatures(f: Features): Suggestion {
  // cockpit: bright band at the top (windshield, roof glass) over a dark dashboard/seat area
  if (f.top - f.bottom > 45 && f.dark > 0.3) return { type: "dashboard", confidence: 0.6, reason: "bright band above a dark cabin (windshield over dashboard)" };
  // engine bay: busy, dark, low-saturation detail across the whole frame
  if (f.edges > 0.2 && f.dark > 0.35 && f.sat < 0.25) return { type: "engine", confidence: 0.5, reason: "dense dark mechanical detail across the frame" };
  // close-up: one subject filling the centre, little scene around it
  if (Math.abs(f.center - f.border) > 55 && f.edges < 0.12) return { type: "detail", confidence: 0.45, reason: "single subject filling the frame" };
  // exterior: a scene (floor/walls/sky) around a subject, not dominated by dark cabin plastics
  if (f.dark < 0.3 && f.bottom > 70) return { type: "exterior", confidence: 0.55, reason: "open scene around the subject, light floor" };
  if (f.dark > 0.45) return { type: "interior_other", confidence: 0.4, reason: "mostly dark surfaces (likely inside the cabin)" };
  return { type: "exterior", confidence: 0.35, reason: "no strong interior signs" };
}

export function suggest(name: string, f: Features | null): Suggestion {
  const byName = fromName(name);
  const byImage = f ? fromFeatures(f) : null;
  if (byName && byImage) {
    const agree = byName.type === byImage.type || (byName.type !== "exterior" && byImage.type !== "exterior" && byImage.type === "interior_other");
    if (agree) return { type: byName.type, confidence: Math.min(0.95, byName.confidence + 0.1), reason: `${byName.reason}; image agrees` };
    return { ...byName, confidence: Math.max(0.5, byName.confidence - 0.2), reason: `${byName.reason}; image suggests ${byImage.type} (${byImage.reason}): please confirm` };
  }
  return byName ?? byImage ?? { type: "exterior", confidence: 0, reason: "no information" };
}

/** Stores AutoStudio's suggestion unless you already set the type yourself. */
export async function classifyPhoto(db: Db, photoId: string, features: Features | null): Promise<Suggestion | null> {
  const p = (await db.query<{ original_name: string; shot_type_source: string | null }>("SELECT original_name, shot_type_source FROM photos WHERE id = $1", [photoId]))[0];
  if (!p || p.shot_type_source === "manual") return null;
  const s = suggest(p.original_name, features);
  await db.query("UPDATE photos SET shot_type = $2, shot_type_source = 'auto', shot_type_confidence = $3, shot_type_reason = $4 WHERE id = $1",
    [photoId, s.type, s.confidence, s.reason]);
  return s;
}

/** True when the photo's type is settled enough to choose a process: set by you, or a confident suggestion. */
export function typeSettled(p: { shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null }): boolean {
  return !!p.shot_type && (p.shot_type_source === "manual" || (p.shot_type_confidence ?? 0) >= CONFIDENT);
}
