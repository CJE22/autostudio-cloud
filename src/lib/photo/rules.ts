// Engine rule registry (AutoLearn version tracking): which corrections are on, with their status and history.
import type { Db } from "@/lib/db";

export type Rule = { rule: string; engine: string; introduced_in: string; description: string; status: string; validation: string | null; regression: string | null };

export async function rules(db: Db): Promise<Rule[]> {
  return db.query<Rule>("SELECT rule, engine, introduced_in, description, status, validation, regression FROM engine_rules ORDER BY engine, introduced_in, rule");
}

/** Corrections turned off because they were reverted (merged into every later rebuild; earlier results are kept). */
const SHADOW_CAPABLE = ["removalAudit"];

export async function revertedCorrections(db: Db): Promise<Record<string, false | "shadow">> {
  const r = await db.query<{ rule: string; status: string }>("SELECT rule, status FROM engine_rules WHERE status = 'reverted' OR (status = 'proposed' AND engine = 'exterior')");
  // reverted: switched off; proposed: shadow mode (measured, no effect on the result or its flags)
  // (only checks built for shadow mode get it; any other proposed correction stays off until validated)
  return Object.fromEntries(r.map((x) => [x.rule, x.status === "proposed" && SHADOW_CAPABLE.includes(x.rule) ? "shadow" : false]));
}

/** Interior engine options for reverted interior rules (the guard is switched off by an unreachable threshold). */
export async function interiorRuleOptions(db: Db): Promise<Record<string, unknown>> {
  const off = new Set((await db.query<{ rule: string }>("SELECT rule FROM engine_rules WHERE status = 'reverted' AND engine = 'interior'")).map((r) => r.rule));
  return { ...(off.has("interiorSeam") ? { seamShare: 2 } : {}), ...(off.has("interiorDarkBlob") ? { darkShare: 2 } : {}),
    ...(off.has("interiorDarkArea") ? { dark: { median: -1, darkShare: 2 } } : {}) };
}

export async function setRuleStatus(db: Db, rule: string, status: "proposed" | "validated" | "active" | "reverted", note: string) {
  const r = await db.query("UPDATE engine_rules SET status = $2, updated_at = now() WHERE rule = $1 RETURNING rule", [rule, status]);
  if (!r.length) throw new Error("Unknown rule.");
  await db.query("INSERT INTO engine_rule_history (rule, status, note) VALUES ($1, $2, $3)", [rule, status, note]);
}
