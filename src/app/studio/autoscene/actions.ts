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
  for (const k of ["version", "verdict", "note", "opened_at"]) { const v = form.get(k); if (v !== null) f.set(k, v); }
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
