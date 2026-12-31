// Parallel-render safety and resource measurement (Casey, 30 Dec 2026 23:12: two simultaneous Photoroom calls, and
// "if parallel processing causes errors, excessive memory usage or duplicate requests, automatically return to
// sequential processing"). Samples this PC's memory, CPU and responsiveness while jobs run, and switches the render
// lanes off by itself (recorded, with the reason) when a limit is crossed. Switching back on is your decision.
import os from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Db } from "@/lib/db";

export const LIMITS = { rssMb: 3072, minFreeMemPct: 8, lagP99Ms: 2000, lagStrikes: 3 };
export type Sample = { t: string; rssMb: number; heapMb: number; procCpuPct: number; sysCpuPct: number; freeMemPct: number; lagP99Ms: number; running: number; lanes: number };

const RENDER = "('photo.scene_render', 'photo.scene_render_paid')";
/** Why parallel rendering must stop now, if it must (pure decision on measured values; tested). */
export function fallbackReason(o: { rssMb: number; freeMemPct: number; lagP99Ms: number; lagStrikes: number; renderErrors: string[]; duplicates: string[] }): string | null {
  if (o.duplicates.length) return `duplicate render requests detected (${o.duplicates.slice(0, 3).join(", ")})`;
  if (o.renderErrors.length) return `a render failed while running in parallel: ${o.renderErrors[0].slice(0, 200)}`;
  if (o.rssMb > LIMITS.rssMb) return `AutoStudio used ${Math.round(o.rssMb)} MB of memory (limit ${LIMITS.rssMb} MB)`;
  if (o.freeMemPct < LIMITS.minFreeMemPct) return `the PC had only ${o.freeMemPct.toFixed(1)}% memory free (limit ${LIMITS.minFreeMemPct}%)`;
  if (o.lagStrikes >= LIMITS.lagStrikes) return `AutoStudio stopped responding promptly (${Math.round(o.lagP99Ms)} ms delays, ${o.lagStrikes} times in a row)`;
  return null;
}

/** Errors that point at parallel calls (not the safeguards' own refusals before any call, e.g. "Not sent", allowance). */
export const parallelError = (e: string) => /Photoroom answered|No answer from Photoroom|Unexpected answer|status 429|timeout|ECONNRESET|socket|already ran on paid credits/i.test(e);

export function startWatchdog(db: Db, opts: { getLanes: () => number; forceSequential: (reason: string) => void }) {
  const h = monitorEventLoopDelay({ resolution: 20 }); h.enable();
  let lastCpu = process.cpuUsage(), lastT = process.hrtime.bigint(), lastSys = os.cpus().map((c) => c.times);
  let since = new Date(), strikes = 0, stopped = false;
  const samples: Sample[] = [];
  const tick = async () => {
    const running = Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE status = 'running'").catch(() => [{ n: 0 }]))[0]?.n ?? 0);
    const lanes = opts.getLanes();
    const now = process.hrtime.bigint(), el = Number(now - lastT) / 1e6; const cu = process.cpuUsage(lastCpu);
    const sys = os.cpus().map((c) => c.times); let idle = 0, tot = 0;
    sys.forEach((t, i) => { const p = lastSys[i] ?? t; const d = (k: keyof typeof t) => t[k] - p[k]; const all = d("user") + d("nice") + d("sys") + d("idle") + d("irq"); tot += all; idle += d("idle"); });
    lastCpu = process.cpuUsage(); lastT = now; lastSys = sys;
    const m = process.memoryUsage();
    const s: Sample = { t: new Date().toISOString(), rssMb: +(m.rss / 1048576).toFixed(0), heapMb: +(m.heapUsed / 1048576).toFixed(0),
      procCpuPct: +(((cu.user + cu.system) / 1000) / el / os.cpus().length * 100).toFixed(1), sysCpuPct: tot ? +((1 - idle / tot) * 100).toFixed(1) : 0,
      freeMemPct: +(os.freemem() / os.totalmem() * 100).toFixed(1), lagP99Ms: +(h.percentile(99) / 1e6).toFixed(0), running, lanes };
    h.reset();
    if (running > 0 || lanes > 0) { samples.push(s); if (samples.length > 720) samples.shift(); }
    if (lanes > 0) {
      strikes = s.lagP99Ms > LIMITS.lagP99Ms ? strikes + 1 : 0;
      const errs = await db.query<{ last_error: string }>(`SELECT last_error FROM jobs WHERE kind IN ${RENDER} AND status = 'failed' AND finished_at > $1 AND locked_by IS NULL AND last_error IS NOT NULL`, [since]).catch(() => []);
      const dups = await db.query<{ k: string }>(`SELECT payload->>'expId' || ':' || (payload->>'photoId') k FROM jobs WHERE kind IN ${RENDER} AND created_at > now() - interval '2 days' GROUP BY 1 HAVING count(*) FILTER (WHERE status IN ('running', 'succeeded')) > 1`).catch(() => []);
      const why = fallbackReason({ rssMb: s.rssMb, freeMemPct: s.freeMemPct, lagP99Ms: s.lagP99Ms, lagStrikes: strikes, renderErrors: errs.map((e) => e.last_error).filter(parallelError), duplicates: dups.map((d) => d.k) });
      if (why) {
        opts.forceSequential(why);
        await db.query("INSERT INTO app_settings (key, value) VALUES ('render_concurrency', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
          [JSON.stringify({ n: 0, by: "automatic fallback", reason: why, at: s.t })]).catch(() => null);
        await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('system', 'render.parallel_off', 'render lanes', $1)", [JSON.stringify({ reason: why, sample: s })]).catch(() => null);
        strikes = 0;
      }
    } else since = new Date();
  };
  const flush = async () => { if (samples.length) await db.query("INSERT INTO app_settings (key, value) VALUES ('perf_samples', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [JSON.stringify(samples.slice(-720))]).catch(() => null); };
  (async () => { let n = 0; while (!stopped) { await new Promise((r) => setTimeout(r, 5000)); await tick().catch(() => null); if (++n % 6 === 0) await flush(); } })();
  return { stop: async () => { stopped = true; h.disable(); await flush(); } };
}
