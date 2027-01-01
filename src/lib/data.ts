import { TIER_SQL } from "@/lib/discover";
// Read models for the pages. Every number shown in the interface comes from these queries - nothing is simulated.
import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { stats } from "@/lib/jobs/queue";
import { PROVIDERS } from "@/lib/providers";
import { dataDir } from "@/lib/env";

const num = (v: unknown) => Number(v ?? 0);

export async function homeData() {
  const d = await db();
  const [opps, tasks, clients, photos, rev, ai, notes, jobs] = await Promise.all([
    d.query<{ id: string; name: string; city: string; state: string; score: number }>(
      `SELECT x.id, x.name, x.city, x.state, x.score FROM dealerships x WHERE ${TIER_SQL} = 'strong' AND x.stage IN ('discovered', 'qualified') AND NOT x.is_test ORDER BY x.score DESC NULLS LAST LIMIT 5`),
    d.query<{ id: string; title: string; due_at: string | null; dealer: string | null }>(
      `SELECT t.id, t.title, t.due_at, x.name dealer FROM tasks t LEFT JOIN dealerships x ON x.id = t.dealership_id
       WHERE t.done_at IS NULL AND NOT COALESCE(x.is_test, false) ORDER BY t.due_at NULLS LAST LIMIT 6`),
    d.query<{ n: number }>("SELECT count(*)::int n FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.status IN ('onboarding', 'active') AND NOT x.is_test AND NOT (c.preferences ? 'demo_record')"),
    d.query<{ status: string; n: number }>("SELECT status, count(*)::int n FROM photos GROUP BY status"),
    d.query<{ s: number }>("SELECT COALESCE(sum(i.amount_usd), 0)::float s FROM invoices i LEFT JOIN clients c ON c.id = i.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id WHERE i.paid_at >= date_trunc('month', now()) AND NOT i.livemode AND NOT COALESCE(x.is_test, false)"),
    d.query<{ s: number }>("SELECT COALESCE(sum(cost_usd), 0)::float s FROM usage_events WHERE created_at >= date_trunc('month', now())"),
    d.query<{ id: number; level: string; title: string; body: string | null; created_at: string }>(
      "SELECT id, level, title, body, created_at FROM notifications WHERE read_at IS NULL ORDER BY created_at DESC LIMIT 5"),
    stats(d),
  ]);
  const qualifiedCount = num((await d.query<{ n: number }>(`SELECT count(*)::int n FROM dealerships x WHERE ${TIER_SQL} = 'strong' AND x.stage IN ('discovered', 'qualified') AND NOT x.is_test`))[0]?.n);
  const [pipe, follow, approvedReady, expenses, failed] = await Promise.all([
    d.query<{ pipeline: string; n: number }>("SELECT pipeline, count(*)::int n FROM dealerships WHERE pipeline IS NOT NULL AND NOT is_test GROUP BY 1"),
    d.query<{ id: string; name: string; next_follow_up: string }>(
      "SELECT id, name, next_follow_up FROM dealerships WHERE next_follow_up IS NOT NULL AND next_follow_up < now() + interval '7 days' AND pipeline NOT IN ('converted', 'not_interested') AND NOT is_test ORDER BY next_follow_up LIMIT 6"),
    d.query<{ n: number; r: number }>(`SELECT count(DISTINCT photo_id) FILTER (WHERE review = 'approved' AND NOT sandbox)::int n,
       count(DISTINCT photo_id) FILTER (WHERE review IN ('pending', 'flagged') AND provider = 'photoroom-native'
         AND NOT EXISTS (SELECT 1 FROM photo_versions w WHERE w.photo_id = v.photo_id AND w.review IN ('approved', 'rejected') AND w.created_at >= v.created_at))::int r
     FROM photo_versions v`),
    d.query<{ s: number }>("SELECT COALESCE(sum(amount_usd), 0)::float s FROM expenses WHERE spent_on >= date_trunc('month', now())"),
    d.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE status = 'failed' AND COALESCE(finished_at, created_at) > now() - interval '2 days' AND kind IN ('legacy.import', 'research.discover', 'research.check_site', 'photo.sandbox_full', 'photo.native_compose', 'photo.segment')"),
  ]);
  const pipeline = Object.fromEntries(pipe.map((r) => [r.pipeline, num(r.n)])) as Record<string, number>;
  return {
    pipeline, savedProspects: Object.entries(pipeline).filter(([k]) => !["converted", "not_interested"].includes(k)).reduce((a, [, v]) => a + v, 0),
    awaitingContact: (pipeline.new ?? 0) + (pipeline.ready ?? 0), followUps: follow, approvedPhotos: num(approvedReady[0]?.n), awaitingReview: num(approvedReady[0]?.r),
    expensesMonth: num(expenses[0]?.s), failedJobs: num(failed[0]?.n),
    opportunities: opps, qualifiedCount, tasks, activeClients: num(clients[0]?.n),
    photos: Object.fromEntries(photos.map((r) => [r.status, num(r.n)])) as Record<string, number>,
    revenueMonth: num(rev[0]?.s), aiCostMonth: num(ai[0]?.s), notifications: notes, jobs,
  };
}

