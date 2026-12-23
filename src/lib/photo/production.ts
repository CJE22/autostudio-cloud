// Paid production with Photoroom (Plus plan). Safeguards around every paid call:
//  1. Paid processing is OFF until you confirm your subscription in Settings, and then runs only inside a batch you
//     approved (one at a time; it switches itself off when the batch ends).
//  2. Before EVERY call: the production key is set; Photoroom reports exactly the plan and image allocation you
//     confirmed (a different plan or a larger allocation - e.g. an upgrade - stops everything); enough images remain;
//     your own monthly maximum in this app is not exceeded.
//  3. Each call is reserved in the database before it is sent and never given back: a batch can never use more than
//     its approved maximum, not even after a crash.
//  4. A photo is never sent twice in paid production (any batch): its earlier result is reused.
//  5. No retries. After every call the balance must drop by exactly one image, otherwise the batch stops.
//  6. Only background removal and Photoroom's shadow are requested (the same fixed field list as the live trial).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { PermanentError } from "@/lib/jobs/errors";
import { abs, rel, resultDir } from "@/lib/photo/storage";
import { externalAllowed, type PhotoRow } from "@/lib/photo/policy";
import { getAccount, liveEdit, stepRequest, type TrialAccount } from "@/lib/providers/photoroom-live";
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
  return Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM production_calls WHERE claimed_at >= date_trunc('month', now()) AND error IS NULL"))[0].n);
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
  calls_used: number; calls_done: number; purpose: string | null; account_check: { plan: string | null; subscription: number | null } | null; shadow_style: string | null }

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
  const composeAll = b.purpose === "portfolio_test";
  const compose = async (photoId: string, padId: string) => {
    const { SIMPLE_BACKGROUNDS } = await import("@/lib/jobs/photo-handlers");
    for (const bg of composeAll ? Object.keys(SIMPLE_BACKGROUNDS) : [background])
      await enqueue(db, "photo.native_compose", { batchId, photoId, padId, background: bg }, { key: `native_compose:${batchId}:${photoId}:${bg}`, maxAttempts: 2 });
  };
  try {
    // a call claimed earlier without a saved result means the app stopped mid-call: never repeat it
    const open = await db.query("SELECT 1 FROM production_calls WHERE batch_id = $1 AND done_at IS NULL AND error IS NULL", [batchId]);
    if (open.length || b.calls_used !== b.calls_done) { await stop(db, batchId, "A paid call was interrupted (the app stopped during the call). It is not repeated.", "stopped"); return { stopped: true }; }
    await db.query("UPDATE photo_batches SET status = 'running' WHERE id = $1", [batchId]);
    let reused = 0;
    for (const photoId of b.photo_ids) {
      b = await load();
      if (b.status !== "running") return { stopped: true };
      const prev = (await db.query<{ version_id: string | null; batch_id: string }>("SELECT version_id, batch_id FROM production_calls WHERE photo_id = $1", [photoId]))[0];
      if (prev?.version_id) { await compose(photoId, prev.version_id); reused++; continue; }   // never paid twice
      if (prev) continue;                                                                       // failed earlier: not retried
      const p = (await db.query<PhotoRow & { shot_type: string | null }>("SELECT * FROM photos WHERE id = $1", [photoId]))[0];
      if (!p || !(await externalAllowed(db, p)).ok || p.shot_type !== "exterior") { await stop(db, batchId, `${p?.original_name ?? photoId} may not be sent (not an exterior you confirmed, or not authorized).`, "stopped"); return { stopped: true }; }
      const st = await liveState(db);
      if (st?.armed_batch_id !== batchId) { await stop(db, batchId, "Paid processing was switched off.", "stopped"); return { stopped: true }; }
      if (!isSet("PHOTOROOM_PRODUCTION_KEY")) { await stop(db, batchId, "The production key was removed.", "stopped"); return { stopped: true }; }
      const remaining = b.photo_ids.length - b.photo_ids.indexOf(photoId);
      const account = await getAccount(f, "production");
      const reasons = evaluateProduction(account, plan, 1, await productionCallsThisMonth(db));
      if (b.account_check && (account.plan !== b.account_check.plan || account.subscription !== b.account_check.subscription)) reasons.push("Photoroom's plan changed since you approved this batch.");
      if (reasons.length) { await stop(db, batchId, `${reasons.join(" ")} (${remaining} photo(s) not processed)`, "stopped"); return { stopped: true }; }
      // reserve: the counter only goes up, never past the approved maximum
      const r = await db.query("UPDATE photo_batches SET calls_used = calls_used + 1 WHERE id = $1 AND calls_used < calls_planned RETURNING calls_used", [batchId]);
      if (!r.length) { await stop(db, batchId, "The approved maximum number of calls was reached.", "stopped"); return { stopped: true }; }
      const claimed = await db.query("INSERT INTO production_calls (photo_id, batch_id) VALUES ($1, $2) ON CONFLICT (photo_id) DO NOTHING RETURNING photo_id", [photoId, batchId]);
      if (!claimed.length) { await stop(db, batchId, "A photo was claimed by another batch at the same time. Stopped as a precaution.", "stopped"); return { stopped: true }; }
      let png: Buffer, headers: Record<string, string>; let rq: ReturnType<typeof stepRequest>;
      try {
        rq = stepRequest("hd_shadow_padded", { width: Number(p.width), height: Number(p.height) }, b.shadow_style ?? "auto");
        const { forPadded } = await import("@/lib/providers/photoroom");
        ({ png, headers } = await liveEdit(f, { fields: rq.fields, headers: rq.headers, image: await forPadded(fs.readFileSync(abs(p.original_path)), { width: Number(p.width), height: Number(p.height) }), filename: p.original_name }, "production"));
      } catch (e) {
        const msg = redact(e instanceof Error ? e.message : String(e));
        await db.query("UPDATE production_calls SET error = $2 WHERE photo_id = $1", [photoId, msg.slice(0, 500)]);
        await recordUsage(db, { provider: "photoroom", operation: "production.edit", ok: false, sandbox: false, units: 0, costUsd: 0, detail: msg, jobId: job.id });
        await stop(db, batchId, `${p.original_name}: ${msg}`, "stopped"); return { stopped: true };
      }
      const price = plan ? plan.monthly_price_usd / plan.subscription : 0;
      await recordUsage(db, { provider: "photoroom", operation: "production.edit", ok: true, sandbox: false, units: 1, costUsd: price, jobId: job.id, detail: `paid batch ${batchId.slice(0, 8)}` });
      const versionId = crypto.randomUUID(), dir = resultDir(p.id, versionId);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "photoroom-production-hd_shadow_padded.png");
      fs.writeFileSync(file, png);
      fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ step: "hd_shadow_padded", fields: rq.fields, headers: rq.headers, response: headers }, null, 1));
      await db.query(`INSERT INTO photo_versions (id, photo_id, kind, path, provider, sandbox, params, checks, review)
         VALUES ($1, $2, 'cutout', $3, 'photoroom-live-hd-shadow-padded', false, $4, $5, 'pending')`,
        [versionId, p.id, rel(file), JSON.stringify({ batchId, production: true, step: "hd_shadow_padded", fields: rq.fields, headers: rq.headers, relight: false, beautify: false, generative: "shadow only" }),
          JSON.stringify({ uncertainty: headers["x-uncertainty-score"] ? Number(headers["x-uncertainty-score"]) : null })]);
      await db.query("UPDATE production_calls SET version_id = $2, done_at = now() WHERE photo_id = $1", [photoId, versionId]);
      await db.query("UPDATE photo_batches SET calls_done = calls_done + 1 WHERE id = $1", [batchId]);
      await compose(p.id, versionId);
      const after = await getAccount(f, "production");
      if (account.available === null || after.available === null || account.available - after.available !== 1) {
        await stop(db, batchId, `After ${p.original_name} the balance went from ${account.available} to ${after.available}, not down by exactly 1. Stopped as a precaution.`, "stopped");
        return { stopped: true };
      }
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
