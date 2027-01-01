// Production allowance for a PAYING client: how many paid Photoroom credits AutoStudio may use on that client's photos.
// Nothing is authorized by default. You prepare a proposal on the client's page, and only your explicit approval there
// (with the agreement and permission already recorded, and the credits typed out) turns it on. Every paid call is still
// checked against the monthly spending limit and the Photoroom plan, one credit per photo, and never sent twice.
import type { Db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";

export const CLIENT_KEY = "client_paid_authorization";
const PROPOSAL = (id: string) => `client_allowance_proposal:${id}`;
export type ClientGrant = { name: string; credits: number; approvedAt: string; approvedBy: string; note?: string; withdrawnAt?: string };
type Auth = { max: number; used: number; done: string[]; caps: Record<string, number>; stageUsed: Record<string, number>; clients: Record<string, ClientGrant> };
export type Proposal = { credits: number; note: string; preparedAt: string };

async function setting<T>(db: Db, key: string): Promise<T | null> {
  return (await db.query<{ value: T }>("SELECT value FROM app_settings WHERE key = $1", [key]))[0]?.value ?? null;
}

async function clientInfo(db: Db, clientId: string) {
  const c = (await db.query<{ id: string; dealership_id: string; name: string; is_test: boolean; demo: boolean }>(
    `SELECT c.id, c.dealership_id, x.name, x.is_test, c.preferences ? 'demo_record' demo FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.id = $1`, [clientId]))[0];
  if (!c) throw new Error("Client not found.");
  const perm = (await db.query<{ granted: boolean }>("SELECT granted FROM permissions WHERE dealership_id = $1 AND scope = 'external_ai' ORDER BY recorded_at DESC LIMIT 1", [c.dealership_id]))[0];
  const agreements = (await db.query<{ n: number }>("SELECT count(*)::int n FROM service_agreements WHERE client_id = $1 AND (ends_on IS NULL OR ends_on >= current_date)", [clientId]))[0]?.n ?? 0;
  return { ...c, permitted: !!perm?.granted, agreements };
}

/** What is proposed, approved and used for one client, and what is still missing before you can approve. */
export async function clientAllowance(db: Db, clientId: string) {
  const [auth, proposal, info] = await Promise.all([setting<Auth>(db, CLIENT_KEY), setting<Proposal>(db, PROPOSAL(clientId)), clientInfo(db, clientId)]);
  const stage = `client:${clientId}`;
  const grant = auth?.clients?.[clientId] ?? null;
  const cap = auth?.caps?.[stage] ?? 0, used = auth?.stageUsed?.[stage] ?? 0;
  const missing: string[] = [];
  if (info.is_test) missing.push("this is a test client");
  if (info.demo) missing.push("this dealership is not a client yet (convert it on the prospect page)");
  if (!info.permitted) missing.push("permission to send their photos to Photoroom is not recorded");
  if (!info.agreements) missing.push("no service agreement is recorded");
  return { proposal, grant, cap, used, left: Math.max(0, cap - used), active: !!grant && !grant.withdrawnAt && cap > used, missing, name: info.name };
}

export async function proposeAllowance(db: Db, clientId: string, credits: number, note: string) {
  if (!Number.isInteger(credits) || credits < 1 || credits > 1000) throw new Error("Enter a whole number of credits between 1 and 1000.");
  await clientInfo(db, clientId);
  const v: Proposal = { credits, note: note.slice(0, 500), preparedAt: new Date().toISOString() };
  await db.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [PROPOSAL(clientId), JSON.stringify(v)]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'client_allowance.proposed', $1, $2)", [clientId, JSON.stringify(v)]);
  return v;
}

