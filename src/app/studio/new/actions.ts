"use server";
// Create job: queues the free, local gallery analysis for the chosen vehicles. Nothing is sent to Photoroom here and
// no credit is used; rendering starts only after you confirm each gallery's environment.
import { redirect, unstable_rethrow } from "next/navigation";

export async function prepareJob(form: FormData) {
  const client = String(form.get("client") ?? ""), collection = String(form.get("collection") ?? "auto");
  const tags = form.getAll("gallery").map(String).filter((t) => /^gallery:[a-z0-9-]+$/.test(t)).slice(0, 50);
  let n = 0;
  try {
    if (!tags.length) throw new Error("Choose at least one vehicle.");
    const { db } = await import("@/lib/db"); const { enqueue } = await import("@/lib/jobs/queue");
    const d = await db();
    for (const tag of tags) {
      const photos = await d.query<{ id: string }>("SELECT id FROM photos WHERE $1 = ANY(tags) AND shot_type = 'exterior' AND ($2 = '' OR client_id::text = $2) ORDER BY original_name", [tag, client === "own" ? "" : client]);
      if (!photos.length) continue;
      const vehicle = tag.slice(8).replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      if ((await enqueue(d, "scene.analyse", { vehicle, photoIds: photos.map((p) => p.id), prefer: ["showroom", "charcoal"].includes(collection) ? collection : null },
        { key: `scene_analyse:${tag}:${Date.now()}`, maxAttempts: 2, priority: 7 })).created) n++;
    }
    await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'job.prepared', $1, $2)", [client, JSON.stringify({ galleries: tags, collection })]);
  } catch (e) { unstable_rethrow(e); redirect(`/studio/new?client=${encodeURIComponent(client)}&err=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`); }
  redirect(`/studio/autoscene?msg=${encodeURIComponent(`${n} vehicle gallery${n === 1 ? " is" : "s are"} being analysed (free, on this PC). Confirm each environment below when it appears.`)}`);
}
