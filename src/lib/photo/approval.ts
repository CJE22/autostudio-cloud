// Approval gate: automated checks never approve a photo, but they can stop an approval. A result is refused when
// a genuine vehicle component is known to be missing, the vehicle was altered, or a critical check failed.
export type Checks = { verdict?: string; flags?: { code?: string; severity?: string; label?: string }[] };

/** Automatic findings that always block approval (exterior and interior). */
export const BLOCKING_CODES = new Set(["outline_misaligned", "padded_misaligned", "geometry_changed", "missing_component", "vehicle_changed"]);
const BLOCKING_VERDICTS = new Set(["failed_preservation", "flagged_critical"]);

export function approvalBlockers({ flaws, checks, missing, confirmed }: { flaws: string[]; checks: Checks | null; missing: string[]; confirmed: boolean }): string[] {
  const why: string[] = [];
  if (flaws.includes("missing_part")) why.push("you marked a missing vehicle part");
  if (flaws.includes("vehicle_altered")) why.push("you marked the vehicle as altered");
  if (checks?.verdict && BLOCKING_VERDICTS.has(checks.verdict)) why.push(`automatic check: ${checks.verdict.replace(/_/g, " ")}`);
  for (const f of checks?.flags ?? []) if (f.code && BLOCKING_CODES.has(f.code)) why.push(`automatic check: ${f.label ?? f.code}`);
  if (missing.length && !confirmed) why.push(`known missing component (${missing.join(", ")}): confirm it is present in this result first`);
  return why;
}
