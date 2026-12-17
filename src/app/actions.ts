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
    const r = await t.query("UPDATE dealerships SET stage = $2, updated_at = now() WHERE id = $1 RETURNING id", [id, stage]);
    if (!r.length) throw new Error("Dealership not found");
    await t.query("INSERT INTO dealership_decisions (dealership_id, decision, reason) VALUES ($1, $2, $3)", [id, decision, reason]);
  });
  await audit(`dealership.${decision}`, id, { reason });
  revalidatePath("/discover"); revalidatePath("/prospects"); revalidatePath("/");
}

export async function completeTask(form: FormData) {
  await (await db()).query("UPDATE tasks SET done_at = now() WHERE id = $1 AND done_at IS NULL", [String(form.get("id"))]);
  revalidatePath("/");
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
