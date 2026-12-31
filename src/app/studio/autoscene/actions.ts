"use server";
// AutoScene galleries: your one-click confirmation of each gallery's environment, and your review of its results.
// Nothing renders before you confirm, and nothing is delivered before you approve it.
import { redirect, unstable_rethrow } from "next/navigation";
import { reviewVersion } from "../actions";

const back = (msg: string, err = false, anchor = "") => `/studio/autoscene?${err ? "err" : "msg"}=${encodeURIComponent(msg.slice(0, 300))}${anchor ? `#${anchor.replace(/[^\w-]/g, "")}` : ""}`;

export async function confirmGallery(form: FormData) {
  const sceneId = String(form.get("scene") ?? "");
  const [collection, variant] = String(form.get("env") ?? "/").split("/");
  const opened = Number(form.get("opened_at") ?? 0);
  const seconds = opened > 0 ? Math.min(1800, Math.max(0, Math.round((Date.now() - opened) / 1000))) : null;
  try {
    const { db } = await import("@/lib/db");
    const { confirmScene } = await import("@/lib/photo/autoscene");
    const w = String(form.get("weather") ?? "");
    await confirmScene(await db(), { sceneId, collection, variant, weather: w === "sun" || w === "overcast" ? w : null, include: form.getAll("include").map(String), by: "owner", seconds });
  } catch (e) { unstable_rethrow(e); redirect(back(e instanceof Error ? e.message : String(e), true, sceneId)); }
  redirect(back("Environment confirmed. Nothing has been rendered yet.", false, sceneId));
}

export async function reviewSceneResult(form: FormData) {
  const anchor = String(form.get("anchor") ?? "");
  const f = new FormData();
  for (const k of ["version", "verdict", "note", "opened_at", "flags_checked"]) { const v = form.get(k); if (v !== null) f.set(k, v); }
  for (const fl of form.getAll("flaw")) f.append("flaw", fl);
  try {
    await reviewVersion(f);
    const v = String(form.get("verdict"));
    if (v !== "acceptable") {
      const { db } = await import("@/lib/db");
      const d = await db();
      const ver = (await d.query<{ photo_id: string; params: Record<string, unknown> }>("SELECT photo_id, params FROM photo_versions WHERE id = $1", [String(form.get("version"))]))[0];
      if (ver) {
        const { recordFailure } = await import("@/lib/photo/qc");
        await d.query("DELETE FROM quality_failures WHERE version_id = $1 AND source = 'owner'", [String(form.get("version"))]);
        const flaws = form.getAll("flaw").map(String), note = String(form.get("note") ?? "").trim();
        for (const code of flaws.length ? flaws : ["unspecified"])
          await recordFailure(d, { source: "owner", photoId: ver.photo_id, versionId: String(form.get("version")), testId: String(ver.params.expId ?? ""), code, cause: note || (v === "unacceptable" ? "rejected" : "needs correction"),
            settings: { collection: ver.params.collection, variant: ver.params.variant, seed: ver.params.seed, guidance: ver.params.guidance ?? null, billing: ver.params.billing } });
      }
    }
  } catch (e) { unstable_rethrow(e); redirect(back(e instanceof Error ? e.message : String(e), true, anchor)); }
  const v = String(form.get("verdict"));
  redirect(back(v === "acceptable" ? "Approval recorded." : v === "unacceptable" ? "Rejection recorded." : "Correction request recorded.", false, anchor));
}

/** A gallery held because its hero result had a finding: you looked and call it a false alarm, so the other angles
 *  are rendered (guided by that hero). Logged; paid galleries still go through every credit check. */
export async function releaseGallery(form: FormData) {
  const sceneId = String(form.get("scene") ?? "");
  try {
    if (form.get("checked") !== "yes") throw new Error("Tick that you looked at the hero result first.");
    const { db } = await import("@/lib/db");
    const { enqueue } = await import("@/lib/jobs/queue");
    const d = await db();
    const sc = (await d.query<{ analysis: { hold?: { payload: Record<string, unknown>; heroVersion: string } } }>("SELECT analysis FROM scenes WHERE id = $1", [sceneId]))[0];
    const hold = sc?.analysis.hold;
    if (!hold) throw new Error("This gallery is not on hold.");
    await enqueue(d, "scene.finish_gallery", { ...hold.payload, released: true }, { key: `scene_finish:${String(hold.payload.expPrefix)}:released:${Date.now()}`, maxAttempts: 60, priority: 7 });
    await d.query("UPDATE scenes SET analysis = (analysis - 'hold') || jsonb_build_object('released', $2::jsonb), updated_at = now() WHERE id = $1", [sceneId, JSON.stringify({ at: new Date().toISOString(), by: "owner", heroVersion: hold.heroVersion })]);
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'gallery.released', $1, $2)", [sceneId, JSON.stringify({ heroVersion: hold.heroVersion })]);
  } catch (e) { unstable_rethrow(e); redirect(back(e instanceof Error ? e.message : String(e), true, sceneId)); }
  redirect(back("The other angles are queued.", false, sceneId));
}

/** Free watermarked preview of a dealership's confirmed gallery (never delivered). */
export async function previewGallery(form: FormData) {
  const sceneId = String(form.get("scene") ?? "");
  let msg = "";
  try {
    const { db } = await import("@/lib/db"); const { previewDemo } = await import("@/lib/demos");
    const r = await previewDemo(await db(), { sceneId, by: "owner" });
    msg = `Free preview of ${r.photos} photos for ${r.dealer} queued (watermarked, never delivered).`;
  } catch (e) { unstable_rethrow(e); redirect(back(e instanceof Error ? e.message : String(e), true, sceneId)); }
  redirect(back(msg, false, sceneId));
}

/** Paid demonstration within the standing allowance (10 dealerships, 6 credits each, 60 in total, from 1 Jan 2027). */
export async function runDemonstration(form: FormData) {
  const sceneId = String(form.get("scene") ?? "");
  let msg = "";
  try {
    if (form.get("checked") !== "yes") throw new Error("Tick that you checked the free preview (or chose to skip it) first.");
    const { db } = await import("@/lib/db"); const { startDemo } = await import("@/lib/demos");
    const r = await startDemo(await db(), { sceneId, by: "owner" });
    msg = `Paid demonstration for ${r.dealer} queued: ${r.photos} photos, ${r.creditsLeft} demonstration credits left for them afterwards.`;
  } catch (e) { unstable_rethrow(e); redirect(back(e instanceof Error ? e.message : String(e), true, sceneId)); }
  redirect(back(msg, false, sceneId));
}

export async function approveDemonstration(form: FormData) {
  const id = String(form.get("dealer") ?? "");
  try {
    const { db } = await import("@/lib/db"); const { approveDemo } = await import("@/lib/demos");
    await approveDemo(await db(), id, String(form.get("note") ?? ""));
  } catch (e) { unstable_rethrow(e); redirect(back(e instanceof Error ? e.message : String(e), true, "demos")); }
  redirect(back("Demonstration approved: you can send the approved photos to the dealership yourself.", false, "demos"));
}

export async function saveDemonstrationFollowUp(form: FormData) {
  const id = String(form.get("dealer") ?? "");
  try {
    const { db } = await import("@/lib/db"); const { saveDemoFollowUp } = await import("@/lib/demos");
    await saveDemoFollowUp(await db(), id, String(form.get("feedback") ?? ""), String(form.get("outcome") ?? ""));
  } catch (e) { unstable_rethrow(e); redirect(back(e instanceof Error ? e.message : String(e), true, "demos")); }
  redirect(back("Saved.", false, "demos"));
}
