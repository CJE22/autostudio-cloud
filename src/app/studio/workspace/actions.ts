"use server";
// Review actions for the Studio workspace. They call the existing review logic unchanged (every approval rule still
// applies to each photo); these wrappers only decide where you return to and collect the outcome of a bulk review.
import { redirect, unstable_rethrow } from "next/navigation";
import { reviewVersion } from "../actions";

const backTo = (tag: string, photo?: string, extra: Record<string, string> = {}) => {
  const q = new URLSearchParams({ ...(tag ? { tag } : {}), ...(photo ? { photo } : {}), ...extra });
  return `/studio/workspace?${q}`;
};

export async function reviewOne(form: FormData) {
  const tag0 = String(form.get("tag") ?? ""), photo = String(form.get("photo") ?? "");
  let next = String(form.get("next_photo") ?? ""), tag = tag0;
  const f = new FormData();
  for (const k of ["version", "verdict", "note", "components_present", "opened_at", "flags_checked"]) { const v = form.get(k); if (v !== null) f.set(k, v); }
  for (const fl of form.getAll("flaw")) f.append("flaw", fl);
  try { await reviewVersion(f); }
  catch (e) { unstable_rethrow(e); redirect(backTo(tag, photo, { err: e instanceof Error ? e.message.slice(0, 300) : String(e) })); }
  // the gallery is finished: continue with the next vehicle that still has photographs to review
  if (!next && form.get("next_tag")) { tag = String(form.get("next_tag")); next = ""; }
  redirect(backTo(tag, next || (tag === tag0 ? photo : undefined), { msg: String(form.get("verdict")) === "acceptable" ? "Approved." : String(form.get("verdict")) === "unacceptable" ? "Rejected." : "Marked for correction." }));
}

export async function reviewMany(form: FormData) {
  const tag = String(form.get("tag") ?? "");
  const verdict = String(form.get("verdict") ?? "");
  const ids = form.getAll("version").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 200);
  if (!ids.length) redirect(backTo(tag, undefined, { bulk: "1", err: "Select at least one photograph." }));
  let ok = 0; const failed: string[] = [];
  for (const id of ids) {
    const f = new FormData(); f.set("version", id); f.set("verdict", verdict);
    if (form.get("components_present") === "yes") f.set("components_present", "yes");
    try { await reviewVersion(f); ok++; }
    catch (e) { unstable_rethrow(e); failed.push(e instanceof Error ? e.message.replace(/^This result cannot be approved: /, "").slice(0, 120) : String(e)); }
  }
  const word = verdict === "acceptable" ? "approved" : verdict === "unacceptable" ? "rejected" : "marked for correction";
  redirect(backTo(tag, undefined, { bulk: "1", msg: `${ok} ${word}.`, ...(failed.length ? { err: `${failed.length} not ${word}: ${[...new Set(failed)].slice(0, 3).join(" · ")}` } : {}) }));
}
