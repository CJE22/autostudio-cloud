"use server";
// All changes made from the interface go through these server actions (server-side only, audited).
import fs from "node:fs";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { setMonthlyLimit } from "@/lib/spend";
import { dataDir } from "@/lib/env";
import { allowedAutomation, AUTOMATIONS } from "@/lib/automation";
import type { ProviderId } from "@/lib/providers/types";

const PROVIDER_IDS: ProviderId[] = ["supabase", "photoroom", "openai", "stripe", "canva", "adobe"];

async function audit(action: string, target: string, details: Record<string, unknown> = {}) {
  await (await db()).query("INSERT INTO audit_log (actor, action, target, details) VALUES ('casey', $1, $2, $3)",
    [action, target, JSON.stringify(details)]);
}

export async function testConnection(form: FormData) {
  const id = String(form.get("provider")) as ProviderId;
  if (!PROVIDER_IDS.includes(id)) throw new Error("Unknown integration");
  // one pending check per provider at a time (idempotency key frees up once the job finishes)
  const d = await db();
  await d.query("UPDATE jobs SET idempotency_key = NULL WHERE idempotency_key = $1 AND status IN ('succeeded', 'failed', 'cancelled')", [`check:${id}`]);
  await enqueue(d, "provider.check", { provider: id }, { key: `check:${id}`, priority: 10, maxAttempts: 1 });
  await audit("provider.check.requested", id);
  revalidatePath("/settings");
}

export async function updateLimit(form: FormData) {
  const id = String(form.get("provider"));
  if (!PROVIDER_IDS.includes(id as ProviderId)) throw new Error("Unknown provider");
  await setMonthlyLimit(await db(), id, Number(form.get("limit")));
  revalidatePath("/settings"); revalidatePath("/business");
}

export async function updateAutomation(form: FormData) {
  const value = allowedAutomation(Object.fromEntries(AUTOMATIONS.map((a) => [a.key, form.get(a.key) === "on"])));
  await (await db()).query("UPDATE app_settings SET value = $1, updated_at = now() WHERE key = 'automation'", [JSON.stringify(value)]);
  await audit("automation.update", "automation", value);
  revalidatePath("/settings");
}

export async function runSelfTest() {
  await enqueue(await db(), "system.selftest", { steps: 3 }, { priority: 5 });
  await audit("selftest.requested", "jobs");
  revalidatePath("/settings");
}

export async function decideDealership(form: FormData) {
  const id = String(form.get("id"));
  const decision = String(form.get("decision"));
  if (!["saved", "rejected", "restored"].includes(decision)) throw new Error("Bad decision");
  const reason = String(form.get("reason") ?? "").slice(0, 500) || null;
  const stage = decision === "saved" ? "saved" : decision === "rejected" ? "rejected" : "qualified";
  const d = await db();
  await d.tx(async (t) => {
    const r = await t.query(
      `UPDATE dealerships SET stage = $2, updated_at = now(),
         pipeline = CASE WHEN $2 = 'saved' THEN COALESCE(pipeline, 'new') WHEN $2 = 'qualified' THEN NULL ELSE pipeline END WHERE id = $1 RETURNING id`, [id, stage]);
    if (!r.length) throw new Error("Dealership not found");
    await t.query("INSERT INTO dealership_decisions (dealership_id, decision, reason) VALUES ($1, $2, $3)", [id, decision, reason]);
  });
  await audit(`dealership.${decision}`, id, { reason });
  if (decision === "saved") await prepareProspect(d, id);
  revalidatePath("/discover"); revalidatePath("/prospects"); revalidatePath("/");
}

const STEPS = ["new", "ready", "contacted", "interested", "proposal_sent", "follow_up", "converted", "not_interested"];

