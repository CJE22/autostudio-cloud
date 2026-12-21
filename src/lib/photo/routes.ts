// Processing routes: the safest way to handle each photograph, decided from its confirmed type and the evidence
// gathered so far (photo check, triage, automatic findings, independent outline check, known missing parts).
// Each route states what a result must satisfy and what happens when it does not. Pure function, no I/O.
import { CLOSE_UPS } from "@/lib/photo/classify";

export type RouteId = "unsuitable" | "type_unconfirmed" | "closeup_no_change" | "interior_no_scenery" | "interior_window"
  | "mixed_opening" | "exterior_crowded" | "exterior_detail" | "exterior_standard";

export type RouteInput = {
  shotType: string | null; typeSource: string | null;
  screening?: string | null; category?: string | null; triage?: string | null; damaged?: boolean;
  flags?: string[];               // automatic finding codes on the newest result
  outlineCheck?: string[] | null;  // independent outline check flags (null = not run)
  missingParts?: number;           // known missing or obstructed components not resolved
};

export type Route = { id: RouteId; label: string; process: string; requirements: string[]; onFailure: string; review: string[]; autoApprovable: false };

const R: Record<RouteId, Omit<Route, "id" | "review" | "autoApprovable">> = {
  unsuitable: { label: "Unsuitable or obstructed original", process: "nothing is edited",
    requirements: ["the original is returned unchanged"], onFailure: "ask the dealer for a replacement photograph" },
  type_unconfirmed: { label: "Photo type not confirmed", process: "nothing is sent or edited",
    requirements: ["a person confirms the type"], onFailure: "stays waiting; never guessed" },
  closeup_no_change: { label: "Close-up (no changes)", process: "original returned byte for byte",
    requirements: ["file identical to the original"], onFailure: "n/a" },
  interior_no_scenery: { label: "Interior without outside scenery", process: "original returned byte for byte",
    requirements: ["file identical to the original"], onFailure: "n/a" },
  interior_window: { label: "Interior: window scenery replacement", process: "two outlines; only what both call outside is replaced",
    requirements: ["0 changed cabin pixels", "no dark trim, upholstery or tinted glass replaced (v1.5 guard)", "no scenery left in a window", "no part of the cabin replaced"],
    onFailure: "whole original returned and flagged; a person decides" },
  mixed_opening: { label: "Open door, tailgate or hood", process: "exterior process with every opening protected",
    requirements: ["0 changed vehicle pixels", "open panel complete (not cut by the frame or the outline)", "no scenery through glass in the open panel"],
    onFailure: "manual review; panels cut by the frame are reported, never reconstructed" },
  exterior_crowded: { label: "Exterior in a crowded lot or with attached objects", process: "exterior process; nothing removed automatically",
    requirements: ["no other vehicle, stopper, sign or person kept with the vehicle", "no genuine part (antenna, rails, mirrors) removed"],
    onFailure: "manual review: a person removes foreign objects with the mask editor, or the photo is retaken" },
  exterior_detail: { label: "Exterior detail or vehicle not fully in frame", process: "exterior process; framing kept as photographed",
    requirements: ["no part reconstructed beyond the frame", "reflections kept as photographed"], onFailure: "manual review of framing" },
  exterior_standard: { label: "Standard exterior", process: "Photoroom outline + local studio composite; every vehicle pixel from the original",
    requirements: ["0 changed vehicle pixels", "independent outline agrees", "no ground remnants, halos or window blotches", "shadow consistent with the gallery"],
    onFailure: "flagged for review with the reason" },
};

const CROWDED = ["second_vehicle", "extra_objects", "ground_object", "possible_missing_part"];

export function routeFor(p: RouteInput): Route {
  const review: string[] = [];
  const out = (id: RouteId): Route => ({ id, ...R[id], review, autoApprovable: false });
  if (p.damaged) { review.push("damaged original file"); return out("unsuitable"); }
  if (p.screening === "retake" || p.category === "unsuitable" || p.triage === "retake") { review.push("photo check: retake"); return out("unsuitable"); }
  if ((p.missingParts ?? 0) > 0) { review.push("known missing or obstructed component"); return out("unsuitable"); }
  if (!p.shotType || p.typeSource !== "manual") return out("type_unconfirmed");
  if (CLOSE_UPS.includes(p.shotType)) return out("closeup_no_change");
  const f = new Set(p.flags ?? []), oc = p.outlineCheck ?? [];
  if (p.shotType === "mixed") { review.push("open panels always need a person"); return out("mixed_opening"); }
  if (p.shotType !== "exterior") {
    if (p.triage === "no_external_background") return out("interior_no_scenery");
    review.push("replaced windows need a person's check");
    return out("interior_window");
  }
  if (oc.includes("independent_missing_area") && f.has("second_vehicle")) { review.push("obstruction or second vehicle"); return out("exterior_crowded"); }
  const crowded = CROWDED.filter((c) => f.has(c));
  if (crowded.length || oc.length) { review.push(...crowded.map((c) => `finding: ${c}`), ...oc.map((c) => `independent check: ${c}`)); return out("exterior_crowded"); }
  if (f.has("vehicle_cut_off") || f.has("cropped_by_frame")) { review.push("vehicle not fully in frame"); return out("exterior_detail"); }
  if (p.outlineCheck === null || p.outlineCheck === undefined) review.push("independent outline check not run yet");
  return out("exterior_standard");
}

export const ROUTE_IDS = Object.keys(R) as RouteId[];
export const routeLabel = (id: RouteId) => R[id].label;
