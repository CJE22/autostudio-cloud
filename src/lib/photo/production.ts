// Paid production with Photoroom (Plus plan). Safeguards around every paid call:
//  1. Paid processing is OFF until you confirm your subscription in Settings, and then runs only inside a batch you
//     approved (one at a time; it switches itself off when the batch ends).
//  2. Before EVERY call: the production key is set; Photoroom reports exactly the plan and image allocation you
//     confirmed (a different plan or a larger allocation - e.g. an upgrade - stops everything); enough images remain;
//     your own monthly maximum in this app is not exceeded.
//  3. Each call is reserved in the database before it is sent and never given back: a batch can never use more than
//     its approved maximum, not even after a crash.
//  4. A photo's step is never paid twice by accident: its earlier result is reused. Reprocessing (a correction) is
//     possible only in a correction batch you approve explicitly, with its reason, as attempt 2, 3, ...
//  5. No retries. After every call the balance must drop by exactly the images that call uses (1, or 0.2 for the
//     Remove Background outline), otherwise the batch stops.
//  6. Only background removal and Photoroom's shadow are requested (the same fixed field list as the live trial).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { PermanentError } from "@/lib/jobs/errors";
import { abs, rel, resultDir } from "@/lib/photo/storage";
import { externalAllowed, type PhotoRow } from "@/lib/photo/policy";
import { getAccount, interiorOutlineRequest, liveEdit, liveSegment, stepRequest, type TrialAccount } from "@/lib/providers/photoroom-live";
import { recordUsage } from "@/lib/spend";
import { isSet, redact } from "@/lib/env";
import { disarm, liveState } from "@/lib/photo/live-trial";

export const PRODUCTION_BATCH_MAX = 200;      // a single batch can never plan more calls than this
export const FIRST_TEST_MAX = 30;             // your first production test

export interface ProductionPlan {
  plan: string; subscription: number; fields: string[]; monthly_price_usd: number; monthly_max_calls: number;
  confirmed_at: string; attestation: string;
}

export async function productionPlan(db: Db): Promise<ProductionPlan | null> {
  const r = await db.query<{ value: ProductionPlan | Record<string, never> }>("SELECT value FROM app_settings WHERE key = 'photoroom_production'");
  const v = r[0]?.value as ProductionPlan | undefined;
  return v && v.plan && v.subscription ? v : null;
}

export const accountFields = (a: TrialAccount) => [...Object.keys(a.raw).filter((k) => k !== "unexpectedFields"), ...(a.unexpected ?? [])].sort();

/** Calls used in paid production this calendar month (claimed calls; an interrupted call counts). */
export async function productionCallsThisMonth(db: Db): Promise<number> {
  const calls = Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM production_calls WHERE claimed_at >= date_trunc('month', now()) AND error IS NULL"))[0].n);
  // empty-scene generations are paid calls too (a failed one may still have used an image, so it counts as one)
  const plates = Number((await db.query<{ n: number }>(`SELECT COALESCE(sum(CASE WHEN ok THEN units ELSE 1 END), 0)::int n FROM usage_events
    WHERE provider = 'photoroom' AND operation IN ('environment_plate', 'production.guided_bg_test', 'production.collection_test') AND NOT sandbox AND created_at >= date_trunc('month', now())`))[0].n);
  return calls + plates;
}

/** The rules a paid call must meet. Empty list = allowed. */
export function evaluateProduction(a: TrialAccount, p: ProductionPlan | null, callsNeeded: number, usedThisMonth: number): string[] {
  const reasons: string[] = [];
  if (!p) return ["Your Photoroom subscription is not confirmed in Settings, so paid processing is off."];
  if (a.plan !== p.plan) reasons.push(`Photoroom now reports the plan "${a.plan}", not the "${p.plan}" you confirmed. Paid processing stopped; confirm the subscription again in Settings if you changed it.`);
  if (a.subscription !== p.subscription) reasons.push(`Photoroom now reports ${a.subscription} images per period, not the ${p.subscription} you confirmed (an upgrade or change?). Paid processing stopped.`);
  const now = accountFields(a).join(","), then = [...p.fields].sort().join(",");
  if (now !== then) reasons.push(`Photoroom's account answer changed shape (${now} vs ${then} at confirmation). Stopped as a precaution.`);
  if (a.available === null) reasons.push("Photoroom did not report the remaining images.");
  else if (a.available < callsNeeded) reasons.push(`Only ${a.available} images left in your subscription; this needs ${callsNeeded}.`);
  if (usedThisMonth + callsNeeded > p.monthly_max_calls) reasons.push(`Your monthly maximum in AutoStudio is ${p.monthly_max_calls} calls; ${usedThisMonth} used this month, this needs ${callsNeeded}.`);
  return reasons;
}