/** Moves a prospect to a pipeline step. "Converted" creates the client workspace (once). */
export async function setPipeline(form: FormData) {
  const id = String(form.get("id")); const step = String(form.get("step"));
  if (!STEPS.includes(step)) throw new Error("Unknown pipeline step");
  const d = await db();
  await d.tx(async (t) => {
    const stage = step === "converted" ? "client" : step === "not_interested" ? "lost" : step === "contacted" ? "contacted" : step === "interested" ? "interested" : "saved";
    const r = await t.query("UPDATE dealerships SET pipeline = $2, stage = $3, updated_at = now() WHERE id = $1 RETURNING id", [id, step, stage]);
    if (!r.length) throw new Error("Dealership not found");
    if (step === "converted") await t.query("INSERT INTO clients (dealership_id, status) VALUES ($1, 'onboarding') ON CONFLICT (dealership_id) DO NOTHING", [id]);
  });
  await audit("prospect.pipeline", id, { step });
  revalidatePath(`/prospects/${id}`); revalidatePath("/prospects"); revalidatePath("/");
}

/** Records a call, email or visit with its outcome, and optionally the next step with a date. Nothing is sent. */
export async function logContact(form: FormData) {
  const id = String(form.get("id"));
  const channel = String(form.get("channel") ?? "call");
  if (!["call", "email", "visit", "text", "other"].includes(channel)) throw new Error("Unknown channel");
  const outcome = String(form.get("outcome") ?? "").slice(0, 200) || null;
  const notes = String(form.get("notes") ?? "").slice(0, 5000) || null;
  const next = String(form.get("next") ?? "").slice(0, 300);
  const due = String(form.get("due") ?? "");
  const d = await db();
  await d.tx(async (t) => {
    await t.query("INSERT INTO contact_log (dealership_id, channel, outcome, notes) VALUES ($1, $2, $3, $4)", [id, channel, outcome, notes]);
    // the outcome moves the pipeline on, and logging a call completes the open "Call …" task
    const step = outcome === "Interested" ? "interested" : outcome === "Not interested" ? "not_interested" : null;
    await t.query(`UPDATE dealerships SET pipeline = CASE WHEN $2::text IS NOT NULL AND pipeline NOT IN ('converted') THEN $2
        WHEN pipeline IN ('new', 'ready') THEN 'contacted' ELSE pipeline END,
        stage = CASE WHEN $2 = 'interested' THEN 'interested' WHEN $2 = 'not_interested' THEN 'lost' WHEN stage = 'saved' THEN 'contacted' ELSE stage END, updated_at = now() WHERE id = $1`, [id, step]);
    if (channel === "call" || channel === "email") await t.query("UPDATE tasks SET done_at = now() WHERE dealership_id = $1 AND done_at IS NULL AND (title LIKE 'Call %' OR title LIKE 'Find a phone number%')", [id]);
    if (next || due) {
      const at = due ? new Date(`${due}T09:00:00`).toISOString() : null;
      await t.query("INSERT INTO tasks (dealership_id, title, due_at) VALUES ($1, $2, $3)", [id, next || "Follow up", at]);
      if (at) await t.query("UPDATE dealerships SET next_follow_up = $2 WHERE id = $1", [id, at]);
    }
  });
  await audit("prospect.contact", id, { channel, outcome });
  revalidatePath(`/prospects/${id}`); revalidatePath("/prospects"); revalidatePath("/");
}

/** Records a permission with its evidence (e.g. "email from owner 2026-12-22"). Nothing is assumed. */
export async function recordPermission(form: FormData) {
  const id = String(form.get("id")); const scope = String(form.get("scope"));
  const granted = form.get("granted") === "yes";
  const evidence = String(form.get("evidence") ?? "").trim().slice(0, 500);
  if (!evidence) throw new Error("Say what the permission is based on, for example \"email from the owner on 22 Dec\".");
  if (!["automated_access", "photos", "branding", "ongoing", "external_ai", "publishing"].includes(scope)) throw new Error("Unknown permission");
  await (await db()).query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, $2, $3, $4)", [id, scope, granted, evidence]);
  await audit("permission.record", id, { scope, granted });
  revalidatePath(`/prospects/${id}`);
}

