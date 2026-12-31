// Background worker loop. Runs either inside the web server process (local, default) or as its own process
// (`npm run worker`, set JOB_RUNNER=external). Work is I/O bound (calls to external services), handled one job at a
// time, and yields between jobs so the website stays responsive.
import os from "node:os";
import type { Db } from "@/lib/db";
import { claim, fail, recoverStale, succeed } from "@/lib/jobs/queue";
import { HANDLERS, PermanentError } from "@/lib/jobs/handlers";
import { BudgetError, jobScope, markUncertain } from "@/lib/spend";

/** A network failure before any answer from the provider ("fetch failed", DNS, connection refused/reset). */
export function isUnreachable(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return /^Could not reach /.test(m) && !/timeout|aborted/i.test(m);
}

/** Seconds until Photoroom accepts calls again, from its HTTP 429 answer ("Expected available in N seconds"). */
export function throttledFor(e: unknown): number | null {
  const m = e instanceof Error ? e.message : String(e);
  if (!/HTTP 429/.test(m)) return null;
  const s = m.match(/available in (\d+) seconds/);
  return s ? Number(s[1]) : 3600;
}

/** Business work (research, imports, checks) runs in its own lane so it never waits behind long photography queues. */
export const BUSINESS_KINDS = ["legacy.import", "research.discover", "research.check_site", "provider.check", "system.selftest"];

/** Slow website research stays in the business lane only, so photo jobs (e.g. classifying a new gallery) never wait behind it. */
export const RESEARCH_KINDS = ["research.discover", "research.check_site"];

export async function runOnce(db: Db, worker: string, f: typeof fetch = fetch, kinds?: string[], exclude?: string[]): Promise<boolean> {
  const job = await claim(db, worker, kinds, exclude);
  if (!job) return false;
  const h = HANDLERS[job.kind];
  if (!h) { await fail(db, job.id, `No handler for job kind "${job.kind}"`, { retryable: false }); return true; }
  try {
    await succeed(db, job.id, await jobScope.run({ jobId: job.id }, () => h({ db, job, fetch: f })));
  } catch (e) {
    if (e instanceof BudgetError && e.waitUntil) {
      // free daily sandbox allowance used up: nothing was sent; the approved call waits for tomorrow's free allowance
      await db.query("UPDATE jobs SET status = 'queued', attempts = GREATEST(attempts - 1, 0), run_after = $2, locked_at = NULL, locked_by = NULL, last_error = $3 WHERE id = $1",
        [job.id, e.waitUntil.toISOString(), e.message]);
      return true;
    }
    const thr = throttledFor(e);
    if (thr) {
      // Photoroom's free sandbox allowance is used up on THEIR clock (it does not reset at midnight UTC): their 429
      // answer says when it will be available. Nothing was charged; the job waits until then without using an
      // attempt, and no other call is sent before that time (see assertAllowed).
      const until = new Date(Date.now() + (thr + 120) * 1000);
      await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_throttle', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()",
        [JSON.stringify({ until: until.toISOString(), seen: new Date().toISOString() })]);
      await db.query("UPDATE jobs SET status = 'queued', attempts = GREATEST(attempts - 1, 0), run_after = $2, locked_at = NULL, locked_by = NULL, last_error = $3 WHERE id = $1",
        [job.id, until.toISOString(), `Photoroom sandbox allowance used up on their side; waits until ${until.toISOString()}`]);
      return true;
    }
    if (isUnreachable(e) && Date.now() - new Date(job.created_at ?? Date.now()).getTime() < 3 * 86400_000) {
      // no connection (PC asleep, network down): nothing reached Photoroom and no call was counted; the approved job
      // waits 10 minutes and tries again without using up an attempt (up to 3 days after it was queued)
      await db.query("UPDATE jobs SET status = 'queued', attempts = GREATEST(attempts - 1, 0), run_after = now() + interval '10 minutes', locked_at = NULL, locked_by = NULL, last_error = $2 WHERE id = $1",
        [job.id, e instanceof Error ? e.message.slice(0, 500) : String(e)]);
      return true;
    }
    // a second call of this job whose outcome is unknown: not retried automatically (prevents uncontrolled retries)
    const unk = await db.query<{ n: number }>("SELECT count(*)::int n FROM usage_events WHERE job_id = $1 AND state = 'uncertain'", [job.id]);
    if (Number(unk[0]?.n ?? 0) >= 2) {
      await fail(db, job.id, `Two calls of this job ended without a clear answer from the provider (both counted). Not retried automatically. Last: ${e instanceof Error ? e.message : String(e)}`, { retryable: false });
      return true;
    }
    // budget and permanent problems are not retried automatically: they need a decision from you
    await fail(db, job.id, e, { retryable: !(e instanceof BudgetError || e instanceof PermanentError) });
  } finally {
    // a reservation the handler never settled (an error between reserving and recording): outcome unknown, counted
    await markUncertain(db, [job.id]).catch(() => 0);
  }
  return true;
}