export async function dealershipsByStage(stages: string[]) {
  const d = await db();
  return d.query<{ id: string; name: string; website: string | null; city: string | null; state: string | null;
    score: number | null; stage: string; recommendation: { reasons?: string[] }; materials: number }>(
    `SELECT x.id, x.name, x.website, x.city, x.state, x.score, x.stage, x.recommendation,
            (SELECT count(*)::int FROM sales_materials m WHERE m.dealership_id = x.id) materials
     FROM dealerships x WHERE x.stage = ANY($1::text[]) ORDER BY x.score DESC NULLS LAST, x.updated_at DESC LIMIT 200`, [stages]);
}

export async function clientsData() {
  const d = await db();
  return d.query<{ id: string; name: string; status: string; permissions: string[] }>(
    `SELECT c.id, x.name, c.status,
       COALESCE((SELECT array_agg(DISTINCT p.scope) FROM permissions p WHERE p.dealership_id = x.id AND p.granted
                 AND NOT EXISTS (SELECT 1 FROM permissions q WHERE q.dealership_id = p.dealership_id AND q.scope = p.scope
                                 AND q.recorded_at > p.recorded_at)), '{}') permissions
     FROM clients c JOIN dealerships x ON x.id = c.dealership_id ORDER BY x.name`);
}

export async function studioData() {
  const d = await db();
  const [photos, review, bgs] = await Promise.all([
    d.query<{ status: string; n: number }>("SELECT status, count(*)::int n FROM photos GROUP BY status"),
    d.query<{ n: number }>("SELECT count(*)::int n FROM photo_versions WHERE review IN ('pending', 'flagged')"),
    d.query<{ n: number }>("SELECT count(*)::int n FROM backgrounds WHERE active"),
  ]);
  return { photos: Object.fromEntries(photos.map((r) => [r.status, num(r.n)])) as Record<string, number>,
    awaitingReview: num(review[0]?.n), backgrounds: num(bgs[0]?.n) };
}

export async function businessData() {
  const d = await db();
  const [inv, exp, usage, limits] = await Promise.all([
    d.query<{ status: string; n: number; s: number }>("SELECT status, count(*)::int n, COALESCE(sum(amount_usd),0)::float s FROM invoices GROUP BY status"),
    d.query<{ s: number }>("SELECT COALESCE(sum(amount_usd),0)::float s FROM expenses WHERE spent_on >= date_trunc('month', now())"),
    d.query<{ provider: string; calls: number; cost: number; sandbox_calls: number }>(
      `SELECT provider, count(*)::int calls, COALESCE(sum(cost_usd),0)::float cost, count(*) FILTER (WHERE sandbox)::int sandbox_calls
       FROM usage_events WHERE created_at >= date_trunc('month', now()) GROUP BY provider ORDER BY provider`),
    d.query<{ provider: string; monthly_limit_usd: number; daily_free_calls: number | null }>(
      "SELECT provider, monthly_limit_usd::float monthly_limit_usd, daily_free_calls FROM spending_limits ORDER BY provider"),
  ]);
  return { invoices: inv, expensesMonth: num(exp[0]?.s), usage, limits };
}

export async function settingsData() {
  const d = await db();
  const [checks, settings, limits, jobs] = await Promise.all([
    d.query<{ provider: string; status: string; message: string; checked_at: string }>("SELECT provider, status, message, checked_at FROM provider_checks"),
    d.query<{ key: string; value: Record<string, boolean> }>("SELECT key, value FROM app_settings"),
    d.query<{ provider: string; monthly_limit_usd: number; daily_free_calls: number | null }>(
      "SELECT provider, monthly_limit_usd::float monthly_limit_usd, daily_free_calls FROM spending_limits ORDER BY provider"),
    stats(d),
  ]);
  const checkBy = Object.fromEntries(checks.map((c) => [c.provider, c]));
  const legacyFile = path.join(dataDir(), "migration", "legacy-inventory.json");
  let legacy: Record<string, unknown> | null = null;
  try { legacy = JSON.parse(fs.readFileSync(legacyFile, "utf8")); } catch { legacy = null; }
  const backupDir = path.join(dataDir(), "backups");
  const backups = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).filter((f) => f.endsWith(".tar.gz")).sort().reverse().slice(0, 5) : [];
  return {
    integrations: PROVIDERS.map((p) => ({ id: p.id, name: p.name, role: p.role, readiness: p.readiness(), canTest: !!p.check, lastCheck: checkBy[p.id] ?? null })),
    settings: Object.fromEntries(settings.map((s) => [s.key, s.value])) as Record<string, Record<string, boolean>>,
    limits, jobs, dbMode: d.mode, dataDir: dataDir(), legacy, backups,
  };
}