/** Saves the editable notes on a dealership. */
export async function saveDealerNotes(form: FormData) {
  const id = String(form.get("id"));
  await (await db()).query("UPDATE dealerships SET notes = $2, updated_at = now() WHERE id = $1", [id, String(form.get("notes") ?? "").slice(0, 20000)]);
  revalidatePath(`/prospects/${id}`);
}

/** Business preferences used in scripts, emails and quotes. */
export async function saveBusinessPrefs(form: FormData) {
  const { putSetting, getSetting, DEFAULT_BUSINESS, DEFAULT_PRICING } = await import("@/lib/sales");
  const d = await db();
  const b = await getSetting(d, "business", DEFAULT_BUSINESS);
  for (const k of Object.keys(DEFAULT_BUSINESS) as Array<keyof typeof DEFAULT_BUSINESS>) if (form.has(k)) b[k] = String(form.get(k)).slice(0, 200);
  await putSetting(d, "business", b);
  const p = await getSetting(d, "pricing", DEFAULT_PRICING);
  for (const k of Object.keys(DEFAULT_PRICING) as Array<keyof typeof DEFAULT_PRICING>) {
    const v = Number(form.get(`p_${k}`));
    if (form.has(`p_${k}`) && Number.isFinite(v) && v >= 0) p[k] = v;
  }
  await putSetting(d, "pricing", p);
  await audit("settings.business", "business", {});
  revalidatePath("/settings");
}

export async function completeTask(form: FormData) {
  await (await db()).query("UPDATE tasks SET done_at = now() WHERE id = $1 AND done_at IS NULL", [String(form.get("id"))]);
  revalidatePath("/"); revalidatePath("/prospects", "layout");
}

export async function backupNow() {
  const d = await db();
  if (!d.dump) throw new Error("Backups of a Supabase database are made in Supabase, not here.");
  const blob = await d.dump();
  const dir = path.join(dataDir(), "backups");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `autostudio-cloud-${new Date().toISOString().replace(/[:.]/g, "-")}.tar.gz`);
  fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
  await audit("backup.created", path.basename(file), { bytes: blob.size });
  revalidatePath("/settings");
}

/** Secure key entry for Photoroom (sandbox only). The value is never logged or sent back to the browser. */
export async function savePhotoroomKey(form: FormData) {
  const { checkPhotoroomKey, writeEnvValue } = await import("@/lib/secrets-store");
  const raw = String(form.get("key") ?? "");
  const c = checkPhotoroomKey(raw);
  if (!c.ok) {
    await audit("photoroom.key.rejected", "photoroom", { reason: c.reason });
    redirect(`/settings?photoroom=${encodeURIComponent(c.reason)}#photoroom`);
  }
  writeEnvValue("PHOTOROOM_API_KEY", raw.trim());
  await audit("photoroom.key.saved", "photoroom", { sandbox: true });
  revalidatePath("/settings"); revalidatePath("/studio");
  redirect("/settings?photoroom=saved#photoroom");
}

export async function removePhotoroomKey() {
  const { writeEnvValue } = await import("@/lib/secrets-store");
  writeEnvValue("PHOTOROOM_API_KEY", "");
  await (await db()).query("DELETE FROM provider_checks WHERE provider = 'photoroom'");
  await audit("photoroom.key.removed", "photoroom");
  revalidatePath("/settings"); revalidatePath("/studio");
  redirect("/settings?photoroom=removed#photoroom");
}

/** Secure key entry for OpenAI. Stored only; OpenAI usage stays disabled in this phase. */
export async function saveOpenAIKey(form: FormData) {
  const { checkOpenAIKey, writeEnvValue } = await import("@/lib/secrets-store");
  const raw = String(form.get("key") ?? "");
  const c = checkOpenAIKey(raw);
  if (!c.ok) {
    await audit("openai.key.rejected", "openai", { reason: c.reason });
    redirect(`/settings?openai=${encodeURIComponent(c.reason)}#openai`);
  }
  writeEnvValue("OPENAI_API_KEY", raw.trim());
  await audit("openai.key.saved", "openai");
  revalidatePath("/settings");
  redirect("/settings?openai=saved#openai");
}

