"use server";
// The six signature environments: generating the three empty scene images (each needs your approval), setting their
// horizon, making all six versions of a vehicle from its existing cutout ($0), validating, and saving a client's choice.
import fs from "node:fs";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { isSet } from "@/lib/env";
import { ENV, ENVIRONMENTS, envState, isEnvironment, platePath, saveEnvState } from "@/lib/photo/environments";
import { enqueue } from "@/lib/jobs/queue";
import { recordUsage } from "@/lib/spend";

async function audit(action: string, target: string, details: Record<string, unknown> = {}) {
  await (await db()).query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', $1, $2, $3)", [action, target, JSON.stringify(details)]);
}
const GENERATING = new Set<string>();
const back = (msg: string): never => redirect(`/portfolio?collection=1&msg=${encodeURIComponent(msg)}#collection`);

/** Free sandbox preview of one empty scene (watermarked; for judging the prompt only, never used in results). */
export async function previewPlate(form: FormData) {
  const key = String(form.get("env"));
  const env = ENV[key];
  if (!env || env.kind !== "plate") back("Unknown environment.");
  if (form.get("confirm") !== "on") back("Tick the box to approve one free sandbox preview.");
  const { sandboxImageFromPrompt } = await import("@/lib/providers/photoroom");
  const d = await db();
  try {
    const png = await sandboxImageFromPrompt(fetch, env.prompt!, env.seed!);
    await recordUsage(d, { provider: "photoroom", operation: "environment_preview", ok: true, sandbox: true, units: 1, costUsd: 0, detail: key });
    const file = platePath(key).replace(/\.png$/, "-sandbox-preview.png");
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, png);
  } catch (e) {
    await recordUsage(d, { provider: "photoroom", operation: "environment_preview", ok: false, sandbox: true, units: 0, costUsd: 0, detail: String(e).slice(0, 300) });
    back(`Preview failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  await audit("environment.preview", key);
  back(`Sandbox preview of ${env.name} made (watermarked, free).`);
}

/** ONE paid call: the empty scene image for one environment, reused for every vehicle afterwards. */
export async function generatePlate(form: FormData) {
  const key = String(form.get("env"));
  const env = ENV[key];
  if (!env || env.kind !== "plate") back("Unknown environment.");
  if (form.get("confirm") !== "on") back("Tick the box to approve one paid Photoroom call.");
  if (!isSet("PHOTOROOM_PRODUCTION_KEY")) back("Save and confirm your paid Photoroom key in Settings first.");
  const d = await db();
  const { getAccount, liveImageFromPrompt } = await import("@/lib/providers/photoroom-live");
  const { evaluateProduction, productionPlan, productionCallsThisMonth } = await import("@/lib/photo/production");
  const plan = await productionPlan(d);
  const a = await getAccount(fetch, "production");
  const reasons = evaluateProduction(a, plan, 1, await productionCallsThisMonth(d));
  if (reasons.length) back(`Not generated: ${reasons.join(" ")}`);
  if (GENERATING.has(key)) back("This environment is already being generated.");   // a double click never pays twice
  GENERATING.add(key);
  let png: Buffer;
  try { png = await liveImageFromPrompt(fetch, env.prompt!, env.seed!, ENVIRONMENTS.filter((e) => e.prompt).map((e) => e.prompt!)); }
  catch (e) {
    GENERATING.delete(key);
    await recordUsage(d, { provider: "photoroom", operation: "environment_plate", ok: false, sandbox: false, units: 0, costUsd: 0, detail: String(e).slice(0, 300) });
    back(`Not generated: ${e instanceof Error ? e.message : String(e)}`);
  }
  GENERATING.delete(key);
  const after = await getAccount(fetch, "production");
  const price = plan ? plan.monthly_price_usd / plan.subscription : 0;
  await recordUsage(d, { provider: "photoroom", operation: "environment_plate", ok: true, sandbox: false, units: Math.max(1, (a.available ?? 0) - (after.available ?? 0)), costUsd: price, detail: key });
  const file = platePath(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.renameSync(file, file.replace(/\.png$/, `-replaced-${Date.now()}.png`));
  fs.writeFileSync(file, png!);
  const s = await envState(d); delete s.validated[key]; await saveEnvState(d, s);   // a new scene needs validating again
  await audit("environment.plate_generated", key, { used: (a.available ?? 0) - (after.available ?? 0) });
  back(`${env.name}: empty scene generated (balance ${a.available} → ${after.available}). Check it and set its horizon.`);
}

export async function setPlateHorizon(form: FormData) {
  const key = String(form.get("env")); const v = Number(form.get("horizon"));
  if (!isEnvironment(key) || !(v >= 0.2 && v <= 0.8)) back("Horizon must be between 0.20 and 0.80.");
  const d = await db(); const s = await envState(d); s.plateHorizon[key] = v; await saveEnvState(d, s);
  revalidatePath("/portfolio"); back("Horizon saved.");
}

/** $0: all six environments for one vehicle gallery, from the cutouts it already has (paid ones preferred). */
export async function composeSixForGallery(form: FormData) {
  const tag = String(form.get("gallery") ?? "");
  if (!/^gallery:[a-z0-9-]+$/.test(tag)) back("Choose a vehicle.");
  const d = await db();
  const pads = await d.query<{ photo_id: string; id: string }>(`SELECT DISTINCT ON (v.photo_id) v.photo_id, v.id FROM photo_versions v JOIN photos p ON p.id = v.photo_id
     WHERE $1 = ANY(p.tags) AND p.shot_type IN ('exterior', 'mixed') AND v.provider LIKE 'photoroom-%hd-shadow-padded' ORDER BY v.photo_id, v.sandbox, v.created_at DESC`, [tag]);
  if (!pads.length) back("This vehicle has no Photoroom cutout yet.");   // (interiors are added below when they have paid outlines)
  const { plateReady } = await import("@/lib/photo/environments");
  let n = 0;
  for (const p of pads) for (const e of ENVIRONMENTS) if (plateReady(e.key)) { await enqueue(d, "photo.environment_compose", { photoId: p.photo_id, padId: p.id, env: e.key }, { key: `env_compose:${p.id}:${e.key}`, maxAttempts: 2, priority: 8 }); n++; }
  // interiors with both paid outlines: the same environments through the windows ($0)
  const interiors = await d.query<{ id: string }>(`SELECT p.id FROM photos p WHERE $1 = ANY(p.tags) AND p.shot_type NOT IN ('exterior', 'mixed')
     AND EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom-live' AND NOT m.sandbox)
     AND EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id AND m.provider = 'photoroom-interior-live' AND NOT m.sandbox)`, [tag]);
  for (const p of interiors) for (const e of ENVIRONMENTS) if (plateReady(e.key)) {
    await enqueue(d, "photo.interior_render", { photoId: p.id, background: e.interiorStudio, env: e.key, profileVersion: null, production: true }, { key: `interior_render:collection:${p.id}:${e.key}:${Date.now() >> 20}`, maxAttempts: 2, priority: 8 }); n++;
  }
  await audit("environment.compose_gallery", tag, { jobs: n });
  back(`Making ${n} environment versions on this PC ($0). Refresh in a minute.`);
}

/** Your confirmation, after reviewing real (unwatermarked) results, that an environment is ready for customers. */
export async function validateEnvironment(form: FormData) {
  const key = String(form.get("env")); const undo = form.get("undo") === "1";
  if (!isEnvironment(key)) back("Unknown environment.");
  const d = await db();
  const n = Number((await d.query<{ n: number }>(`SELECT count(*)::int n FROM photo_versions v WHERE v.provider = 'environment' AND NOT v.sandbox AND v.params->>'background' = $1
      AND EXISTS (SELECT 1 FROM version_reviews r WHERE r.version_id = v.id AND r.verdict = 'acceptable')`, [key]))[0].n);
  if (!undo && n < 3) back(`${ENV[key].name}: approve at least 3 real (unwatermarked) results in this environment first (${n} so far).`);
  const s = await envState(d);
  if (undo) delete s.validated[key]; else s.validated[key] = new Date().toISOString();
  await saveEnvState(d, s); await audit(undo ? "environment.unvalidated" : "environment.validated", key, { approved: n });
  back(undo ? `${ENV[key].name} hidden from customers again.` : `${ENV[key].name} is now available to customers.`);
}

/** Saves an environment (or flat colour) as a client's background; new vehicles use it automatically. */
export async function saveClientEnvironment(form: FormData) {
  const client = String(form.get("client") ?? ""); const key = String(form.get("env") ?? "");
  const d = await db();
  const s = await envState(d);
  if (!/^[0-9a-f-]{36}$/.test(client)) back("Choose a client.");
  if (isEnvironment(key) && !s.validated[key]) back(`${ENV[key].name} is not validated yet, so it can't be offered to a client.`);
  await d.query("UPDATE clients SET preferences = jsonb_set(COALESCE(preferences, '{}'::jsonb), '{background}', to_jsonb($2::text)) WHERE id = $1", [client, key]);
  await audit("client.environment", client, { key });
  back("Saved as the client's background. Their new vehicles will use it.");
}