/** Photoroom render jobs that may run in parallel lanes (network-bound; the local checks they hand off stay serial). */
export const RENDER_KINDS = ["photo.scene_render", "photo.scene_render_paid"];
export const MAX_RENDER_LANES = 3;
/** Lanes for parallel renders: 0 (default) = renders stay in the main lane exactly as before. */
export async function renderConcurrency(db: Db): Promise<number> {
  const v = (await db.query<{ value: { n?: number } }>("SELECT value FROM app_settings WHERE key = 'render_concurrency'").catch(() => []))[0]?.value?.n ?? 0;
  return Math.max(0, Math.min(MAX_RENDER_LANES, Number(v) || 0));
}

export function startRunner(db: Db, opts: { idleMs?: number } = {}): { stop: () => Promise<void> } {
  const worker = `${os.hostname()}:${process.pid}`;
  let stopped = false;
  let lanes = 0, lanesAt = 0, forcedUntil = 0;
  const currentLanes = async () => { if (Date.now() - lanesAt > 10_000) { lanes = Date.now() < forcedUntil ? 0 : await renderConcurrency(db); lanesAt = Date.now(); } return lanes; };
  // safety: errors, memory, responsiveness or duplicate requests switch the render lanes off at once (recorded)
  const watchdog = (async () => { const { startWatchdog } = await import("@/lib/jobs/watchdog");
    return startWatchdog(db, { getLanes: () => lanes, forceSequential: (why) => { lanes = 0; lanesAt = Date.now(); forcedUntil = Date.now() + 15_000; console.warn("[jobs] parallel rendering switched off:", why); } }); })();
  const renderLanes = Array.from({ length: MAX_RENDER_LANES }, (_, i) => (async () => {
    while (!stopped) {
      let worked = false;
      if (i < (await currentLanes())) {
        try { worked = await runOnce(db, `${worker}:render${i}`, fetch, RENDER_KINDS); } catch (e) { console.error(`[jobs:render${i}]`, e instanceof Error ? e.message : e); }
      }
      await new Promise((r) => setTimeout(r, worked ? 50 : opts.idleMs ?? 1500));
    }
  })());
  const loop = (async () => {
    await recoverStale(db, 10).catch(() => 0);
    let lastRecover = Date.now();
    while (!stopped) {
      let worked = false;
      const exclude = (await currentLanes()) > 0 ? [...RESEARCH_KINDS, ...RENDER_KINDS] : RESEARCH_KINDS;
      try { worked = await runOnce(db, worker, fetch, undefined, exclude); } catch (e) { console.error("[jobs]", e instanceof Error ? e.message : e); }
      if (Date.now() - lastRecover > 60_000) { await recoverStale(db, 10).catch(() => 0); lastRecover = Date.now(); }
      await new Promise((r) => setTimeout(r, worked ? 50 : opts.idleMs ?? 1500));
    }
  })();
  // second lane: business jobs only, plus the research scheduler (does nothing unless research is switched on)
  const lane = (async () => {
    let lastTick = 0;
    while (!stopped) {
      let worked = false;
      try { worked = await runOnce(db, `${worker}:business`, fetch, BUSINESS_KINDS); } catch (e) { console.error("[jobs:business]", e instanceof Error ? e.message : e); }
      if (Date.now() - lastTick > 5 * 60_000) {
        lastTick = Date.now();
        try { const { researchTick } = await import("@/lib/research"); await researchTick(db, `${worker}:${process.pid}`); } catch (e) { console.error("[research]", e instanceof Error ? e.message : e); }
      }
      await new Promise((r) => setTimeout(r, worked ? 50 : opts.idleMs ?? 1500));
    }
  })();
  return { stop: async () => { stopped = true; await loop; await lane; await Promise.all(renderLanes); await (await watchdog).stop(); } };
}
