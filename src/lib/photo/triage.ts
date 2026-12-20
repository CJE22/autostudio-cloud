// Inventory triage: which photos actually need editing. Decided locally ($0) from what is already known about each
// photo; anything uncertain goes to a person. Nothing is ever edited because of this decision alone: it only keeps
// photos that should stay unchanged out of the editing batches.
export type TriageDecision = "replace_background" | "background_ok" | "no_external_background" | "manual_review" | "retake";
export const TRIAGE_LABEL: Record<TriageDecision, string> = {
  replace_background: "Needs background replacement",
  background_ok: "Background already suitable",
  no_external_background: "No outside background visible",
  manual_review: "Needs a person to decide",
  retake: "Unsuitable original: new photo needed",
};
export type TriageInput = {
  shotType: string | null; typeSettled: boolean; closeUp: boolean;
  screening?: { verdict: "suitable" | "review" | "retake" } | null; category?: string | null;
  interior?: { verdict: string; outsideShare: number } | null;  // from a local interior render, if one exists
  border?: { sd: number; sat: number; edges: number; mean: number } | null;
  /** The dealership wants one consistent environment across its inventory: even a good existing studio background
   *  is replaced (default). Off: photos that already have a suitable background are left as they are. */
  consistentEnvironment?: boolean;
  /** Strict decode failed: the original file is damaged. */
  damaged?: string | null;
};

/** Studio-like surroundings: smooth (few edges), little variation, neutral colour. Thresholds deliberately strict:
 *  a wrong "already suitable" would leave a dealer lot in the gallery, so borderline photos stay in processing. */
export function studioLike(b: NonNullable<TriageInput["border"]>): boolean {
  return b.edges < 0.08 && b.sd < 45 && b.sat < 0.15 && b.mean > 60; // dealer lots measured: edges >= 0.18 (95 originals); our studio results: 0.01-0.06
}

export function triage(t: TriageInput): { decision: TriageDecision; reason: string } {
  if (t.damaged) return { decision: "manual_review", reason: `damaged original file (${t.damaged}): check whether the damage shows on the vehicle; an edited version cannot be approved` };
  if (!t.typeSettled || !t.shotType) return { decision: "manual_review", reason: "photo type not confirmed" };
  if (t.category === "unsuitable" || t.screening?.verdict === "retake") return { decision: "retake", reason: "the photo check found it unsuitable (vehicle cut off, blurred, too small…)" };
  if (t.shotType === "mixed") return { decision: "replace_background", reason: "mixed view (opening visible): background-only, everything inside the vehicle outline kept as original" };
  if (t.shotType !== "exterior") {
    if (t.closeUp) return { decision: "no_external_background", reason: "close-up: always kept unchanged" };
    if (!t.interior) return { decision: "manual_review", reason: "interior: needs its window outlines before it can be judged" };
    if (t.interior.outsideShare === 0 && t.interior.verdict === "unchanged") return { decision: "no_external_background", reason: "no outside surroundings found" };
    if (t.interior.verdict === "flagged" || t.interior.verdict === "failed_preservation") return { decision: "manual_review", reason: `interior result ${t.interior.verdict}` };
    return { decision: "replace_background", reason: `${Math.round(t.interior.outsideShare * 100)}% outside surroundings` };
  }
  if (t.border && studioLike(t.border)) {
    if (t.consistentEnvironment !== false) return { decision: "replace_background", reason: "background already studio-like, but one consistent environment is requested for the whole inventory" };
    return { decision: "background_ok", reason: "surroundings already smooth and neutral (studio-like); consistent environment not requested" };
  }
  if (t.screening?.verdict === "review" || t.category === "challenging") return { decision: "replace_background", reason: "needs replacement; the photo check asks for a closer look" };
  return { decision: "replace_background", reason: t.border ? "dealer-lot surroundings" : "surroundings not measured yet" };
}