export async function removeOpenAIKey() {
  const { writeEnvValue } = await import("@/lib/secrets-store");
  writeEnvValue("OPENAI_API_KEY", "");
  await (await db()).query("DELETE FROM provider_checks WHERE provider = 'openai'");
  await audit("openai.key.removed", "openai");
  revalidatePath("/settings");
  redirect("/settings?openai=removed#openai");
}

/** Photoroom LIVE key for free-trial test batches only. Saving it does not switch anything on: live calls happen
 *  only inside a live-trial batch you approve, and stop automatically when that batch ends. */
export async function saveLiveTrialKey(form: FormData) {
  const { checkLiveTrialKey, writeEnvValue } = await import("@/lib/secrets-store");
  const raw = String(form.get("key") ?? "");
  const c = checkLiveTrialKey(raw);
  if (!c.ok) {
    await audit("photoroom_live.key.rejected", "photoroom", { reason: c.reason });
    redirect(`/settings?live=${encodeURIComponent(c.reason)}#live-trial`);
  }
  writeEnvValue("PHOTOROOM_LIVE_TRIAL_KEY", raw.trim());
  await audit("photoroom_live.key.saved", "photoroom");
  revalidatePath("/settings");
  redirect("/settings?live=saved#live-trial");
}

export async function removeLiveTrialKey() {
  const { writeEnvValue } = await import("@/lib/secrets-store");
  const { disarm } = await import("@/lib/photo/live-trial");
  const d = await db();
  writeEnvValue("PHOTOROOM_LIVE_TRIAL_KEY", "");
  await disarm(d, "Live-trial key removed");
  await d.query("UPDATE photo_batches SET status = 'stopped', finished_at = now(), stop_reason = 'Live-trial key removed' WHERE mode = 'live_trial' AND status IN ('approved', 'running')");
  await audit("photoroom_live.key.removed", "photoroom");
  revalidatePath("/settings");
  redirect("/settings?live=removed#live-trial");
}

/** Reads the free-trial balance and plan (uses no image credit, sends no photo). */
export async function checkTrialBalance() {
  const { getAccount, evaluateTrial } = await import("@/lib/providers/photoroom-live");
  const { redact } = await import("@/lib/env");
  const d = await db();
  let msg: string;
  try {
    const a = await getAccount(fetch);
    const ev = evaluateTrial(a, 1);
    await d.query("UPDATE live_trial_state SET last_account = $1, last_account_at = now() WHERE id",
      [JSON.stringify({ ...a.raw, evaluation: ev })]);
    await audit("photoroom_live.balance_checked", "photoroom", { plan: a.plan, available: a.available, subscription: a.subscription });
    msg = "checked";
  } catch (e) {
    msg = redact(e instanceof Error ? e.message : String(e));
  }
  revalidatePath("/settings");
  redirect(`/settings?live=${encodeURIComponent(msg)}#live-trial`);
}

/** Imports dealership research from the original AutoStudio (reads a copy of its database; the original is untouched). */
export async function importFromOriginal() {
  const d = await db();
  // runs immediately (a few seconds) rather than waiting behind long photo jobs in the queue
  let r;
  try {
    const { importLegacy } = await import("@/lib/legacy/import");
    r = await importLegacy(d);
  } catch (e) {
    const msg = `${e instanceof Error ? e.message : String(e)} (Node ${process.versions.node})`.slice(0, 300);
    await audit("legacy.import_failed", "original-autostudio", { error: msg });
    redirect(`/settings?tab=storage&import_error=${encodeURIComponent(msg)}#migration`);
  }
  await audit("legacy.import", "original-autostudio", { dealerships: r.dealerships, verified: r.verification.countsMatch });
  redirect("/settings?tab=storage#migration");
}

/** Prepares a newly saved prospect: first call task, "Ready to contact" when a phone number is known, and a fresh
 *  website check when website checks are switched on and the information is missing or out of date. */