interface ProdBatch { id: string; status: string; mode: string; photo_ids: string[]; unchanged_ids: string[]; operations: string[]; calls_planned: number;
  calls_used: number; calls_done: number; purpose: string | null; account_check: { plan: string | null; subscription: number | null } | null; shadow_style: string | null;
  steps: Record<string, Step[]>; correction_reason: string | null }

export type Step = "hd_shadow_padded" | "interior_segment" | "interior_outline";
/** Images Photoroom takes per successful call on the Plus plan: the Image Editing API (v2/edit) uses 1; the Remove
 *  Background API (v1/segment) uses 0.2 (docs.photoroom.com, "How are API calls billed"). */
export const IMAGES_PER_CALL: Record<Step, number> = { hd_shadow_padded: 1, interior_segment: 0.2, interior_outline: 1 };
export const STEP_LABEL: Record<Step, string> = { hd_shadow_padded: "exterior: background and shadow", interior_segment: "interior: outline 1", interior_outline: "interior: outline 2" };

/** Paid steps for a photo type. Exteriors (and open-door/tailgate views): one call. Interiors: two outlines, so the
 *  scenery seen through the windows can be replaced only where both agree it is not part of the vehicle; if there is
 *  nothing outside to replace, or separation is not safe, the original is kept unchanged and flagged. Close-ups of
 *  vehicle parts (badges, wheels, engine...): no call, delivered as photographed. */
export async function stepsFor(shotType: string | null): Promise<Step[]> {
  const { CLOSE_UPS } = await import("@/lib/photo/classify");
  if (!shotType) return [];
  if (shotType === "exterior" || shotType === "mixed") return ["hd_shadow_padded"];
  if ((CLOSE_UPS as readonly string[]).includes(shotType)) return [];
  return ["interior_segment", "interior_outline"];
}

/** The studio shown through the windows of interiors, matching the exterior background colour. */
export const INTERIOR_STUDIO: Record<string, string> = { light_gray: "soft-gray-booth", mid_gray: "soft-gray-booth", white: "bright-white-studio", dark: "charcoal-studio" };

export const backgroundOf = (b: Pick<ProdBatch, "operations">) => b.operations.find((o) => o.startsWith("native:"))?.slice(7) ?? "light_gray";

