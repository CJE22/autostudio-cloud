"use server";
// Review of collection test results. Uses the existing review logic unchanged: sandbox results are tests, so an
// approval records YOUR visual judgement (and teaches AutoLearn) but never makes a photo deliverable.
import { redirect, unstable_rethrow } from "next/navigation";
import { reviewVersion } from "../actions";

const safeBack = (b: string) => (/^\/studio\/collections(\?[\w=&%.-]*)?(#[\w-]+)?$/.test(b) ? b : "/studio/collections");

export async function reviewTest(form: FormData) {
  const back = safeBack(String(form.get("back") ?? ""));
  const anchor = String(form.get("anchor") ?? "").replace(/[^\w-]/g, "");
  const f = new FormData();
  for (const k of ["version", "verdict", "note", "opened_at"]) { const v = form.get(k); if (v !== null) f.set(k, v); }
  for (const fl of form.getAll("flaw")) f.append("flaw", fl);
  const join = back.includes("?") ? "&" : "?";
  try {
    await reviewVersion(f);
    // AutoLearn: record what you found wrong, with the settings that produced it
    const v = String(form.get("verdict"));
    const { db } = await import("@/lib/db");
    const d = await db();
    const ver = (await d.query<{ photo_id: string; params: Record<string, unknown> }>("SELECT photo_id, params FROM photo_versions WHERE id = $1", [String(form.get("version"))]))[0];
    if (ver) {
      await d.query("DELETE FROM quality_failures WHERE version_id = $1 AND source = 'owner'", [String(form.get("version"))]);
      if (v !== "acceptable") {
        const { recordFailure } = await import("@/lib/photo/qc");
        const flaws = form.getAll("flaw").map(String), note = String(form.get("note") ?? "").trim();
        const settings = { collection: ver.params.collection, variant: ver.params.variant, wording: ver.params.wording, weather: ver.params.weather, seed: ver.params.seed, prompt: ver.params.prompt, promptRevision: ver.params.promptRevision ?? 1 };
        for (const code of flaws.length ? flaws : ["unspecified"])
          await recordFailure(d, { source: "owner", photoId: ver.photo_id, versionId: String(form.get("version")), testId: String(ver.params.testId ?? ""), code, cause: note || (v === "unacceptable" ? "rejected" : "needs correction"), settings });
      }
    }
  }
  catch (e) { unstable_rethrow(e); redirect(`${back.split("#")[0]}${join}err=${encodeURIComponent(e instanceof Error ? e.message.slice(0, 300) : String(e))}${anchor ? `#${anchor}` : ""}`); }
  const v = String(form.get("verdict"));
  redirect(`${back.split("#")[0]}${join}msg=${encodeURIComponent(v === "acceptable" ? "Visual approval recorded (test only)." : v === "unacceptable" ? "Rejection recorded." : "Correction request recorded.")}${anchor ? `#${anchor}` : ""}`);
}

/** Enable or disable (undo) a learned rule. Every change is kept in the rule's history and the audit log. */
export async function setRule(form: FormData) {
  const { db } = await import("@/lib/db");
  const { setRuleStatus } = await import("@/lib/photo/qc");
  const id = String(form.get("rule") ?? ""), status = String(form.get("status") ?? "");
  const back = safeBack(String(form.get("back") ?? ""));
  if (!["enabled", "disabled", "testing"].includes(status)) redirect(`${back}#rules`);
  await setRuleStatus(await db(), id, status as "enabled" | "disabled" | "testing", "owner", String(form.get("reason") ?? "").slice(0, 300) || "changed on the Collection tests page");
  redirect(`${back.split("#")[0]}${back.includes("?") ? "&" : "?"}msg=${encodeURIComponent(`Rule ${status}.`)}#rules`);
}

/** After your own check, allow a photo the suitability check sent to review (never one it stopped as unsuitable). */
export async function allowPhoto(form: FormData) {
  const { db } = await import("@/lib/db");
  const d = await db();
  const photoId = String(form.get("photo") ?? ""), back = safeBack(String(form.get("back") ?? ""));
  const r = await d.query<{ result: { decision: { verdict: string } } }>("SELECT result FROM photo_analysis WHERE photo_id = $1 AND kind = 'suitability'", [photoId]);
  if (r[0]?.result.decision.verdict === "review") {
    await d.query("UPDATE photo_analysis SET override = $2 WHERE photo_id = $1 AND kind = 'suitability'", [photoId, JSON.stringify({ decision: "send", by: "owner", at: new Date().toISOString() })]);
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'suitability.allowed', $1, '{}')", [photoId]);
  }
  redirect(`${back.split("#")[0]}${back.includes("?") ? "&" : "?"}msg=${encodeURIComponent("Photo allowed after your check.")}#stopped`);
}