async function prepareProspect(d: Awaited<ReturnType<typeof db>>, id: string) {
  const [x] = await d.query<{ name: string; phone: string | null; pipeline: string | null; researched_at: string | null; website: string | null; is_test: boolean }>(
    "SELECT name, phone, pipeline, researched_at, website, is_test FROM dealerships WHERE id = $1", [id]);
  if (!x) return;
  const open = await d.query("SELECT 1 FROM tasks WHERE dealership_id = $1 AND done_at IS NULL", [id]);
  if (!open.length) await d.query("INSERT INTO tasks (dealership_id, title, due_at) VALUES ($1, $2, now())", [id, x.phone ? `Call ${x.name} (script on the prospect page)` : `Find a phone number for ${x.name}`]);
  if (x.phone && x.pipeline === "new") await d.query("UPDATE dealerships SET pipeline = 'ready' WHERE id = $1", [id]);
  const { researchSettings } = await import("@/lib/research");
  const s = await researchSettings(d);
  if (s.website_checks && x.website && !x.is_test && (!x.researched_at || Date.now() - new Date(x.researched_at).getTime() > s.refresh_days * 86400_000))
    await enqueue(d, "research.check_site", { id }, { key: `check:${id}:${new Date().toISOString().slice(0, 10)}`, maxAttempts: 1, priority: 5 });
}

/** Research preferences: website checks and ongoing discovery are both off until you switch them on. */
export async function saveResearchPrefs(form: FormData) {
  const { researchSettings } = await import("@/lib/research");
  const { STATES } = await import("@/lib/research/regions");
  const d = await db();
  const s = await researchSettings(d);
  s.website_checks = form.get("website_checks") === "on";
  s.discovery = form.get("discovery") === "on";
  const num = (k: string, lo: number, hi: number, cur: number) => { const v = Number(form.get(k)); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : cur; };
  s.regions_per_day = num("regions_per_day", 0, 20, s.regions_per_day);
  s.sites_per_day = num("sites_per_day", 0, 200, s.sites_per_day);
  s.refresh_days = num("refresh_days", 7, 365, s.refresh_days);
  s.per_region = num("per_region", 1, 50, s.per_region);
  s.states = String(form.get("states") ?? "").toUpperCase().split(/[\s,]+/).filter((x) => STATES[x]);
  await d.query("INSERT INTO app_settings (key, value) VALUES ('research', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()", [JSON.stringify(s)]);
  await audit("settings.research", "research", { website_checks: s.website_checks, discovery: s.discovery });
  revalidatePath("/settings"); revalidatePath("/discover");
}

/** Checks one dealership's website now (only when website checks are switched on). */
export async function refreshDealer(form: FormData) {
  const id = String(form.get("id"));
  const d = await db();
  const { researchSettings } = await import("@/lib/research");
  if (!(await researchSettings(d)).website_checks) throw new Error("Website checks are switched off. Switch them on in Settings → Research first.");
  await enqueue(d, "research.check_site", { id }, { key: `check:${id}:${Date.now()}`, maxAttempts: 1, priority: 6 });
  revalidatePath(`/prospects/${id}`);
}

/** Controlled website verification of existing dealerships (saved prospects first). Turns on website checks for
 *  the queued dealerships only: automatic daily checks stay at 0 and nationwide discovery stays off. */