async function stop(db: Db, batchId: string, reason: string, status: "done" | "stopped") {
  await db.query("UPDATE photo_batches SET status = $2, finished_at = now(), stop_reason = $3 WHERE id = $1", [batchId, status, reason.slice(0, 500)]);
  await disarm(db, `${status === "done" ? "Finished" : "Stopped"}: ${reason}`);
  await db.query("INSERT INTO notifications (level, title, body, link) VALUES ($1, $2, $3, $4)",
    [status === "done" ? "info" : "attention", status === "done" ? "Paid batch finished; paid processing switched off" : "Paid batch stopped; paid processing switched off",
      reason.slice(0, 500), `/studio/batches/${batchId}`]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('system', $1, $2, $3)", [`production.${status}`, batchId, JSON.stringify({ reason: reason.slice(0, 500) })]);
}

type Ctx = { db: Db; job: { id: number; payload: unknown }; fetch: typeof fetch };

export async function runProduction({ db, job, fetch: f }: Ctx): Promise<unknown> {
  const { batchId } = job.payload as { batchId: string };
  const load = async () => (await db.query<ProdBatch>("SELECT * FROM photo_batches WHERE id = $1", [batchId]))[0];
  let b = await load();
  if (!b || b.mode !== "production") throw new PermanentError("Not a paid production batch.");
  if (!["approved", "running"].includes(b.status)) throw new PermanentError(`Batch is ${b.status}.`);
  const plan = await productionPlan(db);
  const background = backgroundOf(b);
  const correction = !!b.correction_reason;
  const { SIMPLE_BACKGROUNDS } = await import("@/lib/jobs/photo-handlers");
  const finish = async (photoId: string, kind: "exterior" | "interior", padId?: string) => {
    const { ENVIRONMENTS, ENV, plateReady } = await import("@/lib/photo/environments");
    if (kind === "exterior" && padId) {
      // the same paid cutout makes every background locally ($0): flat colours and the six environments
      const flats = b.purpose === "portfolio_test" ? Object.keys(SIMPLE_BACKGROUNDS) : background in SIMPLE_BACKGROUNDS ? [background] : [];
      const envs = b.purpose === "portfolio_test" ? ENVIRONMENTS.map((e) => e.key).filter(plateReady) : ENV[background] ? [background] : [];
      for (const bg of flats) await enqueue(db, "photo.native_compose", { batchId, photoId, padId, background: bg }, { key: `native_compose:${batchId}:${photoId}:${bg}`, maxAttempts: 2, priority: 9 });
      for (const e of envs) await enqueue(db, "photo.environment_compose", { photoId, padId, env: e }, { key: `env_compose:${padId}:${e}`, maxAttempts: 2, priority: 9 });
    } else if (kind === "interior") {
      // interiors show the chosen environment through the windows (its own scene); plain colours use the studio
      const jobsFor: { bg: string; env?: string }[] = [];
      if (b.purpose === "portfolio_test") {
        for (const st of new Set(Object.values(INTERIOR_STUDIO))) jobsFor.push({ bg: st });
        for (const e of ENVIRONMENTS) if (plateReady(e.key)) jobsFor.push({ bg: e.interiorStudio, env: e.key });
      } else if (ENV[background]) jobsFor.push({ bg: ENV[background].interiorStudio, env: background });
      else jobsFor.push({ bg: INTERIOR_STUDIO[background] ?? "soft-gray-booth" });
      for (const j of jobsFor)
        await enqueue(db, "photo.interior_render", { photoId, background: j.bg, env: j.env, profileVersion: null, production: true, batchId }, { key: `interior_render:${batchId}:${photoId}:${j.env ?? j.bg}`, maxAttempts: 2, priority: 9 });
    }
  };
  try {
    const open = await db.query("SELECT 1 FROM production_calls WHERE batch_id = $1 AND done_at IS NULL AND error IS NULL", [batchId]);
    if (open.length || b.calls_used !== b.calls_done) { await stop(db, batchId, "A paid call was interrupted (the app stopped during the call). It is not repeated.", "stopped"); return { stopped: true }; }
    await db.query("UPDATE photo_batches SET status = 'running' WHERE id = $1", [batchId]);
    let reused = 0;
    for (const photoId of b.photo_ids) {
      const p = (await db.query<PhotoRow & { shot_type: string | null }>("SELECT * FROM photos WHERE id = $1", [photoId]))[0];
      const steps = b.steps?.[photoId] ?? [];
      if (!p || !(await externalAllowed(db, p)).ok || !steps.length || JSON.stringify(steps) !== JSON.stringify(await stepsFor(p.shot_type))) {
        await stop(db, batchId, `${p?.original_name ?? photoId} may not be sent (photo type changed since approval, or not authorized).`, "stopped"); return { stopped: true };
      }
      let padId: string | undefined;
      for (const step of steps) {
        b = await load();
        if (b.status !== "running") return { stopped: true };
        const prev = (await db.query<{ version_id: string | null; mask_id: string | null; error: string | null; attempt: number }>(
          "SELECT version_id, mask_id, error, attempt FROM production_calls WHERE photo_id = $1 AND step = $2 ORDER BY attempt DESC LIMIT 1", [photoId, step]))[0];
        if (prev && !correction) {                       // never paid twice by accident: reuse, or (after an error) skip
          if (prev.version_id) padId = prev.version_id;
          reused++; continue;
        }
        const attempt = (prev?.attempt ?? 0) + 1;
        const st = await liveState(db);
        if (st?.armed_batch_id !== batchId) { await stop(db, batchId, "Paid processing was switched off.", "stopped"); return { stopped: true }; }
        if (!isSet("PHOTOROOM_PRODUCTION_KEY")) { await stop(db, batchId, "The production key was removed.", "stopped"); return { stopped: true }; }
        const account = await getAccount(f, "production");
        const reasons = evaluateProduction(account, plan, 1, await productionCallsThisMonth(db));
        if (b.account_check && (account.plan !== b.account_check.plan || account.subscription !== b.account_check.subscription)) reasons.push("Photoroom's plan changed since you approved this batch.");
        if (reasons.length) { await stop(db, batchId, `${reasons.join(" ")} (stopped before ${p.original_name})`, "stopped"); return { stopped: true }; }
        const r = await db.query("UPDATE photo_batches SET calls_used = calls_used + 1 WHERE id = $1 AND calls_used < calls_planned RETURNING calls_used", [batchId]);
        if (!r.length) { await stop(db, batchId, "The approved maximum number of calls was reached.", "stopped"); return { stopped: true }; }
        const claimed = await db.query("INSERT INTO production_calls (photo_id, step, attempt, batch_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING photo_id", [photoId, step, attempt, batchId]);
        if (!claimed.length) { await stop(db, batchId, "A photo was claimed by another batch at the same time. Stopped as a precaution.", "stopped"); return { stopped: true }; }
        const dims = { width: Number(p.width), height: Number(p.height) };
        const original = fs.readFileSync(abs(p.original_path));
        let saved: { version_id?: string; mask_id?: string } = {};
        try {
          if (step === "hd_shadow_padded") {
            const rq = stepRequest("hd_shadow_padded", dims, b.shadow_style ?? "auto");
            const { forPadded } = await import("@/lib/providers/photoroom");
            const { png, headers } = await liveEdit(f, { fields: rq.fields, headers: rq.headers, image: await forPadded(original, dims), filename: p.original_name }, "production");
            const versionId = crypto.randomUUID(), dir = resultDir(p.id, versionId);
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, "photoroom-production-hd_shadow_padded.png");
            fs.writeFileSync(file, png);
            fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ step, fields: rq.fields, headers: rq.headers, response: headers }, null, 1));
            await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
               VALUES ($1, $2, 'cutout', $3, 'photoroom-live-hd-shadow-padded', false, $4, $5, 'pending')`,
              [versionId, p.id, rel(file), JSON.stringify({ batchId, production: true, attempt, step, fields: rq.fields, headers: rq.headers, relight: false, beautify: false, generative: "shadow only" }),
                JSON.stringify({ uncertainty: headers["x-uncertainty-score"] ? Number(headers["x-uncertainty-score"]) : null })]);
            saved = { version_id: versionId }; padId = versionId;
          } else {
            const { DIRS } = await import("@/lib/photo/storage");
            let png: Buffer, uncertainty: number | null = null;
            if (step === "interior_segment") ({ png, uncertainty } = await liveSegment(f, original, p.original_name, "production"));
            else ({ png } = await liveEdit(f, { ...interiorOutlineRequest(dims), image: original, filename: p.original_name }, "production"));
            const provider = step === "interior_segment" ? "photoroom-live" : "photoroom-interior-live";
            const file = path.join(DIRS.masks(), photoId, `${provider}-${attempt}.png`);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, png);
            const m = await db.query<{ id: string }>("INSERT INTO masks (photo_id, provider, path, sandbox, uncertainty) VALUES ($1, $2, $3, false, $4) RETURNING id", [photoId, provider, rel(file), uncertainty]);
            saved = { mask_id: m[0].id };
          }
        } catch (e) {
          const msg = redact(e instanceof Error ? e.message : String(e));
          await db.query("UPDATE production_calls SET error = $4 WHERE photo_id = $1 AND step = $2 AND attempt = $3", [photoId, step, attempt, msg.slice(0, 500)]);
          await recordUsage(db, { provider: "photoroom", operation: "production.edit", ok: false, sandbox: false, units: 0, costUsd: 0, detail: msg, jobId: job.id });
          await stop(db, batchId, `${p.original_name}: ${msg}`, "stopped"); return { stopped: true };
        }
        const price = plan ? plan.monthly_price_usd / plan.subscription : 0;
        await recordUsage(db, { provider: "photoroom", operation: "production.edit", ok: true, sandbox: false, units: 1, costUsd: price * IMAGES_PER_CALL[step], jobId: job.id, detail: `paid batch ${batchId.slice(0, 8)} · ${step}` });
        await db.query("UPDATE production_calls SET version_id = $4, mask_id = $5, done_at = now() WHERE photo_id = $1 AND step = $2 AND attempt = $3",
          [photoId, step, attempt, saved.version_id ?? null, saved.mask_id ?? null]);
        await db.query("UPDATE photo_batches SET calls_done = calls_done + 1 WHERE id = $1", [batchId]);
        const after = await getAccount(f, "production");
        const expected = IMAGES_PER_CALL[step];
        if (account.available === null || after.available === null || Math.abs(account.available - after.available - expected) > 0.001) {
          await stop(db, batchId, `After ${p.original_name} (${STEP_LABEL[step]}) the balance went from ${account.available} to ${after.available}, not down by exactly ${expected}. Stopped as a precaution.`, "stopped");
          return { stopped: true };
        }
      }
      await finish(photoId, steps[0] === "hd_shadow_padded" ? "exterior" : "interior", padId);
    }
    b = await load();
    await stop(db, batchId, `${b.calls_done} paid call(s) used of ${b.calls_planned} approved${reused ? `; ${reused} earlier result(s) reused at no cost` : ""}.`, "done");
    return { done: true };
  } catch (e) {
    const msg = redact(e instanceof Error ? e.message : String(e));
    await stop(db, batchId, `Unexpected error: ${msg}`, "stopped");
    throw new PermanentError(msg);
  }
}
