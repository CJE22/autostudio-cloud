// Live free-trial batches: the safeguards around every live Photoroom call.
//
//  1. Live processing is OFF unless exactly one approved live-trial batch is "armed"; approving arms it, and it is
//     switched off again automatically when the batch ends - whether it finished, failed or was interrupted.
//  2. Before EVERY call: the live key is set, Photoroom's monthly spending limit in this app is exactly $0, the
//     account is still on the same free plan you approved (free/trial plan, at most 10 images, no money balance),
//     and enough free images remain for the rest of the batch.
//  3. A call is reserved in the database BEFORE it is sent and never given back, so the batch can never send more
//     than the number of calls you approved - not even after a crash or restart.
//  4. No retries: any failure, or an interrupted call, stops the batch.
//  5. After every call: the free balance must have gone down by exactly one image; anything else stops the batch.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { PermanentError } from "@/lib/jobs/errors";
import { abs, rel, resultDir } from "@/lib/photo/storage";
import { batchCovers, externalAllowed, type PhotoRow } from "@/lib/photo/policy";
import { evaluateTrial, getAccount, liveEdit, stepRequest, type TrialStep, UNKNOWN_PLAN_EXCEPTION_BATCHES, type TrialAccount } from "@/lib/providers/photoroom-live";
import { limits, recordUsage } from "@/lib/spend";
import { isSet, redact } from "@/lib/env";

export interface LiveBatch {
  id: string; status: string; mode: string; photo_ids: string[]; operations: string[]; calls_planned: number;
  calls_used: number; calls_done: number; unknown_plan_exception: boolean; account_check: { account: TrialAccount["raw"]; plan: string | null } | null;
}

export async function liveState(db: Db) {
  return (await db.query<{ armed_batch_id: string | null; armed_at: string | null; disarmed_at: string | null; last_reason: string | null;
    last_account: Record<string, unknown> | null; last_account_at: string | null }>("SELECT * FROM live_trial_state WHERE id"))[0];
}

export async function arm(db: Db, batchId: string): Promise<void> {
  const r = await db.query("UPDATE live_trial_state SET armed_batch_id = $1, armed_at = now(), last_reason = NULL WHERE id AND armed_batch_id IS NULL RETURNING id", [batchId]);
  if (!r.length) throw new Error("Another live-trial batch is still running.");
}

export async function disarm(db: Db, reason: string): Promise<void> {
  await db.query("UPDATE live_trial_state SET armed_batch_id = NULL, disarmed_at = now(), last_reason = $1 WHERE id", [reason.slice(0, 300)]);
}

/** Every rule that must hold before a live call. Returns the reasons it may not proceed (empty = allowed). */
export async function preflight(db: Db, f: typeof fetch, b: LiveBatch, callsStillNeeded: number): Promise<{ reasons: string[]; account?: TrialAccount }> {
  const reasons: string[] = [];
  const st = await liveState(db);
  if (b.mode !== "live_trial") reasons.push("Not a live-trial batch.");
  if (st?.armed_batch_id !== b.id) reasons.push("Live processing is switched off for this batch.");
  if (!isSet("PHOTOROOM_LIVE_TRIAL_KEY")) reasons.push("No live-trial key is saved.");
  const l = await limits(db, "photoroom");
  if (l.monthly_limit_usd !== 0) reasons.push(`Photoroom's monthly spending limit is $${l.monthly_limit_usd}; live-trial batches run only with the limit at $0.`);
  if (b.calls_used >= b.calls_planned) reasons.push("All approved calls have been used.");
  if (reasons.length) return { reasons };
  const account = await getAccount(f);
  const allowUnknownPlan = b.unknown_plan_exception && UNKNOWN_PLAN_EXCEPTION_BATCHES.has(b.id);
  reasons.push(...evaluateTrial(account, callsStillNeeded, { allowUnknownPlan }).reasons);
  if (account.subscription !== (b.account_check?.account as { images?: { subscription?: number } } | undefined)?.images?.subscription)
    reasons.push("The plan's image allocation changed since approval.");
  if (b.account_check && account.plan !== b.account_check.plan) reasons.push(`The Photoroom plan changed since approval ("${b.account_check.plan}" → "${account.plan}").`);
  return { reasons, account };
}

