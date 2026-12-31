// Approval gate: automated checks never approve a photo, but they can stop an approval. A result is refused when
// a genuine vehicle component is known to be missing, the vehicle was altered, or a critical check failed.
export type Checks = { verdict?: string; flags?: { code?: string; severity?: string; label?: string }[] };

/** Automatic findings that always block approval (exterior and interior). */
export const BLOCKING_CODES = new Set(["outline_misaligned", "padded_misaligned", "geometry_changed", "missing_component", "vehicle_changed"]);
/** Critical findings that may be false alarms: approvable, but only after the reviewer confirms they looked at the
 *  marked area (rule approval.acknowledge_flags). */
export const HOLD_CODES = new Set(["kept_object", "background_vehicle", "background_person", "kept_foreground", "hero_flagged"]);
const BLOCKING_VERDICTS = new Set(["failed_preservation", "flagged_critical"]);

/** `missing`: known missing components of the photo; `rebuilt` = this result was built from an outline made AFTER the
 *  defect was recorded (a corrected mask or a new outline). A checkbox alone never clears a known defect: the result
 *  must come from a new outline AND you must confirm the component is there. */
export function approvalBlockers({ flaws, checks, missing, confirmed, damaged, holdRule = false, flagsChecked = false }: { flaws: string[]; checks: Checks | null; missing: { component: string; rebuilt: boolean }[]; confirmed: boolean; damaged?: string | null; holdRule?: boolean; flagsChecked?: boolean }): string[] {
  const why: string[] = [];
  const held = (checks?.flags ?? []).filter((f) => f.code && HOLD_CODES.has(f.code) && f.severity === "critical");
  if (holdRule && held.length && !flagsChecked) why.push(`automatic check found: ${held.map((f) => f.label ?? f.code).join("; ")}. Look at the marked area and tick "I checked the flagged area" to approve it anyway`);
  if (damaged) why.push(`the original file is damaged (${damaged}): a new original is needed`);
  if (flaws.includes("missing_part")) why.push("you marked a missing vehicle part");
  if (flaws.includes("vehicle_altered")) why.push("you marked the vehicle as altered");
  if (checks?.verdict && BLOCKING_VERDICTS.has(checks.verdict)) why.push(`automatic check: ${checks.verdict.replace(/_/g, " ")}`);
  for (const f of checks?.flags ?? []) if (f.code && BLOCKING_CODES.has(f.code)) why.push(`automatic check: ${f.label ?? f.code}`);
  const stale = missing.filter((m) => !m.rebuilt);
  if (stale.length) why.push(`known missing component (${stale.map((m) => m.component).join(", ")}): this result comes from the same outline that lost it; restore it first (corrected mask or new outline), then verify`);
  else if (missing.length && !confirmed) why.push(`known missing component (${missing.map((m) => m.component).join(", ")}): this result uses a newer outline; check it and confirm the component is present`);
  return why;
}