/** Your approval. Requires the proposal, a recorded agreement and permission, and the credit number typed exactly. */
export async function approveAllowance(db: Db, clientId: string, typed: string, by: string) {
  const a = await clientAllowance(db, clientId);
  if (!a.proposal) throw new Error("Prepare a proposal first.");
  if (a.missing.length) throw new Error(`Not yet: ${a.missing.join("; ")}.`);
  if (typed.trim() !== `APPROVE ${a.proposal.credits}`) throw new Error(`To approve, type APPROVE ${a.proposal.credits} exactly.`);
  const stage = `client:${clientId}`;
  const cur = (await setting<Auth>(db, CLIENT_KEY)) ?? { max: 0, used: 0, done: [], caps: {}, stageUsed: {}, clients: {} };
  const newCap = (cur.stageUsed?.[stage] ?? 0) + a.proposal.credits; // added on top of what this client already used
  cur.max = Object.entries({ ...cur.caps, [stage]: newCap }).reduce((s, [, n]) => s + Number(n), 0);
  cur.caps = { ...cur.caps, [stage]: newCap };
  cur.clients = { ...cur.clients, [clientId]: { name: a.name, credits: a.proposal.credits, approvedAt: new Date().toISOString(), approvedBy: by, note: a.proposal.note } };
  await db.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [CLIENT_KEY, JSON.stringify(cur)]);
  await db.query("DELETE FROM app_settings WHERE key = $1", [PROPOSAL(clientId)]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'client_allowance.approved', $2, $3)", [by, clientId, JSON.stringify({ credits: a.proposal.credits, cap: newCap })]);
}

/** Stops further paid work for this client at once (credits already used stay recorded). */
export async function withdrawAllowance(db: Db, clientId: string) {
  const stage = `client:${clientId}`;
  const cur = await setting<Auth>(db, CLIENT_KEY);
  if (!cur?.caps?.[stage]) throw new Error("No allowance is approved for this client.");
  const used = cur.stageUsed?.[stage] ?? 0;
  cur.caps[stage] = used;
  cur.max = Object.values(cur.caps).reduce((s, n) => s + Number(n), 0);
  if (cur.clients[clientId]) cur.clients[clientId].withdrawnAt = new Date().toISOString();
  await db.query("UPDATE app_settings SET value = $2, updated_at = now() WHERE key = $1", [CLIENT_KEY, JSON.stringify(cur)]);
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('owner', 'client_allowance.withdrawn', $1, $2)", [clientId, JSON.stringify({ used })]);
}

/** Queues paid full-resolution processing of a confirmed gallery within the client's approved allowance. */
export async function startClientJob(db: Db, { sceneId, by }: { sceneId: string; by: string }) {
  const sc = (await db.query<{ status: string; collection: string; analysis: { confirmation?: { photos: string[] } } }>("SELECT status, collection, analysis FROM scenes WHERE id = $1", [sceneId]))[0];
  if (!sc) throw new Error("Gallery not found.");
  if (sc.status !== "locked" || !sc.analysis.confirmation?.photos.length) throw new Error("Choose the photography style first.");
  const { isLaunch } = await import("@/lib/photo/collections");
  if (!isLaunch(sc.collection)) throw new Error("Client work uses Traditional Showroom or Luxury Charcoal Studio.");
  const photos = sc.analysis.confirmation.photos;
  const owners = [...new Set((await db.query<{ client_id: string | null }>("SELECT client_id FROM photos WHERE id = ANY($1::uuid[])", [photos])).map((r) => r.client_id))];
  if (owners.length !== 1 || !owners[0]) throw new Error("Every photo must belong to the same client.");
  const a = await clientAllowance(db, owners[0]);
  if (!a.active) throw new Error(a.grant?.withdrawnAt ? "This client's allowance was withdrawn." : a.grant ? "This client's approved credits are used up." : "No production allowance is approved for this client yet.");
  if (a.missing.length) throw new Error(`Not yet: ${a.missing.join("; ")}.`);
  if (photos.length > a.left) throw new Error(`This gallery has ${photos.length} photos but only ${a.left} approved credit${a.left === 1 ? "" : "s"} ${a.left === 1 ? "is" : "are"} left for ${a.name}.`);
  const stage = `client:${owners[0]}`;
  const expPrefix = `client-${sceneId.slice(0, 20)}-${Date.now().toString(36)}`;
  await enqueue(db, "scene.run_gallery", { sceneId, expPrefix, paid: true, stage, auth: "client" }, { key: `scene_run_client:${expPrefix}`, maxAttempts: 1, priority: 8 });
  await db.query("INSERT INTO audit_log (actor, action, target, details) VALUES ($1, 'client_job.started', $2, $3)", [by, owners[0], JSON.stringify({ sceneId, photos: photos.length, creditsLeftBefore: a.left })]);
  return { client: a.name, photos: photos.length, creditsLeft: a.left - photos.length };
}