async function stop(db: Db, batchId: string, reason: string, status: "done" | "stopped") {
  await db.query("UPDATE photo_batches SET status = $2, finished_at = now(), stop_reason = $3, unknown_plan_exception = false WHERE id = $1", [batchId, status, reason.slice(0, 500)]);
  await disarm(db, `${status === "done" ? "Finished" : "Stopped"}: ${reason}`);
  await db.query("INSERT INTO notifications (level, title, body, link) VALUES ($1, $2, $3, $4)",
    [status === "done" ? "info" : "attention", status === "done" ? "Live-trial batch finished; live processing switched off" : "Live-trial batch stopped; live processing switched off",
      reason.slice(0, 500), `/studio/batches/${batchId}`]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('system', $1, $2, $3)",
    [`live_trial.${status}`, batchId, JSON.stringify({ reason: reason.slice(0, 500) })]);
}

/** The ordered list of calls of a batch: photo 1 step A, photo 1 step B, photo 2 step A, ... */
export function plannedCalls(b: Pick<LiveBatch, "photo_ids" | "operations">) {
  const steps = b.operations as TrialStep[];
  return b.photo_ids.flatMap((photoId) => steps.map((step) => ({ photoId, step })));
}

type Ctx = { db: Db; job: { id: number; payload: unknown }; fetch: typeof fetch };

export async function runLiveTrial({ db, job, fetch: f }: Ctx): Promise<unknown> {
  const { batchId } = job.payload as { batchId: string };
  const load = async () => (await db.query<LiveBatch>("SELECT * FROM photo_batches WHERE id = $1", [batchId]))[0];
  let b = await load();
  if (!b || b.mode !== "live_trial") throw new PermanentError("Not a live-trial batch.");
  if (!["approved", "running"].includes(b.status)) throw new PermanentError(`Batch is ${b.status}.`);
  try {
    // a reserved call without a saved result means the app stopped mid-call: never repeat it
    if (b.calls_used !== b.calls_done) { await stop(db, batchId, "A call was interrupted (the app stopped during the call). It is not repeated.", "stopped"); return { stopped: true }; }
    await db.query("UPDATE photo_batches SET status = 'running' WHERE id = $1", [batchId]);
    const calls: { photoId: string; step: TrialStep; fields?: Record<string, string>; headers?: Record<string, string> }[] = plannedCalls(b);
    if (calls.length !== b.calls_planned) { await stop(db, batchId, "Planned calls do not match the approval.", "stopped"); return { stopped: true }; }
    const out: Record<string, string> = {};
    for (let i = b.calls_done; i < calls.length; i++) {
      b = await load();
      const c = calls[i];
      const p = (await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [c.photoId]))[0];
      if (!p || !(await batchCovers(db, batchId, p.id, c.step)) || !(await externalAllowed(db, p)).ok) {
        await stop(db, batchId, "A photo is not covered by the approval or may not be sent out.", "stopped"); return { stopped: true };
      }
      const pre = await preflight(db, f, b, calls.length - i);
      if (pre.reasons.length) { await stop(db, batchId, pre.reasons.join(" "), "stopped"); return { stopped: true }; }
      const before = pre.account!.available!;
      // reserve first: the counter can only go up, and never past the approved number
      const r = await db.query("UPDATE photo_batches SET calls_used = calls_used + 1 WHERE id = $1 AND calls_used = $2 AND calls_used < calls_planned RETURNING calls_used", [batchId, i]);
      if (!r.length) { await stop(db, batchId, "Call reservation failed (approved number reached).", "stopped"); return { stopped: true }; }
      let png: Buffer, headers: Record<string, string>;
      try {
        const rq = stepRequest(c.step, { width: Number(p.width), height: Number(p.height) }, (b as { shadow_style?: string }).shadow_style ?? "auto");
        c.fields = rq.fields; c.headers = rq.headers;
        ({ png, headers } = await liveEdit(f, { fields: rq.fields, headers: rq.headers, image: c.step === "hd_shadow_padded" ? await (await import("@/lib/providers/photoroom")).forPadded(fs.readFileSync(abs(p.original_path)), { width: Number(p.width), height: Number(p.height) }) : fs.readFileSync(abs(p.original_path)), filename: p.original_name }));
      } catch (e) {
        const msg = redact(e instanceof Error ? e.message : String(e));
        await recordUsage(db, { provider: "photoroom", operation: `live_trial.${c.step}`, ok: false, sandbox: false, units: 0, costUsd: 0, detail: msg, jobId: job.id });
        await stop(db, batchId, `Call ${i + 1} of ${calls.length} failed: ${msg}`, "stopped"); return { stopped: true };
      }
      await recordUsage(db, { provider: "photoroom", operation: `live_trial.${c.step}`, ok: true, sandbox: false, units: 1, costUsd: 0, jobId: job.id,
        detail: `free trial image ${i + 1}/${calls.length}` });
      const versionId = crypto.randomUUID();
      const dir = resultDir(p.id, versionId);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `photoroom-live-${c.step}.png`);
      fs.writeFileSync(file, png);
      fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ step: c.step, fields: c.fields, headers: c.headers, response: headers }, null, 1));
      await db.query(
        `INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
         VALUES ($1, $2, $3, $4, $5, false, $6, '{}', 'pending')`,
        [versionId, p.id, c.step === "native_studio" ? "composite" : "cutout", rel(file), `photoroom-live-${c.step.replace(/_/g, "-")}`,
          JSON.stringify({ batchId, step: c.step, fields: c.fields, headers: c.headers, relight: false, beautify: false, generative: "shadow only" })]);
      await db.query("UPDATE photo_batches SET calls_done = calls_done + 1 WHERE id = $1", [batchId]);
      out[`${p.id}:${c.step}`] = versionId;
      // after: exactly one free image must have been used
      const after = await getAccount(f);
      if (after.unexpected?.length || after.raw.balance !== undefined || after.plan !== pre.account!.plan || after.subscription !== pre.account!.subscription) {
        await stop(db, batchId, `After call ${i + 1} Photoroom's account answer changed (plan, allocation, billing or unexpected information). Stopped.`, "stopped");
        return { stopped: true, out };
      }
      if (after.available === null || before - after.available !== 1) {
        await stop(db, batchId, `After call ${i + 1} the free balance went from ${before} to ${after.available}, not down by exactly 1. Stopped as a precaution.`, "stopped");
        return { stopped: true, out };
      }
    }
    await stop(db, batchId, `${calls.length} free trial image(s) used as approved.`, "done");
    for (const pid of b.photo_ids) await enqueue(db, "photo.live_analysis", { batchId, photoId: pid }, { key: `live_analysis:${batchId}:${pid}`, maxAttempts: 1 });
    return { done: true, out };
  } catch (e) {
    const msg = redact(e instanceof Error ? e.message : String(e));
    await stop(db, batchId, `Unexpected error: ${msg}`, "stopped");
    throw new PermanentError(msg);
  }
}

