// Persistent job queue in the database: survives restarts, prevents duplicates, retries safely, keeps checkpoints.
import type { Db } from "@/lib/db";
import { redact } from "@/lib/env";

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export interface Job {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  idempotency_key: string | null;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  progress: Record<string, unknown>;
  result: unknown;
  last_error: string | null;
  created_at?: string | Date;
}

/** Queue work. With an idempotency key, the same work is queued only once; the existing job is returned instead. */
export async function enqueue(db: Db, kind: string, payload: Record<string, unknown> = {},
  opts: { key?: string; priority?: number; maxAttempts?: number; runAfter?: Date } = {}): Promise<{ job: Job; created: boolean }> {
  const rows = await db.query<Job>(
    `INSERT INTO jobs (kind, payload, idempotency_key, priority, max_attempts, run_after)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
    [kind, JSON.stringify(payload), opts.key ?? null, opts.priority ?? 0, opts.maxAttempts ?? 3,
      (opts.runAfter ?? new Date()).toISOString()]);
  if (rows.length) return { job: rows[0], created: true };
  const existing = await db.query<Job>("SELECT * FROM jobs WHERE idempotency_key = $1", [opts.key]);
  return { job: existing[0], created: false };
}

/** Claim the next ready job for this worker (safe with several workers on Postgres: SKIP LOCKED). */
export async function claim(db: Db, worker: string, kinds?: string[], exclude?: string[]): Promise<Job | null> {
  const rows = await db.query<Job>(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = now(), started_at = now(), locked_by = $1
     WHERE id = (
       SELECT id FROM jobs WHERE status = 'queued' AND run_after <= now()
         AND ($2::text[] IS NULL OR kind = ANY($2::text[])) AND ($3::text[] IS NULL OR kind <> ALL($3::text[]))
       ORDER BY priority DESC, run_after, id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`, [worker, kinds ?? null, exclude ?? null]);
  return rows[0] ?? null;
}

export async function checkpoint(db: Db, id: number, progress: Record<string, unknown>): Promise<void> {
  await db.query("UPDATE jobs SET progress = progress || $2::jsonb, locked_at = now() WHERE id = $1",
    [id, JSON.stringify(progress)]);
}

export async function succeed(db: Db, id: number, result: unknown): Promise<void> {
  await db.query(`UPDATE jobs SET status = 'succeeded', result = $2, finished_at = now(), locked_at = NULL, locked_by = NULL,
                  last_error = NULL WHERE id = $1`, [id, JSON.stringify(result ?? null)]);
}

/** A failed attempt goes back in the queue with exponential backoff until max_attempts; then it stays failed. */
export async function fail(db: Db, id: number, error: unknown, opts: { retryable?: boolean } = {}): Promise<JobStatus> {
  const msg = redact(error instanceof Error ? error.message : String(error)).slice(0, 2000);
  const rows = await db.query<{ status: JobStatus }>(
    `UPDATE jobs SET
       status = CASE WHEN $3 AND attempts < max_attempts THEN 'queued' ELSE 'failed' END,
       -- "waiting for ..." is not a failure: poll again soon (20 s, growing to 2 min) instead of backing off for an hour
       run_after = now() + make_interval(secs => CASE WHEN $2 LIKE 'waiting for%' THEN LEAST(120, 20 * GREATEST(attempts, 1)) ELSE LEAST(3600, 15 * power(4, GREATEST(attempts - 1, 0))) END),
       finished_at = CASE WHEN $3 AND attempts < max_attempts THEN NULL ELSE now() END,
       locked_at = NULL, locked_by = NULL, last_error = $2
     WHERE id = $1 RETURNING status`, [id, msg, opts.retryable !== false]);
  return rows[0]?.status ?? "failed";
}

/** After a crash, restart or sleep: jobs left 'running' longer than staleMinutes go back to the queue.
 *  Their checkpoints (progress) are kept, so finished steps are not repeated. */
export async function recoverStale(db: Db, staleMinutes = 10): Promise<number> {
  const rows = await db.query(
    `UPDATE jobs SET status = 'queued', locked_at = NULL, locked_by = NULL,
       last_error = COALESCE(last_error, 'recovered after an interruption')
     WHERE status = 'running' AND locked_at < now() - make_interval(mins => $1) RETURNING id`, [staleMinutes]);
  const { markUncertain } = await import("@/lib/spend");
  const ids = (rows as { id: number }[]).map((r) => r.id);
  await markUncertain(db, ids);
  // no uncontrolled retries: a job whose calls were interrupted twice with an unknown outcome stops and waits for you
  if (ids.length) await db.query(
    `UPDATE jobs SET status = 'failed', finished_at = now(),
       last_error = 'Interrupted twice while a call was on its way (outcome unknown, both counted). Not retried automatically: check the result and resume it yourself.'
     WHERE id = ANY($1) AND (SELECT count(*) FROM usage_events u WHERE u.job_id = jobs.id AND u.state = 'uncertain') >= 2`, [ids]);
  return rows.length;
}

export async function cancel(db: Db, id: number): Promise<void> {
  await db.query("UPDATE jobs SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status IN ('queued')", [id]);
}

export async function stats(db: Db): Promise<Record<JobStatus, number>> {
  const out: Record<JobStatus, number> = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
  for (const r of await db.query<{ status: JobStatus; n: number }>("SELECT status, count(*)::int n FROM jobs GROUP BY status")) {
    out[r.status] = Number(r.n);
  }
  return out;
}
