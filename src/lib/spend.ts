// Spending guard: every external call goes through here. Default monthly limits are $0, so paid usage is impossible
// until a limit is raised in Settings. Free allowances (e.g. Photoroom sandbox, 100 calls/day) are counted too.
import type { Db } from "@/lib/db";
import { redact } from "@/lib/env";

export class BudgetError extends Error {
  /** Set only when the FREE daily sandbox allowance is used up: nothing was sent, and the same approved call may simply
   *  wait for the next day's allowance (UTC midnight). Spending limits never set it. */
  waitUntil?: Date;
  constructor(message: string, waitUntil?: Date) { super(message); this.name = "BudgetError"; this.waitUntil = waitUntil; }
}

export function nextUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
}

export interface Limits { provider: string; monthly_limit_usd: number; daily_free_calls: number | null }

export async function limits(db: Db, provider: string): Promise<Limits> {
  const r = await db.query<Limits>("SELECT provider, monthly_limit_usd::float monthly_limit_usd, daily_free_calls FROM spending_limits WHERE provider = $1", [provider]);
  return r[0] ?? { provider, monthly_limit_usd: 0, daily_free_calls: null };
}

export async function monthSpend(db: Db, provider: string): Promise<number> {
  const r = await db.query<{ s: number }>(
    "SELECT COALESCE(SUM(cost_usd), 0)::float s FROM usage_events WHERE provider = $1 AND created_at >= date_trunc('month', now())",
    [provider]);
  return Number(r[0]?.s ?? 0);
}

/** Photoroom's sandbox key allows 1,000 free calls a month (and 100 a day). */
export const SANDBOX_MONTHLY_FREE = 1000;
export async function freeCallsThisMonth(db: Db, provider: string): Promise<number> {
  const r = await db.query<{ n: number }>(
    "SELECT COALESCE(SUM(units), 0)::int n FROM usage_events WHERE provider = $1 AND sandbox AND created_at >= date_trunc('month', now())", [provider]);
  return Number(r[0]?.n ?? 0);
}

export async function freeCallsToday(db: Db, provider: string): Promise<number> {
  const r = await db.query<{ n: number }>(
    "SELECT COALESCE(SUM(units), 0)::int n FROM usage_events WHERE provider = $1 AND sandbox AND created_at >= date_trunc('day', now())",
    [provider]);
  return Number(r[0]?.n ?? 0);
}

/** Throws BudgetError if the call would exceed the monthly limit, or the free daily allowance for sandbox calls. */
import { AsyncLocalStorage } from "node:async_hooks";
/** The job being run (set by the job runner), so a call can be reserved under it. */
export const jobScope = new AsyncLocalStorage<{ jobId: number }>();

export async function assertAllowed(db: Db, provider: string, call: { estCostUsd: number; sandbox?: boolean; units?: number }): Promise<void> {
  await checkAllowed(db, provider, call);
  // reserve the call (counted from now on); settled by recordUsage, or marked uncertain if the job is interrupted
  const scope = jobScope.getStore();
  if (scope) await db.query("INSERT INTO usage_events (provider, operation, sandbox, units, cost_usd, ok, job_id, state) VALUES ($1, 'reserved', $2, $3, 0, false, $4, 'in_flight')",
    [provider, call.sandbox ?? false, call.units ?? 1, scope.jobId]);
}