export async function startVerificationTest(form: FormData) {
  const n = Math.max(1, Math.min(50, Number(form.get("n") ?? 20) || 20));
  const d = await db();
  const { researchSettings } = await import("@/lib/research");
  const s = await researchSettings(d);
  s.website_checks = true; s.discovery = false; s.sites_per_day = 0; s.regions_per_day = 0;
  await d.query("INSERT INTO app_settings (key, value) VALUES ('research', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()", [JSON.stringify(s)]);
  const batch = `verification-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}`;
  const which = String(form.get("which") ?? "prospects");
  const picks = which === "retry"
    // allowed websites from earlier runs whose photos could not be measured (e.g. after a fix)
    ? await d.query<{ id: string }>(`SELECT DISTINCT ON (c.dealership_id) c.dealership_id id FROM research_checks c JOIN dealerships x ON x.id = c.dealership_id
        WHERE c.policy = 'allowed' AND NOT x.is_test AND COALESCE(x.photo_assessment->>'clutter_method', '') <> 'rfdetr-bg-v1' ORDER BY c.dealership_id LIMIT $1`, [n])
    : which === "clean"
    // calibration: dealerships the original AutoStudio measured as already on clean backgrounds
    ? await d.query<{ id: string }>(`SELECT id FROM dealerships WHERE NOT is_test AND website IS NOT NULL AND access_status = 'allowed'
        AND (photo_assessment->>'cluttered_fraction')::float <= 0.15 ORDER BY score DESC NULLS LAST LIMIT $1`, [n])
    : await d.query<{ id: string }>(
    `SELECT id FROM dealerships WHERE NOT is_test AND website IS NOT NULL AND COALESCE(access_status, '') NOT IN ('blocked_terms', 'blocked_robots')
       AND NOT EXISTS (SELECT 1 FROM research_checks c WHERE c.dealership_id = dealerships.id AND c.started_at > now() - interval '1 day')
     ORDER BY (pipeline IS NOT NULL AND pipeline NOT IN ('converted', 'not_interested')) DESC, (stage = 'qualified') DESC, score DESC NULLS LAST LIMIT $1`, [n]);
  for (const p of picks) await enqueue(d, "research.check_site", { id: p.id, batch }, { key: `check:${p.id}:${batch}`, maxAttempts: 1, priority: 5 });
  await audit("research.verification_test", batch, { dealerships: picks.length });
  redirect(`/discover/verification?batch=${batch}`);
}

/** Adds a dealership found anywhere (Google Maps, a dealer association list, a drive-by): duplicates are refused. */
export async function addDealershipManually(form: FormData) {
  const name = String(form.get("name") ?? "").trim().slice(0, 200);
  const website = String(form.get("website") ?? "").trim().slice(0, 300);
  if (!name || !website) throw new Error("Enter the dealership's name and website.");
  const { normDomain } = await import("@/lib/research/osm");
  const domain = normDomain(website);
  if (!domain) throw new Error("That website address doesn't look right.");
  const d = await db();
  const city = String(form.get("city") ?? "").trim().slice(0, 100) || null, state = String(form.get("state") ?? "").trim().toUpperCase().slice(0, 2) || null;
  const dup = await d.query<{ id: string }>("SELECT id FROM dealerships WHERE lower(domain) = $1 OR (lower(name) = lower($2) AND lower(COALESCE(city, '')) = lower(COALESCE($3, '')))", [domain, name, city]);
  if (dup.length) redirect(`/prospects/${dup[0].id}?duplicate=1`);
  const source = String(form.get("source") ?? "").trim().slice(0, 300);
  const r = await d.query<{ id: string }>(
    `INSERT INTO dealerships (name, website, domain, city, state, stage, sources, recommendation, added_by, notes)
     VALUES ($1, $2, $3, $4, $5, 'discovered', $6, $7, 'manual', $8) RETURNING id`,
    [name, /^https?:\/\//i.test(website) ? website : `https://${website}`, domain, city, state, JSON.stringify(source ? [source] : []),
     JSON.stringify({ reasons: ["Added by you (not yet verified)"] }), source ? `Found via: ${source}` : null]);
  await audit("dealership.add_manual", r[0].id, { domain });
  redirect(`/prospects/${r[0].id}`);
}

/** Workflow test: a clearly marked TEST dealership with SIMULATED research (no website is contacted). It is kept out
 *  of Discover, Prospects, Clients, Home and Business unless you choose to show test records. */
