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
  try { await reviewVersion(f); }
  catch (e) { unstable_rethrow(e); redirect(`${back.split("#")[0]}${join}err=${encodeURIComponent(e instanceof Error ? e.message.slice(0, 300) : String(e))}${anchor ? `#${anchor}` : ""}`); }
  const v = String(form.get("verdict"));
  redirect(`${back.split("#")[0]}${join}msg=${encodeURIComponent(v === "acceptable" ? "Visual approval recorded (test only)." : v === "unacceptable" ? "Rejection recorded." : "Correction request recorded.")}${anchor ? `#${anchor}` : ""}`);
}
