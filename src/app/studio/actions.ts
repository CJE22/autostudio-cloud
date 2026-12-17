"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { importTestSet } from "@/lib/photo/library";
import { externalAllowed, type PhotoRow } from "@/lib/photo/policy";
import { photoroomIsSandbox, isSet } from "@/lib/env";
import { freeCallsToday, limits } from "@/lib/spend";
import { FLAWS } from "@/lib/photo/flaws";

async function audit(action: string, target: string, details: Record<string, unknown> = {}) {
  await (await db()).query("INSERT INTO audit_log (actor, action, target, details) VALUES ('casey', $1, $2, $3)", [action, target, JSON.stringify(details)]);
}

export async function importTestPhotos() {
  const d = await db();
  const r = await importTestSet(d);
  await audit("photos.import_test_set", "library", r);
  await d.query("INSERT INTO notifications (level, title, body, link) VALUES ($1, $2, $3, '/studio')",
    [r.missing.length || r.mismatched.length ? "attention" : "info", `Test photos: ${r.added} added, ${r.existing} already here`,
      [r.missing.length ? `${r.missing.length} not found` : "", r.mismatched.length ? `${r.mismatched.length} did not match their fingerprint and were skipped` : ""].filter(Boolean).join("; ") || null]);
  revalidatePath("/studio");
}

/** Step 1 of sending photos out: build a batch that shows exactly what would be sent. Nothing is sent here. */
export async function prepareBatch(form: FormData) {
  const ids = form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  if (!ids.length) throw new Error("Select at least one photo.");
  const withShadow = form.get("ai_shadow") === "on";
  const d = await db();
  const photos = await d.query<PhotoRow>("SELECT * FROM photos WHERE id = ANY($1::uuid[])", [ids]);
  const ok: string[] = [];
  for (const p of photos) if ((await externalAllowed(d, p)).ok) ok.push(p.id);
  if (!ok.length) throw new Error("None of the selected photos may be sent to an outside service.");
  const masked = await d.query<{ photo_id: string }>("SELECT photo_id FROM masks WHERE provider = 'photoroom' AND photo_id = ANY($1::uuid[])", [ok]);
  const calls = ok.length - masked.length + (withShadow ? ok.length : 0);
  const r = await d.query<{ id: string }>(
    `INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id`,
    [ok, withShadow ? ["segment", "edit_ai_shadow"] : ["segment"], calls, photoroomIsSandbox()]);
  await audit("batch.prepared", r[0].id, { photos: ok.length, calls });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Step 2: your explicit approval. Only now are jobs queued that send the listed photos. */
export async function approveBatch(form: FormData) {
  const id = String(form.get("id"));
  if (form.get("confirm") !== "on") throw new Error("Tick the confirmation box to approve.");
  if (!isSet("PHOTOROOM_API_KEY") || !photoroomIsSandbox()) throw new Error("A Photoroom sandbox key is required. Paid usage is not activated.");
  const d = await db();
  const b = (await d.query<{ status: string; photo_ids: string[]; operations: string[]; calls_planned: number }>(
    "SELECT status, photo_ids, operations, calls_planned FROM photo_batches WHERE id = $1", [id]))[0];
  if (!b || b.status !== "awaiting_approval") throw new Error("This batch is not waiting for approval.");
  const l = await limits(d, "photoroom");
  const left = (l.daily_free_calls ?? 0) - (await freeCallsToday(d, "photoroom"));
  if (b.calls_planned > left) throw new Error(`Only ${left} free sandbox calls are left today; this batch needs ${b.calls_planned}. Select fewer photos.`);
  const text = `Approved sending ${b.photo_ids.length} photo(s) to Photoroom (sandbox) for: ${b.operations.join(", ")}; up to ${b.calls_planned} call(s).`;
  await d.query("UPDATE photo_batches SET status = 'approved', approved_at = now(), approval_text = $2 WHERE id = $1", [id, text]);
  for (const pid of b.photo_ids) {
    await enqueue(d, "photo.segment", { batchId: id, photoId: pid }, { key: `segment:${id}:${pid}`, maxAttempts: 3 });
    await d.query("UPDATE photos SET status = 'queued' WHERE id = $1 AND status = 'uploaded'", [pid]);
  }
  await audit("batch.approved", id, { text });
  revalidatePath("/studio"); redirect(`/studio/batches/${id}`);
}

export async function declineBatch(form: FormData) {
  const id = String(form.get("id"));
  await (await db()).query("UPDATE photo_batches SET status = 'declined' WHERE id = $1 AND status = 'awaiting_approval'", [id]);
  await audit("batch.declined", id);
  redirect("/studio");
}


export async function reviewVersion(form: FormData) {
  const id = String(form.get("version"));
  const verdict = String(form.get("verdict"));
  if (!["acceptable", "needs_correction", "unacceptable"].includes(verdict)) throw new Error("Choose a verdict.");
  const flaws = form.getAll("flaw").map(String).filter((f) => FLAWS.some(([k]) => k === f));
  const note = String(form.get("note") ?? "").slice(0, 1000) || null;
  const reviewer = String(form.get("reviewer") ?? "casey").slice(0, 40);
  const d = await db();
  await d.query("INSERT INTO version_reviews (version_id, reviewer, verdict, flaws, note) VALUES ($1, $2, $3, $4, $5)", [id, reviewer, verdict, flaws, note]);
  if (verdict === "unacceptable") await d.query("UPDATE photo_versions SET review = 'rejected', reviewed_at = now() WHERE id = $1", [id]);
  const p = await d.query<{ photo_id: string }>("SELECT photo_id FROM photo_versions WHERE id = $1", [id]);
  revalidatePath(`/studio/photos/${p[0]?.photo_id}`); revalidatePath("/studio/report");
}