export async function createTestDealership() {
  const d = await db();
  const n = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM dealerships WHERE is_test"))[0].n) + 1;
  const r = await d.query<{ id: string }>(
    `INSERT INTO dealerships (name, website, domain, city, state, phone, phone_verified, email, inventory_size, inventory_source, stage, score, is_test, added_by,
       photo_assessment, recommendation, sources, access_status, researched_at, notes)
     VALUES ($1, 'https://example.com', $2, 'Testville', 'NJ', '(555) 010-0100', false, 'test@example.com', 42, 'SIMULATED: no website was contacted', 'discovered', 80, true, 'test',
       $3, $4, '[]', 'allowed', now(), 'TEST RECORD for checking the workflow. Simulated research; not a real dealership.') RETURNING id`,
    [`TEST ${n} – Demo Motors`, `test-${n}.example.com`,
     JSON.stringify({ vehicles_analyzed: 6, cluttered_fraction: 0.83, studio_fraction: 0, measured_tags: ["cluttered_background"], evidence: ["SIMULATED: 5 of 6 vehicles on busy backgrounds"],
       photo_source: { best_width: 1600 }, clutter_method: "simulated" }),
     JSON.stringify({ reasons: ["SIMULATED test record"] })]);
  await audit("test.dealership", r[0].id);
  redirect(`/prospects/${r[0].id}`);
}

/** Records that you sent the proposal (you send it yourself): saves the quoted amount and moves the pipeline on. */
export async function markProposalSent(form: FormData) {
  const id = String(form.get("id")); const amount = Number(form.get("amount"));
  const d = await db();
  await d.tx(async (t) => {
    await t.query("UPDATE dealerships SET pipeline = 'proposal_sent', quoted_price = $2, updated_at = now() WHERE id = $1", [id, Number.isFinite(amount) ? amount : null]);
    await t.query("INSERT INTO contact_log (dealership_id, channel, outcome, notes) VALUES ($1, 'email', 'Proposal sent', $2)", [id, `Proposal for $${amount}`]);
    await t.query("UPDATE tasks SET done_at = now() WHERE dealership_id = $1 AND done_at IS NULL AND title ILIKE '%proposal%'", [id]);
    await t.query("INSERT INTO tasks (dealership_id, title, due_at) VALUES ($1, 'Follow up on the proposal', now() + interval '3 days')", [id]);
    await t.query("UPDATE dealerships SET next_follow_up = now() + interval '3 days' WHERE id = $1", [id]);
  });
  await audit("prospect.proposal_sent", id, { amount });
  redirect(`/prospects/${id}`);
}

/** Your own judgement of a dealership's listing backgrounds, after looking at their photos. Used for the opportunity
 *  tier and labelled as your visual check (not a measurement). */
export async function setVisualAssessment(form: FormData) {
  const id = String(form.get("id")); const v = String(form.get("verdict"));
  const frac = { busy: 1, mixed: 0.5, clean: 0 }[v];
  if (frac === undefined) throw new Error("Choose busy, mixed or clean.");
  const n = Math.max(1, Math.min(12, Number(form.get("n")) || 1));
  const d = await db();
  await d.query(`UPDATE dealerships SET photo_assessment = COALESCE(photo_assessment, '{}'::jsonb) || jsonb_build_object(
      'cluttered_fraction', $2::float, 'studio_fraction', CASE WHEN $2::float = 0 THEN 1 ELSE 0 END, 'vehicles_analyzed', $3::int, 'clutter_method', 'visual',
      'evidence', jsonb_build_array($4::text), 'visual_checked_at', now()::text,
      'measured_tags', CASE WHEN $2::float >= 0.5 THEN '["cluttered_background"]'::jsonb ELSE '[]'::jsonb END), updated_at = now() WHERE id = $1`,
    [id, frac, n, `Your visual check of ${n} listing photo${n === 1 ? "" : "s"}: ${v === "busy" ? "busy backgrounds" : v === "mixed" ? "mixed backgrounds" : "already clean backgrounds"}`]);
  await d.query("INSERT INTO dealer_feedback (dealership_id, action, features, note) VALUES ($1, 'visual_check', $2, $3)", [id, JSON.stringify([`bg:${v}`]), v]);
  await audit("dealership.visual_check", id, { verdict: v });
  revalidatePath(`/prospects/${id}`); revalidatePath("/discover");
}