async function checkAllowed(db: Db, provider: string, call: { estCostUsd: number; sandbox?: boolean; units?: number }): Promise<void> {
  if (provider === "photoroom" && call.sandbox) { // Photoroom throttles the free SANDBOX until a given time: send no free call before then (paid calls have their own allowance)
    const t = (await db.query<{ value: { until?: string } }>("SELECT value FROM app_settings WHERE key = 'photoroom_throttle'"))[0]?.value.until;
    if (t && new Date(t) > new Date()) throw new BudgetError(`photoroom: free sandbox allowance used up on Photoroom's side until ${t}; nothing sent.`, new Date(t));
  }
  const l = await limits(db, provider);
  if (call.sandbox) {
    if (l.daily_free_calls !== null && (await freeCallsToday(db, provider)) + (call.units ?? 1) > l.daily_free_calls) {
      throw new BudgetError(`${provider}: today's free sandbox allowance (${l.daily_free_calls}) is used up; waits for tomorrow's.`, nextUtcDay());
    }
    return;
  }
  if (call.estCostUsd <= 0) return;
  const spent = await monthSpend(db, provider);
  if (spent + call.estCostUsd > l.monthly_limit_usd) {
    throw new BudgetError(`${provider}: this call (~$${call.estCostUsd.toFixed(2)}) would exceed the monthly limit of `
      + `$${l.monthly_limit_usd.toFixed(2)} (spent $${spent.toFixed(2)}). Raise the limit in Settings to allow it.`);
  }
}

export async function recordUsage(db: Db, e: { provider: string; operation: string; ok: boolean; sandbox?: boolean;
  units?: number; costUsd?: number; detail?: string; jobId?: number }): Promise<void> {
  const jobId = e.jobId ?? jobScope.getStore()?.jobId;
  // a request that timed out or was aborted AFTER it was sent may still have been processed by the provider:
  // its outcome is unknown, so it is counted (never assumed unsuccessful) and marked uncertain
  const uncertain = !e.ok && outcomeUnknown(e.detail);
  const units = uncertain ? Math.max(1, e.units ?? 1) : e.units ?? 1;
  const state = uncertain ? "uncertain" : "done";
  const detail = e.detail ? redact((uncertain ? "outcome unknown (no answer after sending), counted: " : "") + e.detail).slice(0, 500) : null;
  if (jobId != null) { // settle the oldest reservation of this job
    const r = await db.query<{ id: string }>(
      `UPDATE usage_events SET operation = $3, units = $4, cost_usd = $5, ok = $6, detail = $7, state = $8, created_at = created_at
       WHERE id = (SELECT id FROM usage_events WHERE job_id = $1 AND provider = $2 AND state = 'in_flight' ORDER BY created_at, id LIMIT 1) RETURNING id`,
      [jobId, e.provider, e.operation, units, e.costUsd ?? 0, e.ok, detail, state]);
    if (r.length) return;
  }
  await db.query(
    `INSERT INTO usage_events (provider, operation, sandbox, units, cost_usd, ok, detail, job_id, state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [e.provider, e.operation, e.sandbox ?? false, units, e.costUsd ?? 0, e.ok, detail, e.jobId ?? null, state]);
}

/** True when a failed call may nevertheless have reached the provider (timeout / abort after sending). A refused
 *  connection or an HTTP answer is a known outcome. */
export function outcomeUnknown(detail: string | undefined): boolean {
  return !!detail && /Could not reach/.test(detail) && /timeout|timed out|aborted/i.test(detail);
}

export async function setMonthlyLimit(db: Db, provider: string, usd: number): Promise<void> {
  if (!Number.isFinite(usd) || usd < 0 || usd > 10000) throw new Error("Limit must be between $0 and $10,000.");
  await db.query(
    `INSERT INTO spending_limits (provider, monthly_limit_usd) VALUES ($1, $2)
     ON CONFLICT (provider) DO UPDATE SET monthly_limit_usd = EXCLUDED.monthly_limit_usd, updated_at = now()`,
    [provider, Math.round(usd * 100) / 100]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('casey', 'spending_limit.set', $1, $2)",
    [provider, JSON.stringify({ monthly_limit_usd: usd })]);
}

/** After an interruption: reservations of the job that were never settled may or may not have reached the provider.
 *  They stay counted (state 'uncertain'); returns how many. */
export async function markUncertain(db: Db, jobIds: number[]): Promise<number> {
  if (!jobIds.length) return 0;
  const r = await db.query("UPDATE usage_events SET state = 'uncertain', detail = 'interrupted: outcome unknown, counted' WHERE job_id = ANY($1) AND state = 'in_flight' RETURNING id", [jobIds]);
  return r.length;
}