/** After a live-trial batch (or "Re-run local analysis"): local only, $0, nothing is sent.
 *  Splits Photoroom's transparent result into vehicle + shadow (using the padded result for the shadow when there is
 *  one), measures what Photoroom changed on the vehicle, and builds:
 *   - Photoroom native studio (benchmark), framed 4:3 by extending its own flat colour
 *   - Hybrid: the ORIGINAL vehicle pixels + Photoroom's isolated shadow, on each AutoStudio studio background */
/** Engine generation recorded on every result (so results can be compared and reverted by engine). */
export const ENGINE_TAG = "v5.6";

export async function runLiveAnalysis({ db, job }: Ctx): Promise<unknown> {
  const { batchId, photoId, run, corrections, profileVersion, padId, onlyBackgrounds, horizonFrac, horizonBlend, gallery, shadowTarget } = job.payload as { shadowTarget?: number; batchId: string; photoId: string; run?: number;
    corrections?: { glass?: boolean; fringe?: boolean; groundShade?: "photo" | "photoroom"; speckles?: boolean; edgeShadow?: boolean; removalAudit?: false | "shadow" }; profileVersion?: number; padId?: string; onlyBackgrounds?: string[]; horizonFrac?: number; horizonBlend?: number; gallery?: string };
  const { activeProfile, profile } = await import("@/lib/photo/profiles");
  const prof = (profileVersion ? await profile(db, profileVersion) : null) ?? await activeProfile(db);
  const { engineCall } = await import("@/lib/photo/pool");
  const p = (await db.query<PhotoRow>("SELECT * FROM photos WHERE id = $1", [photoId]))[0];
  if (!p) throw new PermanentError("Photo missing.");
  const all = await db.query<{ id: string; path: string; provider: string; params: { batchId?: string; shadowStyle?: string; fields?: Record<string, string> } }>(
    `SELECT id, path, provider, params FROM photo_versions WHERE photo_id = $1 AND (provider LIKE 'photoroom-live-%' OR provider = 'photoroom-sandbox-hd-shadow-padded') ORDER BY created_at DESC`, [photoId]);
  const wantStyle = (prof.params as { shadow?: { default?: string } }).shadow?.default; // the profile's chosen shadow, when no result is named
  const pick = (prov: string) => all.find((x) => x.provider === prov && x.params.batchId === batchId) ?? all.find((x) => x.provider === prov);
  const cut = padId ? undefined : pick("photoroom-live-hd-shadow-transparent");
  const nat = padId ? undefined : pick("photoroom-live-native-studio");
  // a real (live) padded result first; else a free sandbox one (watermarked: results are tests, never deliverable)
  const pad = (padId ? all.find((x) => x.id === padId) : undefined)
    ?? all.find((x) => x.provider === "photoroom-live-hd-shadow-padded" && x.params.batchId === batchId)
    ?? all.find((x) => x.provider === "photoroom-live-hd-shadow-padded")
    ?? (cut ? undefined : all.find((x) => x.provider === "photoroom-sandbox-hd-shadow-padded" && x.params.batchId === batchId && x.params.shadowStyle === wantStyle)
      ?? all.find((x) => x.provider === "photoroom-sandbox-hd-shadow-padded" && x.params.shadowStyle === wantStyle)
      ?? all.find((x) => x.provider === "photoroom-sandbox-hd-shadow-padded" && x.params.batchId === batchId)
      ?? all.find((x) => x.provider === "photoroom-sandbox-hd-shadow-padded"));
  const sandboxSource = pad?.provider === "photoroom-sandbox-hd-shadow-padded";
  if (!cut && !pad) throw new PermanentError("No Photoroom cutout for this photo yet.");
  const aDir = resultDir(photoId, `analysis-${batchId.slice(0, 8)}${run ? `-${run}` : ""}`);
  fs.mkdirSync(aDir, { recursive: true });
  // only a padded result for this photo: take the photo-sized cutout from it (no second pass for glass then)
  let cutPath = cut ? abs(cut.path) : "";
  const derived = !cut && !!pad;
  if (derived) {
    cutPath = path.join(aDir, "cutout-from-padded.png");
    await engineCall("fromPadded", { originalPath: abs(p.original_path), paddedPath: abs(pad!.path), padding: Number(pad!.params.fields?.padding ?? 0),
      outCutout: cutPath, outDirect: path.join(aDir, "photoroom-direct-on-gray.jpg") });
  }
  // independent second opinion for the ground check: Photoroom's basic segmentation (free sandbox call, already
  // approved earlier) - used only as a "not vehicle" vote, never for pixels
  const sb = (await db.query<{ path: string }>("SELECT path FROM masks WHERE photo_id = $1 AND provider = 'photoroom' AND sandbox", [photoId]))[0];
  const rep = await engineCall<Record<string, unknown> & { flags: { severity: string }[] }>("analyzeLive", {
    originalPath: abs(p.original_path), cutoutPath: cutPath, nativePath: nat ? abs(nat.path) : undefined, cutoutFromPadded: derived,
    paddedPath: pad ? abs(pad.path) : undefined, padding: pad ? Number(pad.params.fields?.padding ?? 0) : undefined, outDir: aDir,
    corrections: { ...(await (await import("@/lib/photo/rules")).revertedCorrections(db)), ...(corrections ?? {}) }, refMaskPath: sb ? abs(sb.path) : undefined, protectOpenings: (p as { shot_type?: string }).shot_type === "mixed" });
  if (fs.existsSync(path.join(aDir, "missing-parts.jpg"))) (rep as Record<string, unknown>).missingPartsPath = rel(path.join(aDir, "missing-parts.jpg"));
  const applied = { glass: !!(rep as { glass?: { applied?: boolean } }).glass?.applied, ground: !!(rep as { fringe?: { applied?: boolean } }).fringe?.applied };
  await db.query("UPDATE photo_versions SET checks = $2, review = 'flagged' WHERE id = ANY($1::uuid[])", [[cut?.id, nat?.id, pad?.id].filter(Boolean), JSON.stringify(rep)]);
  const maskFile = path.join(aDir, "vehicle-mask.png");
  if (!fs.existsSync(maskFile)) return rep;
  const m = await db.query<{ id: string }>(
    `INSERT INTO masks (photo_id, provider, path, sandbox, uncertainty) VALUES ($1, $3, $2, $4, NULL)
     ON CONFLICT (photo_id, provider) DO UPDATE SET path = EXCLUDED.path RETURNING id`,
    [photoId, rel(maskFile), sandboxSource ? "photoroom-sandbox-hd" : "photoroom-live", sandboxSource]);
  const add = async (provider: string, file: string, params: Record<string, unknown>, checks: Record<string, unknown>) => {
    const ck = sandboxSource ? { ...checks, flags: [...((checks.flags as unknown[]) ?? []), { code: "sandbox_watermark", severity: "critical",
      label: "Made from a Photoroom sandbox result: test only, never deliverable" }] } : checks;
    await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
      VALUES ($1, $2, 'composite', $3, $4, $7, $5, $6, 'flagged')`,
      [crypto.randomUUID(), photoId, rel(file), provider, JSON.stringify({ batchId, run: run ?? null, profileVersion: prof.version, ...(pad ? { padId: pad.id } : {}),
        ...(pad?.params.shadowStyle ? { shadowStyle: pad.params.shadowStyle } : {}), ...params }), JSON.stringify(ck), sandboxSource]);
  };
  if (derived && fs.existsSync(path.join(aDir, "photoroom-direct-on-gray.jpg")))
    await add("photoroom-live-direct-on-gray", path.join(aDir, "photoroom-direct-on-gray.jpg"), { note: "Photoroom's direct output (its padded result) on flat #EEEEEE" }, rep);
  if (fs.existsSync(path.join(aDir, "photoroom-native-studio-4x3.jpg")))
    await add("photoroom-live-native-studio-4x3", path.join(aDir, "photoroom-native-studio-4x3.jpg"), { note: "Photoroom native (benchmark), canvas extended with the same flat colour" }, rep);
  const bgs = await db.query<{ slug: string; name: string; params: Record<string, unknown> }>(
    "SELECT slug, name, params FROM backgrounds WHERE kind = 'studio' AND slug = ANY($1::text[]) ORDER BY array_position($1::text[], slug)", [onlyBackgrounds?.length ? (prof.params.backgrounds ?? []).filter((b) => onlyBackgrounds.includes(b)) : prof.params.backgrounds ?? []]);
  for (const bg of bgs) {
    const dir = resultDir(photoId, crypto.randomUUID());
    const r = await engineCall<Record<string, unknown>>("runComposite", { originalPath: abs(p.original_path), maskPath: maskFile, params: { ...bg.params, gloss: 0 }, outDir: dir, maskInfo: {},
      opts: { decontaminate: true, ...(horizonFrac ? { horizonFrac, horizonBlend: horizonBlend ?? 0.75 } : {}),
        ...(shadowTarget && (rep as unknown as { shadowStats?: { intensity?: number } }).shadowStats?.intensity ? { shadowGain: shadowTarget / (rep as unknown as { shadowStats: { intensity: number } }).shadowStats.intensity } : {}), shadowDarkPath: path.join(aDir, "shadow-dark.png"), ...(applied.glass ? { edgeRgbPath: path.join(aDir, "edge-rgb.png") } : {}), ...(prof.params.framing ?? {}) } });
    await add("hybrid-photoroom-shadow", path.join(dir, "result.jpg"), { background: bg.slug, backgroundName: bg.name, maskProvider: "photoroom-live", maskId: m[0].id,
      engine: ENGINE_TAG, ...(gallery ? { gallery, horizonFrac, ...(shadowTarget ? { shadowTarget } : {}) } : {}), corrections: applied, correctionsRequested: corrections ?? {}, shadow: pad ? "photoroom-isolated-padded" : "photoroom-isolated" }, { ...r, analysis: rep });
  }
  await db.query("UPDATE photos SET status = 'needs_review' WHERE id = $1", [photoId]);
  // free photo check, if it has not run yet (uses the sandbox outline when there is one, else this result's outline)
  if (!p.screening) { const { screenPhotoById } = await import("@/lib/photo/screening"); await screenPhotoById(db, photoId); }
  return { analysis: rep };
}
