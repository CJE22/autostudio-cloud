"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { importTestSet } from "@/lib/photo/library";
import { batchEligible, externalAllowed, skipByTriage, type PhotoRow } from "@/lib/photo/policy";
import { typeSettled as settledType } from "@/lib/photo/classify";
import { photoroomIsSandbox, isSet } from "@/lib/env";
import { freeCallsThisMonth, freeCallsToday, limits, SANDBOX_MONTHLY_FREE } from "@/lib/spend";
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

async function eligible(d: Awaited<ReturnType<typeof db>>, kind: "exterior" | "interior" | "reflection", p: PhotoRow & { shot_type?: string | null; shot_type_source?: string | null; shot_type_confidence?: number | null }) {
  return batchEligible(kind, p, await externalAllowed(d, p), settledType({ shot_type: p.shot_type ?? null, shot_type_source: p.shot_type_source ?? null, shot_type_confidence: p.shot_type_confidence ?? null }));
}

/** Step 1 of sending photos out: build a batch that shows exactly what would be sent. Nothing is sent here. */
export async function prepareBatch(form: FormData) {
  const ids = form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  if (!ids.length) throw new Error("Select at least one photo.");
  const withShadow = form.get("ai_shadow") === "on";
  const d = await db();
  const photos = await d.query<PhotoRow>("SELECT * FROM photos WHERE id = ANY($1::uuid[])", [ids]);
  const ok: string[] = [];
  for (const p of photos) if ((await eligible(d, "exterior", p)).ok) ok.push(p.id);
  if (!ok.length) throw new Error("None of the selected photos may be sent (not authorized, not a confirmed exterior, needs no editing, or marked Retake).");
  const masked = await d.query<{ photo_id: string }>("SELECT photo_id FROM masks WHERE provider = 'photoroom' AND photo_id = ANY($1::uuid[])", [ok]);
  const calls = ok.length - masked.length + (withShadow ? ok.length : 0);
  const r = await d.query<{ id: string }>(
    `INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id`,
    [ok, withShadow ? ["segment", "edit_ai_shadow"] : ["segment"], calls, photoroomIsSandbox()]);
  await audit("batch.prepared", r[0].id, { photos: ok.length, calls });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Free sandbox comparison of Photoroom's documented shadow styles (3 watermarked results per photo). Nothing is sent here. */
export async function prepareShadowStyleBatch(form: FormData) {
  const { SHADOW_STYLES } = await import("@/lib/providers/photoroom");
  const ids = form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  if (!ids.length) throw new Error("Select at least one photo.");
  if (ids.length > 8) throw new Error("Select at most 8 photos for a shadow-style comparison.");
  const d = await db();
  const photos = await d.query<PhotoRow>("SELECT * FROM photos WHERE id = ANY($1::uuid[])", [ids]);
  const ok: string[] = [];
  for (const p of photos) if ((await eligible(d, "exterior", p)).ok) ok.push(p.id);
  if (!ok.length) throw new Error("None of the selected photos can be used (not authorized for outside services, or marked Retake).");
  // every documented style, transparent, reused for all studios (style_test); the older flat-gray comparison stays readable
  const styles = Object.keys(SHADOW_STYLES).map((k) => `style_test:${k}`);
  const masked = await d.query<{ photo_id: string }>("SELECT photo_id FROM masks WHERE provider = 'photoroom' AND photo_id = ANY($1::uuid[])", [ok]);
  const calls = ok.length - masked.length + ok.length * styles.length;
  const r = await d.query<{ id: string }>(
    `INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id`,
    [ok, ["segment", ...styles], calls, photoroomIsSandbox()]);
  await audit("batch.prepared", r[0].id, { photos: ok.length, calls, kind: "shadow_styles" });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Re-runs the free local photo check on every photo that has an outline ($0, nothing is sent). */
export async function rescreenAll() {
  const d = await db();
  const rows = await d.query<{ id: string }>("SELECT DISTINCT photo_id id FROM masks");
  for (const r of rows) await enqueue(d, "photo.screen", { photoId: r.id }, { key: `screen:manual:${r.id}:${Date.now()}`, maxAttempts: 1 });
  revalidatePath("/studio");
}

/** Step 2: your explicit approval. Only now are jobs queued that send the listed photos. */
export async function approveBatch(form: FormData) {
  const id = String(form.get("id"));
  // a refusal is shown on the batch page (not as an error screen), so it is clear the approval did not go through
  const refuse = (msg: string): never => redirect(`/studio/batches/${id}?error=${encodeURIComponent(msg)}`);
  if (form.get("confirm") !== "on") refuse("Tick the confirmation box to approve.");
  if (!isSet("PHOTOROOM_API_KEY") || !photoroomIsSandbox()) refuse("A Photoroom sandbox key is required. Paid usage is not activated.");
  const d = await db();
  const b = (await d.query<{ status: string; photo_ids: string[]; operations: string[]; calls_planned: number }>(
    "SELECT status, photo_ids, operations, calls_planned FROM photo_batches WHERE id = $1", [id]))[0];
  if (!b || b.status !== "awaiting_approval") refuse("This batch is not waiting for approval.");
  if ((await d.query<{ mode: string }>("SELECT mode FROM photo_batches WHERE id = $1", [id]))[0]?.mode !== "sandbox") refuse("Not a sandbox batch.");
  // calls beyond today's free 100 wait for the next day's free allowance (see the job runner); the month's 1,000 must cover the batch
  const monthLeft = SANDBOX_MONTHLY_FREE - (await freeCallsThisMonth(d, "photoroom"));
  if (b.calls_planned > monthLeft) refuse(`Only ${monthLeft} free sandbox calls are left this month; this batch needs ${b.calls_planned}. Select fewer photos.`);
  const todayLeft = Math.max(0, ((await limits(d, "photoroom")).daily_free_calls ?? 0) - (await freeCallsToday(d, "photoroom")));
  const text = `Approved sending ${b.photo_ids.length} photo(s) to Photoroom (sandbox) for: ${b.operations.join(", ")}; up to ${b.calls_planned} call(s)` +
    (b.calls_planned > todayLeft ? ` (${todayLeft} today, the rest with the next days' free allowance).` : ".");
  await d.query("UPDATE photo_batches SET status = 'approved', approved_at = now(), approval_text = $2 WHERE id = $1", [id, text]);
  const nativeOnly = b.operations.some((o) => o.startsWith("native:")) && !b.operations.includes("segment");
  for (const pid of b.photo_ids) {
    if (nativeOnly) await enqueue(d, "photo.sandbox_full", { batchId: id, photoId: pid }, { key: `sandbox_full:${id}:${pid}`, maxAttempts: 2 });
    else await enqueue(d, "photo.segment", { batchId: id, photoId: pid }, { key: `segment:${id}:${pid}`, maxAttempts: 3 });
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
  const v = (await d.query<{ photo_id: string; sandbox: boolean; checks: { verdict?: string; flags?: { code?: string; severity?: string }[] }; params: { maskId?: string; maskProvider?: string } }>(
    "SELECT photo_id, sandbox, checks, params FROM photo_versions WHERE id = $1", [id]))[0];
  if (!v) throw new Error("Result not found.");
  // measured review effort: from opening the photo page to this decision (capped at 30 min: a forgotten tab is not review time)
  const opened = Number(form.get("opened_at") ?? 0);
  const reviewMs = opened > 0 ? Math.min(30 * 60_000, Math.max(0, Date.now() - opened)) : null;
  const flagged = (v.checks?.flags ?? []).some((f) => f.code !== "sandbox_watermark" && (f.severity === "critical" || f.severity === "warning"))
    || (await d.query("SELECT 1 FROM outline_checks WHERE photo_id = $1 AND model = 'rfdetr-seg-medium' AND cardinality(flags) > 0", [v.photo_id])).length > 0;
  // a watermarked sandbox result is a TEST: you can judge how it looks, but it is never approved for delivery
  const testOnly = v.sandbox;
  const confirmed = form.get("components_present") === "yes";
  if (verdict === "acceptable") {
    const { approvalBlockers } = await import("@/lib/photo/approval");
    // when was the outline this result was built from made?
    const mask = (await d.query<{ created_at: string }>(
      "SELECT created_at FROM masks WHERE (id::text = $2) OR (photo_id = $1 AND provider = $3) ORDER BY (id::text = $2) DESC LIMIT 1",
      [v.photo_id, v.params?.maskId ?? "", v.params?.maskProvider ?? ""]))[0];
    const missing = await d.query<{ component: string; created_at: string }>("SELECT component, created_at FROM missing_components WHERE photo_id = $1 AND resolved_at IS NULL", [v.photo_id]);
    const dmg = (await d.query<{ damaged: string | null }>("SELECT triage->>'damaged' damaged FROM photos WHERE id = $1", [v.photo_id]))[0]?.damaged ?? null;
    const checks = testOnly ? { ...v.checks, verdict: (v.checks?.flags ?? []).some((f) => f.severity === "critical" && f.code !== "sandbox_watermark") ? v.checks?.verdict : undefined,
      flags: (v.checks?.flags ?? []).filter((f) => f.code !== "sandbox_watermark") } : v.checks;
    const { ruleStatus } = await import("@/lib/photo/qc");
    const holdRule = (await ruleStatus(d, "approval.acknowledge_flags")) === "enabled";
    const why = approvalBlockers({ flaws, checks, confirmed, damaged: dmg, holdRule, flagsChecked: form.get("flags_checked") === "yes",
      missing: missing.map((m) => ({ component: m.component, rebuilt: !!mask && new Date(mask.created_at) > new Date(m.created_at) })) });
    if (why.length) throw new Error(`This result cannot be approved: ${why.join("; ")}.`);
    if (missing.length && confirmed) await d.query("UPDATE missing_components SET resolved_version_id = $2, resolved_at = now() WHERE photo_id = $1 AND resolved_at IS NULL", [v.photo_id, id]);
  }
  if (flaws.includes("missing_part"))
    await d.query("INSERT INTO missing_components (photo_id, component, source, note) VALUES ($1, 'part (see note)', 'review', $2)", [v.photo_id, note]);
  await d.query("INSERT INTO version_reviews (version_id, reviewer, verdict, flaws, note, review_ms, flagged) VALUES ($1, $2, $3, $4, $5, $6, $7)", [id, reviewer, verdict, flaws, note, reviewMs, flagged]);
  if (verdict === "unacceptable") await d.query("UPDATE photo_versions SET review = 'rejected', reviewed_at = now() WHERE id = $1", [id]);
  if (verdict === "acceptable" && !testOnly) await d.query("UPDATE photo_versions SET review = 'approved', reviewed_at = now() WHERE id = $1", [id]);
  const p = await d.query<{ photo_id: string }>("SELECT photo_id FROM photo_versions WHERE id = $1", [id]);
  // AutoLearn memory: a mistake you rejected earlier on this photo and now see fixed becomes a regression case;
  // every future profile must keep it fixed before it can be activated
  if (verdict === "acceptable" && p[0]) {
    const bad = await d.query<{ version_id: string; flaws: string[]; note: string | null }>(
      `SELECT r.version_id, r.flaws, r.note FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id
       WHERE v.photo_id = $1 AND r.verdict <> 'acceptable' AND r.version_id <> $2
         AND NOT EXISTS (SELECT 1 FROM regression_cases c WHERE c.bad_version_id = r.version_id) ORDER BY r.created_at DESC LIMIT 1`, [p[0].photo_id, id]);
    if (bad[0]) await d.query("INSERT INTO regression_cases (photo_id, flaws, note, bad_version_id, fixed_version_id) VALUES ($1, $2, $3, $4, $5)",
      [p[0].photo_id, bad[0].flaws, bad[0].note, bad[0].version_id, id]);
  }
  revalidatePath(`/studio/photos/${p[0]?.photo_id}`); revalidatePath("/studio/report");
  const back = String(form.get("back") ?? ""); if (/^\/studio\/simple\?tag=gallery%3A[a-z0-9-]+$/.test(back)) redirect(back);
  if (form.get("next") === "1") { const { nextForReview } = await import("@/lib/photo/review-queue"); const n = await nextForReview(d, p[0]?.photo_id);
    redirect(n ? `/studio/photos/${n}?queue=1` : "/studio/report"); }
}

/** Live free-trial test: prepares (does not send) a batch of at most 4 free images. */
const LIVE_TRIAL_MAX_CALLS = 4;
export async function prepareLiveTrialBatch(form: FormData) {
  const { plannedCalls } = await import("@/lib/photo/live-trial");
  const { TEST_TYPES, PADDED_TEST_BATCH_ID, VALIDATION_BATCH_ID } = await import("@/lib/providers/photoroom-live");
  const type = String(form.get("live_test") ?? "compare");
  const ops = TEST_TYPES[type];
  if (!ops) throw new Error("Unknown live-trial test type.");
  const ids = form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  if (!ids.length) throw new Error("Select the photos for the live-trial test.");
  if (ids.length * ops.length > LIVE_TRIAL_MAX_CALLS) throw new Error(`A live-trial batch uses at most ${LIVE_TRIAL_MAX_CALLS} free images (${ops.length} per photo).`);
  const d = await db();
  const photos = await d.query<PhotoRow>("SELECT * FROM photos WHERE id = ANY($1::uuid[])", [ids]);
  for (const p of photos) {
    const e = await eligible(d, "exterior", p);
    if (!e.ok) throw new Error(`${p.original_name} cannot be sent: ${e.reason}.`);
  }
  // paid/free-trial credits only for photos that passed the free photo check
  for (const p of photos as (PhotoRow & { screening?: { verdict?: string; issues?: { label: string; severity: string }[] } | null })[]) {
    if (!p.screening) throw new Error(`${p.original_name} has not had the free photo check yet (it needs a free sandbox outline first).`);
    if (p.screening.verdict === "retake") throw new Error(`${p.original_name} is marked "Retake photo": ${(p.screening.issues ?? []).filter((i) => i.severity === "retake").map((i) => i.label).join("; ")}. No credits are used on it.`);
  }
  const ordered = ids.filter((x) => photos.some((p) => p.id === x));
  const calls = plannedCalls({ photo_ids: ordered, operations: ops }).length;
  // the padded-shadow test uses one fixed batch id (it is the only batch the one-off plan exception may cover, if you tick it)
  const exists = async (id: string) => (await d.query("SELECT 1 FROM photo_batches WHERE id = $1", [id])).length > 0;
  const fixedId = type !== "padded" ? null : !(await exists(PADDED_TEST_BATCH_ID)) ? PADDED_TEST_BATCH_ID : !(await exists(VALIDATION_BATCH_ID)) ? VALIDATION_BATCH_ID : null;
  const r = await d.query<{ id: string }>(
    `INSERT INTO photo_batches (id, provider, photo_ids, operations, calls_planned, sandbox, mode, shadow_style) VALUES (COALESCE($4::uuid, gen_random_uuid()), 'photoroom', $1, $2, $3, false, 'live_trial', $5) RETURNING id`,
    [ordered, ops, calls, fixedId, await currentShadowStyle(d)]);
  await audit("live_trial.prepared", r[0].id, { photos: ordered.length, calls });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Your explicit approval of ONE live-trial batch. Re-checks the account now; arms live processing for this batch
 *  only; the batch switches it off when it ends. */
export async function approveLiveTrialBatch(form: FormData) {
  const { getAccount, evaluateTrial, UNKNOWN_PLAN_EXCEPTION_BATCHES } = await import("@/lib/providers/photoroom-live");
  const { arm } = await import("@/lib/photo/live-trial");
  const id = String(form.get("id"));
  if (form.get("confirm") !== "on" || form.get("no_payment") !== "on" || form.get("no_retry") !== "on") throw new Error("Tick all three confirmation boxes to approve.");
  if (!isSet("PHOTOROOM_LIVE_TRIAL_KEY")) throw new Error("Save the live-trial key in Settings first.");
  const d = await db();
  const b = (await d.query<{ status: string; mode: string; photo_ids: string[]; operations: string[]; calls_planned: number }>(
    "SELECT status, mode, photo_ids, operations, calls_planned FROM photo_batches WHERE id = $1", [id]))[0];
  if (!b || b.mode !== "live_trial" || b.status !== "awaiting_approval") throw new Error("This live-trial batch is not waiting for approval.");
  const l = await limits(d, "photoroom");
  if (l.monthly_limit_usd !== 0) throw new Error("Photoroom's monthly spending limit must be $0 for a live-trial batch.");
  const a = await getAccount(fetch);
  const exception = form.get("unknown_plan") === "on" && UNKNOWN_PLAN_EXCEPTION_BATCHES.has(id) && a.plan === "unknown";
  if (a.plan === "unknown" && form.get("unknown_plan") === "on" && !UNKNOWN_PLAN_EXCEPTION_BATCHES.has(id)) throw new Error("The unknown-plan exception was authorized for one specific batch only.");
  const ev = evaluateTrial(a, b.calls_planned, { allowUnknownPlan: exception });
  await d.query("UPDATE live_trial_state SET last_account = $1, last_account_at = now() WHERE id", [JSON.stringify({ ...a.raw, evaluation: ev })]);
  if (!ev.ok) throw new Error(`Not approved: ${ev.reasons.join(" ")}`);
  const text = `Approved LIVE free-trial use: ${b.photo_ids.length} photo(s), exactly ${b.calls_planned} call(s) (${b.operations.join(", ")}), `
    + `plan "${a.plan}", ${a.available} of ${a.subscription} free images available at approval. No retries; stops automatically when done.`;
  const attestation = "Confirmed in the Photoroom dashboard: no payment method and no paid plan on this account."
    + (exception ? " One-off exception authorized for this batch only: Photoroom's plan name \"unknown\" with exactly 10 trial images and no balance." : "");
  await d.query(`UPDATE photo_batches SET status = 'approved', approved_at = now(), approval_text = $2, account_check = $3, attestation = $4, unknown_plan_exception = $5 WHERE id = $1`,
    [id, text, JSON.stringify({ account: a.raw, plan: a.plan }), attestation, exception]);
  await arm(d, id);
  await enqueue(d, "photo.live_trial", { batchId: id }, { key: `live_trial:${id}`, maxAttempts: 1 });
  await audit("live_trial.approved", id, { text, attestation });
  revalidatePath("/studio"); revalidatePath("/settings"); redirect(`/studio/batches/${id}`);
}

/** Re-runs the local analysis of a finished live-trial batch with the current engine ($0, nothing is sent). */
export async function rerunLiveAnalysis(form: FormData) {
  const id = String(form.get("id"));
  const d = await db();
  const b = (await d.query<{ mode: string; status: string; photo_ids: string[] }>("SELECT mode, status, photo_ids FROM photo_batches WHERE id = $1", [id]))[0];
  if (!b || b.mode !== "live_trial" || b.status !== "done") throw new Error("Only a finished live-trial batch can be re-analysed.");
  const run = Date.now();
  for (const pid of b.photo_ids) await enqueue(d, "photo.live_analysis", { batchId: id, photoId: pid, run }, { key: `live_analysis:${id}:${pid}:${run}`, maxAttempts: 1 });
  await audit("live_trial.reanalysed", id, { run });
  redirect(`/studio/batches/${id}`);
}

/** Undo one v4 correction for a photo: rebuilds the hybrid from the same saved Photoroom results with that correction
 *  switched off ($0, nothing is sent). The corrected version stays; the new one is added next to it. */
export async function rebuildWithoutCorrection(form: FormData) {
  const photoId = String(form.get("photo")), batchId = String(form.get("batch"));
  const which = String(form.get("which")), padId = String(form.get("pad") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(photoId) || !/^[0-9a-f-]{36}$/.test(batchId) || !["glass", "fringe", "both", "ground_v51"].includes(which)) throw new Error("Invalid request.");
  // ground_v51: undo only the v5.1 ground-shadow changes (back to the v4 shade copied from the photo)
  const corrections = which === "ground_v51" ? { groundShade: "photo" as const, speckles: false, edgeShadow: false }
    : { glass: which === "fringe" ? undefined : false, fringe: which === "glass" ? undefined : false };
  const run = Date.now();
  const d = await db();
  await enqueue(d, "photo.live_analysis", { batchId, photoId, run, corrections, ...(/^[0-9a-f-]{36}$/.test(padId) ? { padId } : {}) }, { key: `live_analysis:${batchId}:${photoId}:${run}`, maxAttempts: 1 });
  await audit("hybrid.correction_reverted", photoId, { which, batchId });
  redirect(`/studio/photos/${photoId}`);
}

async function currentShadowStyle(d: Awaited<ReturnType<typeof db>>): Promise<string> {
  const { SHADOW_STYLES } = await import("@/lib/providers/photoroom");
  const r = await d.query<{ value: string }>("SELECT value FROM app_settings WHERE key = 'shadow_style'");
  const v = r[0]?.value;
  return typeof v === "string" && SHADOW_STYLES[v] ? v : "auto";
}

/** Chooses which of Photoroom's documented shadow styles future batches use. Changes nothing already prepared. */
export async function setShadowStyle(form: FormData) {
  const { SHADOW_STYLES } = await import("@/lib/providers/photoroom");
  const v = String(form.get("style"));
  if (!SHADOW_STYLES[v]) throw new Error("Unknown shadow style.");
  await (await db()).query("INSERT INTO app_settings (key, value) VALUES ('shadow_style', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()", [JSON.stringify(v)]);
  await audit("settings.shadow_style", "shadow_style", { style: v });
  revalidatePath("/studio"); revalidatePath("/settings");
}

/** Downloads the dealer-lot validation library from Wikimedia Commons (openly licensed, attribution kept, each file
 *  checked against its published SHA-1). Only when you click it. Nothing is sent anywhere. */
export async function importDealerLotLibrary() {
  const { importDealerLotSet } = await import("@/lib/photo/library");
  const d = await db();
  const r = await importDealerLotSet(d, fetch);
  await audit("photos.import_dealer_lot_set", "library", r);
  await d.query("INSERT INTO notifications (level, title, body, link) VALUES ($1, $2, $3, '/studio')",
    [r.failed.length ? "attention" : "info", `Dealer-lot library: ${r.added} added, ${r.existing} already here`, r.failed.length ? `${r.failed.length} could not be downloaded or did not match: ${r.failed.slice(0, 5).join("; ")}` : null]);
  revalidatePath("/studio");
}

/** Free sandbox test batch: full pipeline (same request as live, watermarked) and/or Photoroom AI environments. */
export async function prepareSandboxTestBatch(form: FormData) {
  const { ENVIRONMENTS } = await import("@/lib/providers/photoroom");
  const ids = form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  if (!ids.length) throw new Error("Select at least one photo.");
  const full = form.get("full_test") === "on";
  const envs = form.getAll("environment").map(String).filter((e) => ENVIRONMENTS[e]);
  if (!full && !envs.length) throw new Error("Choose the full pipeline test and/or at least one environment.");
  const d = await db();
  const photos = await d.query<PhotoRow>("SELECT * FROM photos WHERE id = ANY($1::uuid[])", [ids]);
  const ok: string[] = [];
  for (const p of photos) if ((await eligible(d, "exterior", p)).ok) ok.push(p.id);
  if (!ok.length) throw new Error("None of the selected photos can be used (not authorized for outside services, or marked Retake).");
  const masked = await d.query<{ photo_id: string }>("SELECT photo_id FROM masks WHERE provider = 'photoroom' AND photo_id = ANY($1::uuid[])", [ok]);
  const ops = ["segment", ...(full ? ["full_test"] : []), ...envs.map((e) => `environment:${e}`)];
  const calls = ok.length - masked.length + ok.length * (ops.length - 1);
  if (calls > 100) throw new Error(`That is ${calls} free calls; the sandbox allows 100 a day. Select fewer photos or environments.`);
  const r = await d.query<{ id: string }>(
    "INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
    [ok, ops, calls, photoroomIsSandbox()]);
  await audit("batch.prepared", r[0].id, { photos: ok.length, calls, kind: "sandbox_test", ops });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Renders a draft profile on photos that already have Photoroom data ($0, local only), next to the active profile. */
export async function renderProfile(form: FormData) {
  const { profile } = await import("@/lib/photo/profiles");
  const version = Number(form.get("version"));
  const d = await db();
  const prof = await profile(d, version);
  if (!prof) throw new Error("Profile not found.");
  const ids = form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  const pads = await d.query<{ id: string; photo_id: string; batch_id: string; style: string | null; live: boolean }>(
    `SELECT id, photo_id, params->>'batchId' batch_id, params->>'shadowStyle' style, provider LIKE 'photoroom-live-%' live FROM photo_versions
     WHERE provider IN ('photoroom-live-hd-shadow-padded', 'photoroom-sandbox-hd-shadow-padded', 'photoroom-live-hd-shadow-transparent')
       ${ids.length ? "AND photo_id = ANY($1::uuid[])" : ""} ORDER BY photo_id, live DESC, created_at DESC`, ids.length ? [ids] : []);
  // the Photoroom result whose shadow style the profile asks for, per studio (shadow.byBackground), else the default
  const sh = prof.params.shadow ?? {};
  const bgs = prof.params.backgrounds ?? [];
  const wantFor = (bg: string) => sh.byBackground?.[bg] ?? sh.default ?? null;
  const run = Date.now();
  let n = 0;
  for (const photoId of [...new Set(pads.map((p) => p.photo_id))]) {
    const mine = pads.filter((p) => p.photo_id === photoId);
    const groups = new Map<string, string[]>(); // pad id -> studios rendered from it
    for (const bg of bgs.length ? bgs : [""]) {
      const want = wantFor(bg);
      const pad = (want && mine.find((p) => p.style === want)) || mine.find((p) => !p.style || p.style === "auto") || mine[0];
      groups.set(pad.id, [...(groups.get(pad.id) ?? []), bg]);
    }
    for (const [padId, only] of groups) {
      const pad = mine.find((p) => p.id === padId)!;
      await enqueue(d, "photo.live_analysis", { batchId: pad.batch_id, photoId, run: run + n, profileVersion: version, padId,
        ...(only[0] ? { onlyBackgrounds: only } : {}) }, { key: `profile:${version}:${photoId}:${padId}:${run}`, maxAttempts: 1 });
      n++;
    }
  }
  await audit("profile.render", String(version), { jobs: n });
  revalidatePath("/studio/profiles");
}

/** Activates a profile: a draft only after validation (see profiles page); an earlier profile at any time (undo). */
export async function activateProfile(form: FormData) {
  const { activate } = await import("@/lib/photo/profiles");
  const v = Number(form.get("version"));
  await activate(await db(), v);
  await audit("profile.activate", String(v), {});
  revalidatePath("/studio/profiles"); revalidatePath("/studio");
}

/** Your category for a photo (overrides the automatic one) and whether the free photo check judged it correctly. */
export async function setPhotoCategory(form: FormData) {
  const id = String(form.get("photo")), cat = String(form.get("category") ?? "");
  const fb = String(form.get("screening_feedback") ?? "");
  const d = await db();
  if (cat) await d.query("UPDATE photos SET category = $2 WHERE id = $1", [id, cat === "auto" ? null : cat]);
  if (fb) await d.query("UPDATE photos SET screening_feedback = $2 WHERE id = $1", [id, fb === "clear" ? null : fb]);
  revalidatePath(`/studio/photos/${id}`); revalidatePath("/studio");
}

/** Individual change: a new draft that is the version in use with ONE part (framing, studios or shadow style) taken
 *  from another version. Lets you keep or undo single changes instead of whole versions. */
export async function draftWithPart(form: FormData) {
  const { activeProfile, profile } = await import("@/lib/photo/profiles");
  const d = await db();
  const from = await profile(d, Number(form.get("from")));
  const part = String(form.get("part")) as "framing" | "backgrounds" | "shadow";
  if (!from || !["framing", "backgrounds", "shadow"].includes(part)) throw new Error("Choose a version and a part.");
  const base = await activeProfile(d);
  const params = { ...base.params, [part]: from.params[part] };
  const next = ((await d.query<{ m: number }>("SELECT max(version)::int m FROM photo_profiles"))[0]?.m ?? 5) + 1;
  await d.query(`INSERT INTO photo_profiles (version, name, params, status, based_on, reason, design_photo_ids) VALUES ($1, $2, $3, 'draft', $4, $5, $6)`,
    [next, `v${next}: v${base.version} with ${part} from v${from.version}`, JSON.stringify(params), base.version,
      `Only one change: ${part} taken from v${from.version}.`, from.design_photo_ids]);
  await audit("profile.draft", String(next), { base: base.version, part, from: from.version });
  revalidatePath("/studio/profiles");
}

/** Re-runs the local analysis + studio renders of a sandbox style-test batch with the current engine, from the
 *  Photoroom results already saved ($0, nothing is sent). Earlier renders are kept; the newest are shown. */
export async function rerunStyleAnalysis(form: FormData) {
  const id = String(form.get("id"));
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Invalid batch.");
  const { SHADOW_STYLES } = await import("@/lib/providers/photoroom");
  const d = await db();
  const pads = await d.query<{ id: string; photo_id: string; params: { shadowStyle?: string } }>(
    "SELECT id, photo_id, params FROM photo_versions WHERE provider = 'photoroom-sandbox-hd-shadow-padded' AND params->>'batchId' = $1", [id]);
  if (!pads.length) throw new Error("This batch has no saved Photoroom style results yet.");
  const draft = (await d.query<{ version: number }>("SELECT max(version)::int version FROM photo_profiles WHERE status = 'draft'"))[0]?.version;
  const stamp = Date.now();
  for (const p of pads) {
    const run = stamp * 10 + Math.max(0, Object.keys(SHADOW_STYLES).indexOf(p.params.shadowStyle ?? "auto")) + 1;
    await enqueue(d, "photo.live_analysis", { batchId: id, photoId: p.photo_id, padId: p.id, run, ...(draft ? { profileVersion: draft } : {}) },
      { key: `live_analysis:${id}:${p.id}:${stamp}`, maxAttempts: 1, priority: 5 });
  }
  redirect(`/studio/batches/${id}`);
}

/** AutoLearn: a new draft = the given draft with exactly one suggested change (still needs validation and your OK). */
export async function draftFromSuggestion(form: FormData) {
  const { profile } = await import("@/lib/photo/profiles");
  const d = await db();
  const from = await profile(d, Number(form.get("from")));
  let change: Record<string, unknown>;
  try { change = JSON.parse(String(form.get("params"))); } catch { throw new Error("Invalid suggestion."); }
  const keys = Object.keys(change);
  if (!from || keys.length !== 1 || !["shadow", "framing"].includes(keys[0])) throw new Error("Invalid suggestion.");
  const k = keys[0] as "shadow" | "framing";
  const params = { ...from.params, [k]: { ...((from.params as Record<string, Record<string, unknown>>)[k] ?? {}), ...(change[k] as Record<string, unknown>) } };
  const next = ((await d.query<{ m: number }>("SELECT max(version)::int m FROM photo_profiles"))[0]?.m ?? 6) + 1;
  const label = String(form.get("label") ?? k).slice(0, 120);
  await d.query(`INSERT INTO photo_profiles (version, name, params, status, based_on, reason, design_photo_ids) VALUES ($1, $2, $3, 'draft', $4, $5, $6)`,
    [next, `v${next}: v${from.version} + ${label}`, JSON.stringify(params), from.version, `AutoLearn suggestion from your reviews: ${label}. One change only.`, from.design_photo_ids]);
  await audit("profile.draft", String(next), { from: from.version, suggestion: label });
  revalidatePath("/studio/profiles");
}

/** Gallery harmony ($0, local): re-renders every angle of one set in one studio with the studio horizon pulled toward
 *  the set's median height (75%), so the booth looks like one room while each angle keeps part of its own camera height. */
export async function harmonizeGallery(form: FormData) {
  const tag = String(form.get("tag")), studio = String(form.get("studio"));
  if (!/^gallery:[a-z0-9-]+$/.test(tag) || !/^[a-z0-9-]+$/.test(studio)) throw new Error("Invalid set.");
  const { galleryItems } = await import("@/lib/photo/gallery");
  const d = await db();
  const draft = (await d.query<{ v: number | null }>("SELECT max(version)::int v FROM photo_profiles WHERE status = 'draft'"))[0]?.v ?? null;
  const items = (await galleryItems(d, tag, studio, draft)).filter((i) => i.m && i.versionId);
  if (items.filter((i) => !i.m!.critical).length < 2) throw new Error("Render at least two usable angles of this set first.");
  const hs = items.filter((i) => !i.m!.critical).map((i) => i.m!.horizon).sort((a, b) => a - b), target = hs[Math.floor(hs.length / 2)];
  // one studio light: every angle's floor shadow is brought toward the set's median darkness (shadow only, limited gain)
  const si = items.filter((i) => !i.m!.critical && i.shadow?.intensity).map((i) => i.shadow!.intensity).sort((a, b) => a - b);
  const shadowTarget = si.length >= 2 ? +si[Math.floor(si.length / 2)].toFixed(3) : undefined;
  const run = Date.now();
  for (const [n, i] of items.entries()) {
    const v = (await d.query<{ params: { batchId?: string; padId?: string } }>("SELECT params FROM photo_versions WHERE id = $1", [i.versionId]))[0];
    if (!v?.params.batchId) continue;
    await enqueue(d, "photo.live_analysis", { batchId: v.params.batchId, photoId: i.photoId, run: run + n, ...(draft ? { profileVersion: draft } : {}),
      ...(v.params.padId ? { padId: v.params.padId } : {}), onlyBackgrounds: [studio], horizonFrac: +target.toFixed(3), horizonBlend: 0.75, gallery: tag, ...(shadowTarget ? { shadowTarget } : {}) },
      { key: `harmony:${tag}:${studio}:${i.photoId}:${run}`, maxAttempts: 1, priority: 4 });
  }
  await audit("gallery.harmonize", tag, { studio, target, shadowTarget, photos: items.length });
  redirect(`/studio/galleries?studio=${studio}`);
}

/** Approved jobs that failed only because Photoroom could not be reached (no connection: nothing was sent and no free
 *  call was counted) go back in the queue as the SAME jobs, so nothing is duplicated. Each job still checks its batch
 *  approval and the daily/monthly free allowance when it runs. Timeouts are not resumed (a call may have arrived). */
export async function resumeUnreachable() {
  const d = await db();
  const r = await d.query<{ id: number }>(`UPDATE jobs SET status = 'queued', attempts = 0, run_after = now(), finished_at = NULL,
      last_error = 'resumed after Photoroom was unreachable' WHERE status = 'failed' AND last_error LIKE 'Could not reach Photoroom%'
      AND last_error NOT ILIKE '%timeout%' AND last_error NOT ILIKE '%abort%' RETURNING id`);
  await audit("jobs.resume_unreachable", "jobs", { count: r.length });
  redirect("/studio/report");
}

/** Your photo type for a photo (exterior or which interior view). It decides the process; yours always wins. */
export async function setShotType(form: FormData) {
  const { SHOT_TYPES } = await import("@/lib/photo/classify");
  const id = String(form.get("photo")), t = String(form.get("shot_type") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id) || !(SHOT_TYPES as readonly string[]).includes(t)) throw new Error("Choose a photo type.");
  const d = await db();
  await d.query("UPDATE photos SET shot_type = $2, shot_type_source = 'manual', shot_type_confidence = 1, shot_type_reason = 'set by you' WHERE id = $1", [id, t]);
  await audit("photo.shot_type", id, { type: t });
  revalidatePath(`/studio/photos/${id}`); revalidatePath("/studio/galleries"); revalidatePath("/studio/simple"); revalidatePath("/clients", "layout");
}

/** Interior test batch: two outlines per interior photo (Photoroom default segmentation + text-guided interior
 *  outline, sandbox). Only photos whose type is set (by you or confidently) and is not exterior. Waits for approval. */
export async function prepareInteriorBatch(form: FormData) {
  const ids = form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  const d = await db();
  const photos = await d.query<PhotoRow & { shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null }>(
    "SELECT * FROM photos WHERE id = ANY($1::uuid[])", [ids]);
  const ok: string[] = [], skipped: string[] = [];
  for (const p of photos) {
    if (!(await eligible(d, "interior", p)).ok) { skipped.push(p.original_name); continue; } // incl. close-ups: never edited, no calls
    ok.push(p.id);
  }
  if (!ok.length) throw new Error("None of the selected photos is a confirmed interior photo allowed for outside services.");
  const have = await d.query<{ photo_id: string; provider: string }>("SELECT photo_id, provider FROM masks WHERE provider IN ('photoroom', 'photoroom-interior') AND photo_id = ANY($1::uuid[])", [ok]);
  const calls = ok.reduce((n, id) => n + (have.some((m) => m.photo_id === id && m.provider === "photoroom") ? 0 : 1) + (have.some((m) => m.photo_id === id && m.provider === "photoroom-interior") ? 0 : 1), 0);
  const r = await d.query<{ id: string }>(
    "INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
    [ok, ["segment", "interior_outline"], calls, photoroomIsSandbox()]);
  await audit("batch.prepared", r[0].id, { photos: ok.length, calls, kind: "interior_test", skipped });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Crowded-lot research batch: one "main vehicle only" outline per exterior photo whose check found other vehicles
 *  or objects attached to the outline. Waits for your approval. */
export async function preparePrimaryOutlineBatch() {
  throw new Error("Retired: Photoroom's text-guided outlines failed every test (reflections 15/15, main vehicle 20/20). Nothing was prepared.");
  const d = await db();
  // realistic crowded-lot cases: other vehicles/objects attached to the outline, vehicles cut off by the frame,
  // objects touching tyres, a known missing thin antenna, plus a few wheel-stopper photos from the Kia Ray hold-out set
  const rows = await d.query<PhotoRow & { why: string }>(
    `SELECT DISTINCT ON (p.id) p.*, CASE
        WHEN EXISTS (SELECT 1 FROM missing_components m WHERE m.photo_id = p.id AND m.resolved_at IS NULL) THEN 'thin antenna missing'
        WHEN v.checks::text ~ '"ground_object"' THEN 'object touching a tyre'
        WHEN v.checks::text ~ '"second_vehicle"' THEN 'second vehicle in the outline'
        WHEN v.checks::text ~ '"extra_objects"' THEN 'other vehicles/objects attached'
        WHEN v.checks::text ~ '"vehicle_cut_off"' THEN 'vehicle cut off / overlapping'
        ELSE 'wheel stopper beside the tyre (hold-out)' END why
     FROM photos p LEFT JOIN photo_versions v ON v.photo_id = p.id
     WHERE p.shot_type = 'exterior' AND NOT EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom-primary') AND (
       v.checks::text ~ '"(second_vehicle|extra_objects|vehicle_cut_off|ground_object)"'
       OR EXISTS (SELECT 1 FROM missing_components m WHERE m.photo_id = p.id AND m.resolved_at IS NULL)
       OR p.original_name IN ('Kia Ray 1.0 Prestige TAM PE2 Clear White (41).jpg', 'Kia Ray 1.0 Prestige TAM PE2 Clear White (44).jpg',
                              'Kia Ray 1.0 Prestige TAM PE2 Clear White (46).jpg', 'Kia Ray 1.0 Prestige TAM PE2 Clear White (49).jpg'))
     ORDER BY p.id`);
  const ok: string[] = []; let calls = 0;
  for (const p of rows) {
    if (!(await eligible(d, "exterior", p)).ok) continue;
    const hasMask = (await d.query("SELECT 1 FROM masks WHERE photo_id = $1 AND provider = 'photoroom'", [p.id])).length > 0;
    ok.push(p.id); calls += hasMask ? 1 : 2; // the normal outline is reused when it exists; otherwise one more call
  }
  if (!ok.length) throw new Error("No suitable exterior photo was found.");
  const r = await d.query<{ id: string }>(
    "INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
    [ok, ["segment", "primary_outline"], calls, photoroomIsSandbox()]);
  await audit("batch.prepared", r[0].id, { photos: ok.length, calls, kind: "primary_outline_test", reasons: rows.map((x) => x.why) });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Reflection research batch: one text-guided "reflection" outline per interior photo that has glass and already
 *  has both interior outlines (so the default outline step makes no new call). Waits for your approval. */
export async function prepareReflectionBatch() {
  throw new Error("Retired: Photoroom's text-guided outlines failed every test (reflections 15/15, main vehicle 20/20). Nothing was prepared.");
  const d = await db();
  const rows = await d.query<PhotoRow & { shot_type: string }>(
    `SELECT p.* FROM photos p WHERE p.shot_type IS NOT NULL AND p.shot_type <> 'exterior' AND p.shot_type_source = 'manual'
       AND p.shot_type NOT IN ('instrument_cluster', 'infotainment', 'engine', 'detail')
       AND EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom-interior')
       AND EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom')
       AND NOT EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom-reflection') ORDER BY p.original_name`);
  const ok: string[] = [];
  for (const p of rows) if ((await eligible(d, "reflection", p)).ok) ok.push(p.id);
  if (!ok.length) throw new Error("No interior photo is ready for the reflection test.");
  const r = await d.query<{ id: string }>(
    "INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
    [ok, ["segment", "interior_reflection"], ok.length, photoroomIsSandbox()]);
  await audit("batch.prepared", r[0].id, { photos: ok.length, calls: ok.length, kind: "reflection_test" });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Photo types for a whole vehicle set at once (your confirmation): one select per photo, saved as set by you. */
export async function setShotTypes(form: FormData) {
  const { SHOT_TYPES } = await import("@/lib/photo/classify");
  const d = await db();
  let n = 0;
  for (const [k, v] of form.entries()) {
    const m = /^type:([0-9a-f-]{36})$/.exec(k); const t = String(v);
    if (!m || !(SHOT_TYPES as readonly string[]).includes(t)) continue;
    await d.query("UPDATE photos SET shot_type = $2, shot_type_source = 'manual', shot_type_confidence = 1, shot_type_reason = 'confirmed by you' WHERE id = $1", [m[1], t]);
    n++;
  }
  await audit("photo.shot_types", String(form.get("tag") ?? ""), { count: n });
  revalidatePath("/studio/galleries");
}

/** $0: re-renders the set's interior photos that already have outlines, in this studio. */
export async function renderInteriors(form: FormData) {
  const tag = String(form.get("tag")), studio = String(form.get("studio"));
  if (!/^gallery:[a-z0-9-]+$/.test(tag) || !/^[a-z0-9-]+$/.test(studio)) throw new Error("Invalid set.");
  const { queueInteriorRenders } = await import("@/lib/jobs/photo-handlers");
  const d = await db();
  const ps = await d.query<{ id: string }>(`SELECT DISTINCT p.id FROM photos p LEFT JOIN masks m ON m.photo_id = p.id AND m.provider IN ('photoroom', 'photoroom-interior')
    WHERE $1 = ANY(p.tags) AND p.shot_type IS NOT NULL AND p.shot_type <> 'exterior' AND p.shot_type_source = 'manual'
      AND (m.id IS NOT NULL OR p.shot_type IN ('instrument_cluster', 'infotainment', 'engine', 'detail'))`, [tag]);
  for (const p of ps) await queueInteriorRenders(d, p.id, [studio]);
  await audit("interior.render", tag, { studio, photos: ps.length });
  redirect(`/studio/galleries?studio=${studio}`);
}

/** $0: every generated-environment result rebuilt from Photoroom's stored image with the current engine. */
export async function rebuildEnvironments() {
  const d = await db();
  const raws = await d.query<{ id: string }>("SELECT id FROM photo_versions WHERE provider = 'photoroom-environment-direct'");
  const run = Date.now();
  for (const r of raws) await enqueue(d, "photo.environment_recompose", { rawVersionId: r.id }, { key: `env_recompose:${r.id}:${run}`, maxAttempts: 1, priority: 2 });
  await audit("environment.rebuild", "all", { count: raws.length });
  redirect("/studio/report");
}

/** Local SigLIP benchmark on every photo whose type you confirmed ($0; downloads the pinned model once). */
export async function runSiglipBenchmark() {
  const d = await db();
  await enqueue(d, "siglip.benchmark", {}, { key: `siglip_bench:${Date.now()}`, maxAttempts: 1, priority: 3 });
  await audit("siglip.benchmark", "all", {});
  redirect("/studio/classify");
}

/** Turns the optional SigLIP engine on or off (photo-type suggestions only; your confirmed types are never changed). */
export async function setSiglipEnabled(form: FormData) {
  const on = form.get("on") === "yes";
  const d = await db();
  await d.query("UPDATE app_settings SET value = jsonb_set(value, '{enabled}', $1::jsonb), updated_at = now() WHERE key = 'siglip'", [JSON.stringify(on)]);
  if (on) { // suggest types for photos still waiting for one
    const rows = await d.query<{ id: string }>("SELECT id FROM photos WHERE shot_type_source IS DISTINCT FROM 'manual'");
    for (const r of rows) await enqueue(d, "siglip.classify", { photoId: r.id }, { key: `siglip_classify:${r.id}:${Date.now()}`, maxAttempts: 2, priority: 4 });
  }
  await audit("siglip.enabled", String(on), {});
  redirect("/studio/classify");
}

/** $0: rebuilds the newest saved Photoroom result of every exterior photo with the current engine (nothing is sent).
 *  Earlier results stay; the newest are shown. Runs in the background at low priority. */
export async function rebuildAllExteriors() {
  const d = await db();
  const pads = await d.query<{ id: string; photo_id: string; batch_id: string }>(
    `SELECT DISTINCT ON (v.photo_id) v.id, v.photo_id, v.params->>'batchId' batch_id FROM photo_versions v JOIN photos p ON p.id = v.photo_id
     WHERE v.provider = 'photoroom-sandbox-hd-shadow-padded' AND p.shot_type = 'exterior' AND v.params->>'batchId' IS NOT NULL
     ORDER BY v.photo_id, v.created_at DESC`);
  const draft = (await d.query<{ version: number }>("SELECT max(version)::int version FROM photo_profiles WHERE status = 'draft'"))[0]?.version;
  const stamp = Date.now();
  for (const p of pads) await enqueue(d, "photo.live_analysis", { batchId: p.batch_id, photoId: p.photo_id, padId: p.id, run: stamp, ...(draft ? { profileVersion: draft } : {}) },
    { key: `live_analysis:all:${p.id}:${stamp}`, maxAttempts: 1, priority: 6 });
  await audit("exteriors.rebuild_all", "all", { count: pads.length });
  redirect("/studio/report");
}

/** $0 local triage of every photo: what it needs (replace background, already fine, no outside, person, retake). */
export async function triageAll() {
  const d = await db();
  const rows = await d.query<{ id: string }>("SELECT id FROM photos");
  const stamp = Date.now();
  for (const r of rows) await enqueue(d, "photo.triage", { photoId: r.id }, { key: `triage:${r.id}:${stamp}`, maxAttempts: 2, priority: 7 });
  await audit("photos.triage_all", "all", { count: rows.length });
  redirect("/studio/galleries");
}

/** Consistent environment across the inventory (on) or leave photos with a suitable studio background alone (off). */
export async function setConsistentEnvironment(form: FormData) {
  const on = form.get("on") === "yes";
  const d = await db();
  await d.query("INSERT INTO app_settings (key, value) VALUES ('triage', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()", [JSON.stringify({ consistent_environment: on })]);
  await audit("triage.consistent_environment", String(on), {});
  await triageAll();
}

/** Re-queues approved jobs that failed because Photoroom throttled the sandbox (HTTP 429): nothing was charged; they
 *  wait until Photoroom's stated time. Same jobs, so nothing is sent twice. */
export async function resumeThrottled() {
  const d = await db();
  const until = (await d.query<{ value: { until?: string } }>("SELECT value FROM app_settings WHERE key = 'photoroom_throttle'"))[0]?.value.until ?? new Date().toISOString();
  const r = await d.query("UPDATE jobs SET status = 'queued', attempts = 0, run_after = $1, finished_at = NULL WHERE status = 'failed' AND last_error LIKE '%HTTP 429%' RETURNING id", [until]);
  await audit("jobs.resume_throttled", "photoroom", { count: r.length, until });
  redirect("/studio/report");
}

/** Applies the types I reviewed by eye (fixtures/holdout-sets.json "truth") to one complete gallery, as confirmed
 *  types, so the whole gallery can go through the workflow. Unlabelled photos are left for you. */
export async function applyReviewedLabels(form: FormData) {
  const slug = String(form.get("gallery") ?? "");
  const fs = await import("node:fs"), path = await import("node:path");
  const truth: Record<string, string> = JSON.parse(fs.readFileSync(path.join(process.cwd(), "fixtures", "holdout-sets.json"), "utf8")).truth ?? {};
  const d = await db();
  const rows = await d.query<{ id: string; original_name: string }>("SELECT id, original_name FROM photos WHERE $1 = ANY(tags)", [`gallery:${slug}`]);
  let n = 0;
  for (const r of rows) {
    const t = truth[r.original_name]; if (!t) continue;
    await d.query("UPDATE photos SET shot_type = $2, shot_type_source = 'manual', shot_type_confidence = 1, shot_type_reason = 'reviewed by eye (gallery test)' WHERE id = $1", [r.id, t]);
    await enqueue(d, "photo.triage", { photoId: r.id }, { key: `triage:${r.id}:${Date.now()}`, maxAttempts: 2, priority: 7 });
    n++;
  }
  await audit("gallery.labels_applied", slug, { count: n });
  redirect("/studio/galleries");
}

/** Independent standard-exterior validation (fixtures/exterior-validation.json: 100 photos, 27 vehicles, never used
 *  for tuning). Applies the by-eye "exterior" types, tags the photos "exterior-set" and prepares batches of at most 50
 *  photos (about 100 free calls each) that WAIT for your approval. Nothing is sent by this action, and it never makes
 *  a second batch for photos that already have one waiting or approved. */
export async function prepareExteriorValidation(form?: FormData) {
  const fs = await import("node:fs"), path = await import("node:path");
  const file = form?.get("set") === "outdoor" ? "outdoor-validation.json" : "exterior-validation.json";
  const set: { selection: string[]; truth: Record<string, string> } = JSON.parse(fs.readFileSync(path.join(process.cwd(), "fixtures", file), "utf8"));
  const d = await db();
  const rows = await d.query<PhotoRow>("SELECT * FROM photos WHERE original_name = ANY($1::text[]) AND 'holdout' = ANY(tags)", [set.selection]);
  const missing = set.selection.filter((t) => !rows.some((r) => r.original_name === t));
  if (missing.length) throw new Error(`${missing.length} photo(s) of the exterior validation set are not imported yet (first: ${missing[0]}). Nothing was prepared.`);
  for (const r of rows) await d.query(`UPDATE photos SET shot_type = $2, shot_type_source = 'manual', shot_type_confidence = 1, shot_type_reason = 'reviewed by eye (exterior validation set)',
    tags = CASE WHEN 'exterior-set' = ANY(tags) THEN tags ELSE array_append(tags, 'exterior-set') END WHERE id = $1`, [r.id, set.truth[r.original_name] ?? "exterior"]);
  const busy = await d.query<{ id: string }>(`SELECT DISTINCT unnest(photo_ids)::text id FROM photo_batches WHERE status IN ('awaiting_approval', 'approved') AND 'full_test' = ANY(operations)`);
  const fresh = (await d.query<PhotoRow>("SELECT * FROM photos WHERE id = ANY($1::uuid[]) ORDER BY original_name", [rows.map((r) => r.id)])).filter((p) => !busy.some((b) => b.id === p.id));
  const ok: PhotoRow[] = [];
  for (const p of fresh) if ((await eligible(d, "exterior", p)).ok) ok.push(p);
  const masks = await d.query<{ photo_id: string }>("SELECT photo_id FROM masks WHERE provider = 'photoroom' AND photo_id = ANY($1::uuid[])", [ok.map((p) => p.id)]);
  // spread vehicles over both parts so each part is a diverse sample on its own
  const order = [...ok].sort((a, b) => a.original_name.localeCompare(b.original_name));
  const parts: PhotoRow[][] = [[], []]; order.forEach((p, i) => parts[i % 2].push(p));
  const made: string[] = [];
  for (const part of parts.filter((x) => x.length)) for (let i = 0; i < part.length; i += 50) {
    const chunk = part.slice(i, i + 50);
    const calls = chunk.reduce((n, p) => n + (masks.some((m) => m.photo_id === p.id) ? 0 : 1) + 1, 0);
    const r = await d.query<{ id: string }>("INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
      [chunk.map((p) => p.id), ["segment", "full_test"], calls, photoroomIsSandbox()]);
    made.push(r[0].id);
  }
  await audit("batch.prepared", file, { kind: "exterior_validation", batches: made, photos: ok.length, skippedBusy: rows.length - fresh.length, notEligible: fresh.length - ok.length });
  redirect(made.length ? `/studio/batches/${made[0]}` : "/studio/galleries");
}

/** Complete-gallery workflow test: two batches waiting for your approval - (1) the exterior and mixed views (full
 *  pipeline), (2) the interior views that can show outside surroundings (dashboard, seats, door panels, cargo,
 *  sunroof). Close-ups and details are never sent: they are returned unchanged. */
export async function prepareGalleryTest(form: FormData) {
  const slug = String(form.get("gallery") ?? "");
  const d = await db();
  const rows = await d.query<PhotoRow & { shot_type: string | null; shot_type_source: string | null }>(
    "SELECT * FROM photos WHERE $1 = ANY(tags) AND shot_type_source = 'manual'", [`gallery:${slug}`]);
  const allowed: typeof rows = [];
  const ext: typeof rows = [], int: typeof rows = [];
  const INT = ["dashboard", "seats_front", "seats_rear", "door_panel", "cargo", "sunroof"];
  for (const p of rows) {
    if ((await eligible(d, "exterior", p)).ok) { ext.push(p); allowed.push(p); }
    else if (INT.includes(p.shot_type ?? "") && (await eligible(d, "interior", p)).ok) { int.push(p); allowed.push(p); }
  }
  const masks = await d.query<{ photo_id: string; provider: string }>("SELECT photo_id, provider FROM masks WHERE photo_id = ANY($1::uuid[])", [allowed.map((p) => p.id)]);
  const has = (id: string, prov: string) => masks.some((m) => m.photo_id === id && m.provider === prov);
  const made: string[] = [];
  if (ext.length) {
    const calls = ext.reduce((n, p) => n + (has(p.id, "photoroom") ? 0 : 1) + 1, 0);
    const r = await d.query<{ id: string }>("INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
      [ext.map((p) => p.id), ["segment", "full_test"], calls, photoroomIsSandbox()]);
    made.push(r[0].id);
  }
  if (int.length) {
    const calls = int.reduce((n, p) => n + (has(p.id, "photoroom") ? 0 : 1) + (has(p.id, "photoroom-interior") ? 0 : 1), 0);
    const r = await d.query<{ id: string }>("INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
      [int.map((p) => p.id), ["segment", "interior_outline"], calls, photoroomIsSandbox()]);
    made.push(r[0].id);
  }
  await audit("batch.prepared", slug, { kind: "gallery_test", batches: made, exterior: ext.length, interior: int.length });
  redirect(made.length ? `/studio/batches/${made[0]}` : "/studio/galleries");
}

/** Mixed views in approved full-pipeline batches whose exterior step never started (routing bug fixed 2026-12-21):
 *  re-runs the outline step, which reuses the saved outline (no call) and queues the approved full test once. */
export async function resumeMixedViews() {
  const d = await db();
  const rows = await d.query<{ batch_id: string; photo_id: string }>(
    `SELECT b.id batch_id, p.id photo_id FROM photo_batches b JOIN photos p ON p.id = ANY(b.photo_ids)
     WHERE b.status IN ('approved', 'running', 'done') AND 'full_test' = ANY(b.operations) AND p.shot_type = 'mixed' AND p.shot_type_source = 'manual'
       AND EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom')
       AND NOT EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND v.provider = 'photoroom-sandbox-hd-shadow-padded')
       AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind = 'photo.sandbox_full' AND j.payload->>'photoId' = p.id::text AND j.payload->>'batchId' = b.id::text)`);
  for (const r of rows) await enqueue(d, "photo.segment", { batchId: r.batch_id, photoId: r.photo_id }, { key: `segment:mixed-resume:${r.batch_id}:${r.photo_id}`, maxAttempts: 1 });
  // approved crowded-lot outlines of exterior photos that were never queued (routing bug fixed 2026-12-21); the job
  // itself refuses to send twice (it reuses an existing outline)
  const prim = await d.query<{ batch_id: string; photo_id: string }>(
    `SELECT b.id batch_id, p.id photo_id FROM photo_batches b JOIN photos p ON p.id = ANY(b.photo_ids)
     WHERE b.status IN ('approved', 'running', 'done') AND 'primary_outline' = ANY(b.operations) AND p.shot_type = 'exterior'
       AND NOT EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom-primary')
       AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind = 'photo.primary_outline' AND j.payload->>'photoId' = p.id::text AND j.payload->>'batchId' = b.id::text)`);
  for (const r of prim) await enqueue(d, "photo.primary_outline", { batchId: r.batch_id, photoId: r.photo_id }, { key: `primary_outline:${r.batch_id}:${r.photo_id}`, maxAttempts: 2 });
  await audit("batch.mixed_resumed", "mixed", { count: rows.length, primaryOutlines: prim.length });
  redirect("/studio/report");
}

/** $0, local: independent outline check (ISNet on this PC) for every exterior and mixed view that has a Photoroom
 *  outline and no check yet. Runs one photo at a time at low priority; nothing is sent anywhere. */
export async function runIndependentChecks(form?: FormData) {
  const d = await db();
  const asked = String(form?.get("model") ?? "");
  const model = (["birefnet-general-lite", "rfdetr-seg-medium"].includes(asked) ? asked : "isnet-general-use") as "isnet-general-use" | "birefnet-general-lite" | "rfdetr-seg-medium";
  const rows = await d.query<{ id: string }>(`SELECT p.id FROM photos p JOIN masks m ON m.photo_id = p.id AND m.provider = 'photoroom'
    WHERE p.shot_type IN ('exterior', 'mixed') AND NOT EXISTS (SELECT 1 FROM outline_checks c WHERE c.photo_id = p.id AND c.model = $1)`, [model]);
  const key = model === "isnet-general-use" ? "independent_check" : `independent_check:${model}`;
  for (const r of rows) await enqueue(d, "photo.independent_check", { photoId: r.id, model }, { key: `${key}:${r.id}`, maxAttempts: 1, priority: 5 });
  await audit("outline.independent_check", "all", { photos: rows.length, model });
  redirect("/studio/report");
}

/** Downloads the free, licence-checked model files listed in fixtures/models.json (pinned revision, hash-verified),
 *  in the background. Evaluation only: no model is used for production masks until it passes independent validation. */
export async function downloadModelFiles() {
  const d = await db();
  await enqueue(d, "models.download", {}, { key: `models.download:${new Date().toISOString().slice(0, 13)}`, maxAttempts: 1, priority: 9 });
  await audit("models.download", "fixtures/models.json", {});
  redirect("/studio/report");
}

/** Loads the documented visual review (ground truth for AutoQuality) and the failure registry into AutoLearn. */
export async function importAutoLearn() {
  const { importEvaluations, importFailures } = await import("@/lib/photo/autolearn");
  const d = await db();
  const e = await importEvaluations(d), f = await importFailures(d);
  await audit("autolearn.import", "fixtures", { evaluations: e, failures: f });
  redirect("/studio/report");
}

/** AutoLearn: change the status of an engine rule (revert turns it off for every later result; earlier results kept). */
export async function changeRuleStatus(form: FormData) {
  const rule = String(form.get("rule") ?? ""), status = String(form.get("status") ?? "");
  if (!/^[A-Za-z]+$/.test(rule) || !["proposed", "validated", "active", "reverted"].includes(status)) throw new Error("Invalid request.");
  const { setRuleStatus } = await import("@/lib/photo/rules");
  const d = await db();
  await setRuleStatus(d, rule, status as "proposed" | "validated" | "active" | "reverted", String(form.get("note") ?? "changed on the report page"));
  await audit("engine.rule_status", rule, { status });
  redirect("/studio/report");
}

/** Simple Production Mode: one gallery, one background, Photoroom processing. "native" = Photoroom only (1 call per
 *  photo: HD cutout + AI shadow, placed on the background); "advanced" = the full AutoStudio pipeline (2 calls).
 *  Exterior photos only; the batch WAITS for your approval like every other batch. */
export async function prepareSimpleBatch(form: FormData) {
  const tag = String(form.get("tag")), background = String(form.get("background") ?? "light_gray"), mode = String(form.get("mode") ?? "native");
  if (!/^gallery:[a-z0-9-]+$/.test(tag)) throw new Error("Choose a gallery.");
  const d = await db();
  // photos already processed (or delivered unchanged) are skipped, so a gallery is never processed twice by accident
  const again = form.get("again") === "1";
  const photos = await d.query<PhotoRow>(`SELECT * FROM photos p WHERE $1 = ANY(tags) AND shot_type = 'exterior'
      AND ($2 OR NOT EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND (v.provider = 'photoroom-native' OR v.provider LIKE 'photoroom-%-padded' OR v.provider IN ('original-unchanged', 'simulated'))))
    ORDER BY original_name`, [tag, again]);
  const ok: PhotoRow[] = []; for (const p of photos) if ((await eligible(d, "exterior", p)).ok) ok.push(p);
  if (!ok.length) throw new Error("Every exterior photo of this gallery is already processed, or none is ready yet (confirm the photo types first).");
  const ops = mode === "advanced" ? ["segment", "full_test"] : ["full_test", `native:${background}`];
  const r = await d.query<{ id: string }>("INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
    [ok.map((p) => p.id), ops, ok.length * (mode === "advanced" ? 2 : 1), photoroomIsSandbox()]);
  await audit("batch.prepared", tag, { kind: "simple", mode, background, photos: ok.length });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Simple Production Mode, per photo: apply the AutoStudio corrections to the Photoroom result already stored ($0,
 *  no call: original vehicle pixels, glass and ground fixes, framing). Uses the stored segment outline if there is one. */
export async function simpleApplyCorrections(form: FormData) {
  const photoId = String(form.get("photo")); const d = await db();
  const pad = (await d.query<{ id: string; params: { batchId?: string } }>("SELECT id, params FROM photo_versions WHERE photo_id = $1 AND provider LIKE 'photoroom-%-hd-shadow-padded' ORDER BY created_at DESC LIMIT 1", [photoId]))[0];
  if (!pad?.params.batchId) throw new Error("No Photoroom result stored for this photo yet.");
  await enqueue(d, "photo.live_analysis", { batchId: pad.params.batchId, photoId, padId: pad.id, run: Date.now() }, { key: `simple_fix:${photoId}:${Date.now()}`, maxAttempts: 1, priority: 6 });
  revalidatePath("/studio/simple");
  const tag = String(form.get("tag") ?? ""); if (/^gallery:[a-z0-9-]+$/.test(tag)) redirect(`/studio/simple?tag=${encodeURIComponent(tag)}`);
}

/** Simple Production Mode: deliver the original photo unchanged (interiors, details, or a result you rejected). The
 *  original file itself is referenced, never copied or altered. */
export async function simpleUseOriginal(form: FormData) {
  const photoId = String(form.get("photo")), tag = String(form.get("tag") ?? ""); const d = await db();
  const p = (await d.query<{ original_path: string; width: number; height: number }>("SELECT original_path, width, height FROM photos WHERE id = $1", [photoId]))[0];
  if (!p) throw new Error("Photo not found.");
  const id = globalThis.crypto.randomUUID();
  await d.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review, reviewed_at)
    VALUES ($1, $2, 'original', $3, 'original-unchanged', false, '{"mode":"simple"}', '{"verdict":"unchanged"}', 'approved', now())`, [id, photoId, p.original_path]);
  await d.query("INSERT INTO version_reviews (version_id, reviewer, verdict, flaws, note) VALUES ($1, 'casey', 'acceptable', '{}', 'original delivered unchanged')", [id]);
  await audit("simple.use_original", photoId, {});
  revalidatePath("/studio/simple"); if (/^gallery:[a-z0-9-]+$/.test(tag)) redirect(`/studio/simple?tag=${encodeURIComponent(tag)}`);
}

/** Comparison ($0, local): the Photoroom-only result for every exterior that already has a stored Photoroom response. */
export async function makeNativeForAll() {
  const d = await db();
  const rows = await d.query<{ photo_id: string; id: string; batch: string | null }>(`SELECT DISTINCT ON (v.photo_id) v.photo_id, v.id, v.params->>'batchId' batch FROM photo_versions v
    JOIN photos p ON p.id = v.photo_id WHERE v.provider LIKE 'photoroom-%-hd-shadow-padded' AND p.shot_type IN ('exterior', 'mixed')
      AND NOT EXISTS (SELECT 1 FROM photo_versions n WHERE n.photo_id = v.photo_id AND n.provider = 'photoroom-native') ORDER BY v.photo_id, v.created_at DESC`);
  for (const r of rows) await enqueue(d, "photo.native_compose", { batchId: r.batch, photoId: r.photo_id, padId: r.id }, { key: `native_compose:all:${r.photo_id}`, maxAttempts: 2, priority: 2 });
  await audit("native.compose_all", "all", { photos: rows.length });
  redirect("/studio/report");
}

/** Clients: process every vehicle photo of this client that has not been processed yet, with the client's saved
 *  background. Prepares ONE batch; nothing is sent until you approve it on the batch page. */
export async function processClientNew(form: FormData) {
  const clientId = String(form.get("client")); const d = await db();
  const cl = (await d.query<{ preferences: { background?: string }; is_test: boolean }>("SELECT c.preferences, x.is_test FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.id = $1", [clientId]))[0];
  const background = cl?.preferences?.background ?? "light_gray";
  const photos = await d.query<PhotoRow>(`SELECT * FROM photos p WHERE client_id = $1 AND shot_type = 'exterior'
      AND NOT EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND (v.provider = 'photoroom-native' OR v.provider LIKE 'photoroom-%-padded' OR v.provider IN ('original-unchanged', 'simulated')))
    ORDER BY created_at`, [clientId]);
  const ok: PhotoRow[] = []; for (const p of photos) if ((await eligible(d, "exterior", p)).ok) ok.push(p);
  const none = () => { if (!ok.length) throw new Error("No new exterior photos are waiting for this client (or their photo types still need confirming)."); };
  if (cl?.is_test) {
    none();
    // test client: simulated results only (no API call, stamped SIMULATED TEST)
    const { simulateResult } = await import("@/lib/photo/simulate");
    const { SIMPLE_BACKGROUNDS } = await import("@/lib/jobs/photo-handlers");
    for (const p of ok) await simulateResult(d, p.id, (SIMPLE_BACKGROUNDS[background] ?? SIMPLE_BACKGROUNDS.light_gray).color, background);
    await audit("client.simulated_processing", clientId, { photos: ok.length });
    redirect(`/clients/${clientId}?simulated=${ok.length}`);
  }
  // with a confirmed paid subscription the batch is a PAID batch (still waits for your approval); otherwise a free
  // sandbox test (watermarked). Photos already processed in paid production are never sent again.
  const { productionPlan, stepsFor, PRODUCTION_BATCH_MAX } = await import("@/lib/photo/production");
  if (await productionPlan(d)) {
    // every new photo of the client: exteriors (1 call), interiors with outside scenery (2 calls, unless the client
    // wants interiors unchanged), close-ups (no call). Photos already done in paid production are never sent again.
    const all = await d.query<{ id: string; shot_type: string | null }>(`SELECT p.id, p.shot_type FROM photos p WHERE p.client_id = $1 AND p.shot_type IS NOT NULL
        AND (p.shot_type_source = 'manual' OR COALESCE(p.shot_type_confidence, 0) >= 0.8)
        AND NOT EXISTS (SELECT 1 FROM production_calls c WHERE c.photo_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND NOT v.sandbox AND v.provider IN ('photoroom-native', 'interior-background', 'original-unchanged'))
      ORDER BY p.created_at`, [clientId]);
    const keepInteriors = (cl?.preferences as { interiors?: string } | undefined)?.interiors === "unchanged";
    const f = new FormData(); let calls = 0;
    for (const p of all) {
      const st = await stepsFor(p.shot_type);
      const n = keepInteriors && st[0] !== "hd_shadow_padded" ? 0 : st.length;
      if (calls + n > PRODUCTION_BATCH_MAX) break;     // the rest goes in the next batch
      calls += n; f.append("photo", p.id);
    }
    f.set("background", background); f.set("purpose", "client"); f.set("client", clientId);
    if (keepInteriors) f.set("interiors", "unchanged");
    return prepareProductionBatch(f);
  }
  none();
  const r = await d.query<{ id: string }>("INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox) VALUES ('photoroom', $1, $2, $3, $4) RETURNING id",
    [ok.map((p) => p.id), ["full_test", `native:${background}`], ok.length, photoroomIsSandbox()]);
  await audit("batch.prepared", clientId, { kind: "client_new", background, photos: ok.length });
  redirect(`/studio/batches/${r[0].id}`);
}

// ------------------------------------------------------------------ paid production (Photoroom Plus)
/** Prepares (does not send) a paid production batch. Exteriors: one call. Interiors: two calls (the scenery through
 *  the windows is replaced only where it can be separated safely; otherwise the original is kept and flagged).
 *  Close-ups of parts: delivered unchanged, no call. Steps already paid for a photo are left out (never paid twice
 *  by accident); a deliberate reprocessing goes through prepareCorrection instead. */
export async function prepareProductionBatch(form: FormData) {
  const { PRODUCTION_BATCH_MAX, FIRST_TEST_MAX, stepsFor } = await import("@/lib/photo/production");
  const { SIMPLE_BACKGROUNDS } = await import("@/lib/jobs/photo-handlers");
  const d = await db();
  const ids = [...new Set(form.getAll("photo").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x)))];
  const { ENV } = await import("@/lib/photo/environments");
  const requested = String(form.get("background"));
  const background = SIMPLE_BACKGROUNDS[requested] || ENV[requested] ? requested : "light_gray";
  const purpose = form.get("purpose") === "portfolio_test" ? "portfolio_test" : "client";
  const clientId = /^[0-9a-f-]{36}$/.test(String(form.get("client") ?? "")) ? String(form.get("client")) : null;
  const keepInteriors = form.get("interiors") === "unchanged";
  const photos = await d.query<PhotoRow & { shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null }>("SELECT * FROM photos WHERE id = ANY($1::uuid[])", [ids]);
  const paid = await d.query<{ photo_id: string; step: string }>("SELECT DISTINCT photo_id, step FROM production_calls WHERE photo_id = ANY($1::uuid[])", [ids]);
  const send: string[] = [], unchanged: string[] = [], steps: Record<string, string[]> = {};
  let calls = 0;
  for (const id of ids) {
    const p = photos.find((x) => x.id === id); if (!p) continue;
    const confirmed = p.shot_type_source === "manual" || (p.shot_type_confidence ?? 0) >= 0.8;
    if (!confirmed) throw new Error(`${p.original_name}: confirm its photo type first (exterior, mixed or which interior view).`);
    const all = await stepsFor(p.shot_type);
    if (!all.length || (keepInteriors && all[0] !== "hd_shadow_padded")) { unchanged.push(id); continue; }
    const todo = all.filter((st) => !paid.some((x) => x.photo_id === id && x.step === st));
    if (!todo.length) continue;                       // already processed in paid production
    if (todo.length !== all.length) throw new Error(`${p.original_name} was partly processed before; use "Reprocess" on its page.`);
    const e = await eligible(d, p.shot_type === "exterior" || p.shot_type === "mixed" ? "exterior" : "interior", p);
    if (!e.ok) throw new Error(`${p.original_name} cannot be sent: ${e.reason}.`);
    send.push(id); steps[id] = all; calls += all.length;
  }
  const max = purpose === "portfolio_test" ? FIRST_TEST_MAX : PRODUCTION_BATCH_MAX;
  if (!send.length && !unchanged.length) throw new Error("Nothing new to process (already processed in paid production, or nothing selected).");
  if (calls > max) throw new Error(`This batch would use ${calls} paid calls; the maximum is ${max}. Select fewer photos (interiors use 2 calls each).`);
  const r = await d.query<{ id: string }>(
    `INSERT INTO photo_batches (provider, photo_ids, unchanged_ids, operations, calls_planned, sandbox, mode, shadow_style, purpose, client_id, steps)
     VALUES ('photoroom', $1, $2, $3, $4, false, 'production', $5, $6, $7, $8) RETURNING id`,
    [send, unchanged, ["hd_shadow_padded", `native:${background}`], calls, await currentShadowStyle(d), purpose, clientId, JSON.stringify(steps)]);
  await audit("production.prepared", r[0].id, { calls, photos: send.length, unchanged: unchanged.length, purpose });
  redirect(`/studio/batches/${r[0].id}`);
}

/** A deliberate, paid reprocessing of one photo (a correction). Needs a reason and its own approval; it is the only
 *  way a photo's step is paid a second time, and only one correction can wait per photo. */
export async function prepareCorrection(form: FormData) {
  const { stepsFor } = await import("@/lib/photo/production");
  const d = await db();
  const id = String(form.get("photo")); const reason = String(form.get("reason") ?? "").trim();
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Unknown photo.");
  if (reason.length < 5) throw new Error("Say what needs correcting (at least a few words).");
  const p = (await d.query<PhotoRow & { shot_type: string | null }>("SELECT * FROM photos WHERE id = $1", [id]))[0];
  if (!p) throw new Error("Unknown photo.");
  const st = await stepsFor(p.shot_type);
  if (!st.length) throw new Error("This photo is delivered unchanged; there is nothing to reprocess.");
  const waiting = await d.query("SELECT 1 FROM photo_batches WHERE mode = 'production' AND correction_reason IS NOT NULL AND status IN ('awaiting_approval', 'approved', 'running') AND $1 = ANY(photo_ids)", [id]);
  if (waiting.length) throw new Error("A correction for this photo is already waiting.");
  const prev = (await d.query<{ operations: string[] }>("SELECT b.operations FROM production_calls c JOIN photo_batches b ON b.id = c.batch_id WHERE c.photo_id = $1 ORDER BY c.claimed_at DESC LIMIT 1", [id]))[0];
  const r = await d.query<{ id: string }>(
    `INSERT INTO photo_batches (provider, photo_ids, operations, calls_planned, sandbox, mode, shadow_style, purpose, steps, correction_reason)
     VALUES ('photoroom', $1, $2, $3, false, 'production', $4, 'client', $5, $6) RETURNING id`,
    [[id], prev?.operations ?? ["hd_shadow_padded", "native:light_gray"], st.length, await currentShadowStyle(d), JSON.stringify({ [id]: st }), reason.slice(0, 300)]);
  await audit("production.correction_prepared", r[0].id, { photo: id, reason });
  redirect(`/studio/batches/${r[0].id}`);
}

/** Your approval of ONE paid batch. Checks the account now (no credit used) and arms paid processing for it only. */
export async function approveProductionBatch(form: FormData) {
  const { getAccount } = await import("@/lib/providers/photoroom-live");
  const { evaluateProduction, productionPlan, productionCallsThisMonth } = await import("@/lib/photo/production");
  const { arm } = await import("@/lib/photo/live-trial");
  const id = String(form.get("id"));
  const refuse = (msg: string): never => redirect(`/studio/batches/${id}?error=${encodeURIComponent(msg)}`);
  if (form.get("confirm") !== "on" || form.get("no_retry") !== "on") refuse("Tick both boxes to approve.");
  if (!isSet("PHOTOROOM_PRODUCTION_KEY")) refuse("Save your paid production key in Settings first.");
  const d = await db();
  const b = (await d.query<{ status: string; mode: string; photo_ids: string[]; unchanged_ids: string[]; calls_planned: number; correction_reason: string | null }>(
    "SELECT status, mode, photo_ids, unchanged_ids, calls_planned, correction_reason FROM photo_batches WHERE id = $1", [id]))[0];
  if (!b || b.mode !== "production" || b.status !== "awaiting_approval") refuse("This paid batch is not waiting for approval.");
  if (Number(form.get("max_calls")) !== b.calls_planned) refuse("The batch changed since the page was opened. Reload and check again.");
  const plan = await productionPlan(d);
  let a; try { a = await getAccount(fetch, "production"); } catch (e) { refuse(`Could not check your Photoroom account: ${e instanceof Error ? e.message : String(e)}`); }
  const reasons = evaluateProduction(a!, plan, b.calls_planned, await productionCallsThisMonth(d));
  if (reasons.length) refuse(`Not approved: ${reasons.join(" ")}`);
  const text = `Approved PAID processing${b.correction_reason ? ` (correction: ${b.correction_reason})` : ""}: at most ${b.calls_planned} Photoroom call(s) for ${b.photo_ids.length} photo(s); ${b.unchanged_ids.length} close-up(s) delivered unchanged (no call). `
    + `Plan "${a!.plan}", ${a!.available} of ${a!.subscription} images available at approval. No retries; stops automatically when done.`;
  await d.query("UPDATE photo_batches SET status = 'approved', approved_at = now(), approval_text = $2, account_check = $3 WHERE id = $1",
    [id, text, JSON.stringify({ plan: a!.plan, subscription: a!.subscription, available: a!.available })]);
  // photos kept unchanged: the original itself is the result (no call); you still review them before delivery
  for (const pid of b.unchanged_ids) {
    const p = (await d.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [pid]))[0];
    const exists = await d.query("SELECT 1 FROM photo_versions WHERE photo_id = $1 AND provider = 'original-unchanged'", [pid]);
    if (p && !exists.length) await d.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
      VALUES (gen_random_uuid(), $1, 'original', $2, 'original-unchanged', false, $3, '{"verdict":"unchanged"}', 'pending')`, [pid, p.original_path, JSON.stringify({ batchId: id, mode: "production" })]);
  }
  if (b.photo_ids.length) {
    try { await arm(d, id); } catch { refuse("Another paid or live batch is still running. Wait for it to finish."); }
    await enqueue(d, "photo.production", { batchId: id }, { key: `production:${id}`, maxAttempts: 1, priority: 10 });
  } else await d.query("UPDATE photo_batches SET status = 'done', finished_at = now(), stop_reason = 'No paid calls needed.' WHERE id = $1", [id]);
  await audit("production.approved", id, { text });
  revalidatePath("/studio"); redirect(`/studio/batches/${id}`);
}

/** Continues a stopped paid batch within the SAME approval: the call counter carries over, so the total can never pass
 *  the maximum you approved, and photos already processed are reused (never paid twice). Needs your tick. */
export async function resumeProductionBatch(form: FormData) {
  const { getAccount } = await import("@/lib/providers/photoroom-live");
  const { evaluateProduction, productionPlan, productionCallsThisMonth } = await import("@/lib/photo/production");
  const { arm } = await import("@/lib/photo/live-trial");
  const id = String(form.get("id"));
  const refuse = (msg: string): never => redirect(`/studio/batches/${id}?error=${encodeURIComponent(msg)}`);
  if (form.get("confirm") !== "on") refuse("Tick the box to continue.");
  if (!isSet("PHOTOROOM_PRODUCTION_KEY")) refuse("Save your paid production key in Settings first.");
  const d = await db();
  const b = (await d.query<{ status: string; mode: string; calls_planned: number; calls_used: number; approved_at: string | null }>(
    "SELECT status, mode, calls_planned, calls_used, approved_at FROM photo_batches WHERE id = $1", [id]))[0];
  if (!b || b.mode !== "production" || b.status !== "stopped" || !b.approved_at) refuse("Only an approved paid batch that stopped can be continued.");
  const left = b.calls_planned - b.calls_used;
  if (left <= 0) refuse("This batch has used all the calls you approved.");
  const plan = await productionPlan(d);
  let a; try { a = await getAccount(fetch, "production"); } catch (e) { refuse(`Could not check your Photoroom account: ${e instanceof Error ? e.message : String(e)}`); }
  const reasons = evaluateProduction(a!, plan, left, await productionCallsThisMonth(d));
  if (reasons.length) refuse(`Not continued: ${reasons.join(" ")}`);
  try { await arm(d, id); } catch { refuse("Another paid or live batch is still running. Wait for it to finish."); }
  await d.query("UPDATE photo_batches SET status = 'approved', finished_at = NULL, stop_reason = NULL, account_check = $2 WHERE id = $1",
    [id, JSON.stringify({ plan: a!.plan, subscription: a!.subscription, available: a!.available })]);
  await enqueue(d, "photo.production", { batchId: id }, { key: `production:${id}:resume:${Date.now()}`, maxAttempts: 1, priority: 10 });
  await audit("production.resumed", id, { left });
  revalidatePath("/studio"); redirect(`/studio/batches/${id}`);
}

/** Stops a running paid batch immediately (the call in progress, if any, finishes; nothing after it is sent). */
export async function stopProductionBatch(form: FormData) {
  const id = String(form.get("id")); const d = await db();
  const { disarm } = await import("@/lib/photo/live-trial");
  await d.query("UPDATE photo_batches SET status = 'stopped', finished_at = now(), stop_reason = 'Stopped by you' WHERE id = $1 AND mode = 'production' AND status IN ('approved', 'running')", [id]);
  await disarm(d, "Paid batch stopped by you");
  await audit("production.stopped", id, {});
  redirect(`/studio/batches/${id}`);
}
