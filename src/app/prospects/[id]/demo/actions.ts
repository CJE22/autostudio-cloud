"use server";
// Guided demonstration, steps 1–3: after the photos and permission are chosen, the free photo check runs on this PC.
import { redirect, unstable_rethrow } from "next/navigation";

export async function startDemoCheck(form: FormData) {
  const id = String(form.get("dealer") ?? ""), tag = String(form.get("tag") ?? "");
  const photos = form.getAll("p").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 50);
  let scene = "";
  try {
    if (!/^[0-9a-f-]{36}$/.test(id) || !/^gallery:[a-z0-9-]+$/.test(tag)) throw new Error("Choose a vehicle first.");
    const { db } = await import("@/lib/db"); const { prepareDemo } = await import("@/lib/demos");
    scene = (await prepareDemo(await db(), { dealershipId: id, tag, photoIds: photos, by: "owner" })).sceneId;
  } catch (e) {
    unstable_rethrow(e);
    const q = new URLSearchParams({ tag, pick: "1", err: e instanceof Error ? e.message : String(e) }); for (const p of photos) q.append("p", p);
    redirect(`/prospects/${id}/demo?${q}`);
  }
  redirect(`/prospects/${id}/demo?${new URLSearchParams({ tag, scene })}`);
}
