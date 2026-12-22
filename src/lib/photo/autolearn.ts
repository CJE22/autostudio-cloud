// AutoLearn: the failure library and the evaluations it learns from. Imports the documented visual review and the
// failure registry (fixtures/) into the database, links each failure to its photo, route, engine and outline evidence,
// and summarizes failures by route and category so routing and review rules are changed from evidence, never by
// memorizing a correction for one photo.
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { routeFor } from "@/lib/photo/routes";

const fixture = (f: string) => JSON.parse(fs.readFileSync(path.join(/*turbopackIgnore: true*/ process.cwd(), "fixtures", f), "utf8"));
export const codeName = (c: string) => c[0] === "C" ? `2018 Honda City Hybrid (${c.slice(1)}).jpg` : `2019 Toyota Innova 2.0 G (${c.slice(1)}).jpg`;

async function idOf(db: Db, name: string): Promise<string | null> {
  return (await db.query<{ id: string }>("SELECT id FROM photos WHERE original_name = $1 ORDER BY created_at LIMIT 1", [name]))[0]?.id ?? null;
}

export async function importEvaluations(db: Db, file = "evaluations-2026-12-21.json"): Promise<number> {
  const f = fixture(file) as { evaluator: string; set: string; photos: { photo: string; status: string; altered: boolean; note: string }[] };
  let n = 0;
  for (const p of f.photos) {
    const id = await idOf(db, p.photo); if (!id) continue;
    const dup = await db.query("SELECT 1 FROM photo_evaluations WHERE photo_id = $1 AND evaluator = $2", [id, f.evaluator]);
    if (dup.length) continue;
    await db.query("INSERT INTO photo_evaluations (photo_id, evaluator, status, altered, photo_set, note) VALUES ($1, $2, $3, $4, $5, $6)",
      [id, f.evaluator, p.status, p.altered, f.set, p.note]);
    n++;
  }
  return n;
}

export async function importFailures(db: Db): Promise<number> {
  const f = fixture("failure-registry.json") as { failures: { id: string; category: string; codes: string[]; engine: string; outcome: string; set?: string;
    symptom: string; cause: string; fix: string; regression?: string; validated_independently?: boolean; status?: string }[] };
  let n = 0;
  for (const x of f.failures) for (const code of x.codes.length ? x.codes : [null]) {
    const id = code ? await idOf(db, codeName(code)) : null;
    let outline = {}, route: string | null = null;
    if (id) {
      const p = (await db.query<{ shot_type: string | null; shot_type_source: string | null; triage: { decision?: string } | null }>(
        "SELECT shot_type, shot_type_source, triage FROM photos WHERE id = $1", [id]))[0];
      const masks = await db.query<{ provider: string; uncertainty: number | null }>("SELECT provider, uncertainty FROM masks WHERE photo_id = $1", [id]);
      const oc = (await db.query<{ flags: string[]; iou: number; extra_share: number; missing_share: number }>("SELECT flags, iou, extra_share, missing_share FROM outline_checks WHERE photo_id = $1", [id]))[0] ?? null;
      outline = { masks, independent: oc };
      route = routeFor({ shotType: p.shot_type, typeSource: p.shot_type_source, triage: p.triage?.decision ?? null, outlineCheck: oc?.flags ?? null }).id;
    }
    const key = `${x.id}${code ? ":" + code : ""}`;
    const r = await db.query(`INSERT INTO failure_cases (key, photo_id, category, route, engine, outline, symptom, cause, correction, outcome, validation, regression, photo_set)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT (key) DO UPDATE SET route = $4, outline = $6, outcome = $10, validation = $11, regression = $12 RETURNING id`,
      [key, id, x.category, route, x.engine, JSON.stringify(outline), x.symptom, x.cause, x.fix, x.outcome,
        x.validated_independently === undefined ? (x.status ?? null) : x.validated_independently ? "validated on independent photos" : "not yet validated on independent photos",
        x.regression ?? null, x.set === "validation" ? "validation" : "tuning"]);
    n += r.length;
  }
  return n;
}

/** Failures by route and category: where the engine is weakest, to decide routing and review rules. */
export async function failureSummary(db: Db) {
  return db.query<{ route: string | null; category: string; outcome: string; n: number }>(
    "SELECT route, category, outcome, count(*)::int n FROM failure_cases GROUP BY 1, 2, 3 ORDER BY n DESC");
}

/** Route recommendation from evidence (shown to a person; never applied automatically). A route may only be
 *  considered for lighter review when INDEPENDENT validation photos show >= 95% editing success on >= 100 photos and no
 *  false approval; until then every result on it keeps full human review. */
export async function routeRecommendations(db: Db) {
  const { qualityMetrics } = await import("@/lib/photo/quality");
  const tuning = await qualityMetrics(db, null, "tuning"), validation = await qualityMetrics(db, null, "validation");
  const ids = new Set([...tuning.byRoute, ...validation.byRoute].map((r) => r.key));
  return [...ids].map((route) => {
    const t = tuning.byRoute.find((r) => r.key === route), v = validation.byRoute.find((r) => r.key === route);
    const vn = v ? v.editedOk + v.needsCorrection : 0;
    const ok = !!v && vn >= 100 && (v.editingSuccessRate ?? 0) >= 0.95 && v.falseApprovals.count === 0 && v.vehiclePreservation.visualAlterations === 0;
    return { route, tuning: t ? { photos: t.photos, success: t.editingSuccessRate } : null, validation: v ? { photos: v.photos, edited: vn, success: v.editingSuccessRate, falseApprovals: v.falseApprovals.count } : null,
      recommendation: ok ? "candidate for lighter review: owner decision required" : vn ? `keep full review (independent evidence: ${vn} edited photo(s), target 100 at >= 95%)` : "keep full review (no independent evidence yet)" };
  });
}
