"use server";
// Portfolio, Clients and Business actions. Payments are recorded by hand; no payment integration is live.
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { addToPortfolio } from "@/lib/portfolio";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";

async function audit(action: string, target: string, details: Record<string, unknown> = {}) {
  await (await db()).query("INSERT INTO audit_log (actor, action, target, details) VALUES ('casey', $1, $2, $3)", [action, target, JSON.stringify(details)]);
}
const money = (v: FormDataEntryValue | null) => { const n = Number(String(v ?? "").replace(/[$,]/g, "")); if (!Number.isFinite(n) || n < 0 || n > 1e6) throw new Error("Enter an amount in dollars."); return Math.round(n * 100) / 100; };

export async function addPortfolioItem(form: FormData) {
  const d = await db();
  await addToPortfolio(d, String(form.get("version")), { vehicle_type: String(form.get("vehicle_type") ?? "other"), view: String(form.get("view") ?? "exterior"), caption: String(form.get("caption") ?? "").slice(0, 200) || null });
  await audit("portfolio.add", String(form.get("version")));
  revalidatePath("/portfolio");
}
export async function addPortfolioGallery(form: FormData) {
  const { addGalleryToPortfolio } = await import("@/lib/portfolio");
  const tag = String(form.get("gallery") ?? "");
  if (!/^gallery:[a-z0-9-]+$/.test(tag)) throw new Error("Unknown gallery.");
  const n = await addGalleryToPortfolio(await db(), tag, String(form.get("vehicle_type") ?? "other"));
  await audit("portfolio.add_gallery", tag, { n });
  revalidatePath("/portfolio");
}
export async function removePortfolioItem(form: FormData) {
  await (await db()).query("DELETE FROM portfolio_items WHERE id = $1", [String(form.get("id"))]);   // removes the listing only; photos and results stay
  await audit("portfolio.remove", String(form.get("id")));
  revalidatePath("/portfolio");
}

export async function saveClientPrefs(form: FormData) {
  const id = String(form.get("client")); const d = await db();
  const bg = String(form.get("background") ?? "");
  const { ENV, envState } = await import("@/lib/photo/environments");
  const validated = (await envState(d)).validated;
  const prefs = { background: bg in SIMPLE_BACKGROUNDS || (ENV[bg] && validated[bg]) ? bg : "light_gray", turnaround: String(form.get("turnaround") ?? "").slice(0, 60), notes: String(form.get("notes") ?? "").slice(0, 2000),
    interiors: form.get("interiors") === "process" ? "process" : "unchanged" };
  const status = String(form.get("status") ?? "");
  await d.query("UPDATE clients SET preferences = $2, status = CASE WHEN $3 IN ('onboarding', 'active', 'paused', 'ended') THEN $3 ELSE status END WHERE id = $1",
    [id, JSON.stringify(prefs), status]);
  await audit("client.preferences", id);
  revalidatePath(`/clients/${id}`);
}

/** The dealer's branding: style, colours, contact line, logo placement. Applied locally at download (no API call). */
export async function saveClientBranding(form: FormData) {
  const id = String(form.get("client")); const d = await db();
  const style = String(form.get("style") ?? "none");
  const colour = (k: string, dflt: string) => { const v = String(form.get(k) ?? ""); return /^#[0-9a-f]{6}$/i.test(v) ? v : dflt; };
  const num = (k: string, lo: number, hi: number, dflt: number) => { const n = Number(form.get(k)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt; };
  const pos = String(form.get("position") ?? "center");
  const b = { style: ["none", "wall", "corner", "banner", "frame"].includes(style) ? style : "none", primary: colour("primary", "#101828"), secondary: colour("secondary", "#ffffff"),
    phone: String(form.get("phone") ?? "").slice(0, 40), website: String(form.get("website") ?? "").slice(0, 80), location: String(form.get("location") ?? "").slice(0, 80),
    position: ["left", "center", "right", "tl", "tr", "bl", "br"].includes(pos) ? pos : "center", size: num("size", 5, 40, 18), opacity: num("opacity", 20, 100, 85) };
  await d.query("UPDATE clients SET branding = $2 WHERE id = $1", [id, JSON.stringify(b)]);
  await audit("client.branding", id, b);
  revalidatePath(`/clients/${id}`);
}

export async function addAgreement(form: FormData) {
  const id = String(form.get("client")); const interval = String(form.get("interval"));
  if (!["one_time", "month", "year"].includes(interval)) throw new Error("Choose how often.");
  await (await db()).query("INSERT INTO service_agreements (client_id, plan, price_usd, interval, starts_on) VALUES ($1, $2, $3, $4, COALESCE(NULLIF($5, '')::date, current_date))",
    [id, String(form.get("plan") ?? "").slice(0, 120) || "Photography service", money(form.get("price")), interval, String(form.get("starts") ?? "")]);
  await audit("client.agreement", id);
  revalidatePath(`/clients/${id}`); revalidatePath("/business");
}

export async function addInvoice(form: FormData) {
  const id = String(form.get("client")); const paid = form.get("paid") === "yes";
  // the form's request id makes a repeated submit (double click, retry, resent request) record nothing new
  const rid = /^[0-9a-f-]{36}$/.test(String(form.get("request_id") ?? "")) ? String(form.get("request_id")) : null;
  const r = await (await db()).query(`INSERT INTO invoices (client_id, amount_usd, status, description, issued_at, paid_at, due_at, livemode, source, request_id)
     VALUES ($1, $2, $3, $4, now(), CASE WHEN $5 THEN now() END, NULLIF($6, '')::timestamptz, false, 'manual', $7) ON CONFLICT (request_id) WHERE request_id IS NOT NULL DO NOTHING RETURNING id`,
    [id, money(form.get("amount")), paid ? "paid" : "issued", String(form.get("description") ?? "").slice(0, 200) || null, paid, String(form.get("due") ?? ""), rid]);
  if (r.length) await audit("invoice.record", id, { paid });
  revalidatePath(`/clients/${id}`); revalidatePath("/business"); revalidatePath("/");
}
export async function markInvoicePaid(form: FormData) {
  const r = await (await db()).query<{ client_id: string }>("UPDATE invoices SET status = 'paid', paid_at = now() WHERE id = $1 AND paid_at IS NULL RETURNING client_id", [String(form.get("id"))]);
  if (r[0]) revalidatePath(`/clients/${r[0].client_id}`);
  revalidatePath("/business"); revalidatePath("/");
}

export async function recordDelivery(form: FormData) {
  const id = String(form.get("client")), tag = String(form.get("tag"));
  if (!/^gallery:[a-z0-9-]+$/.test(tag)) throw new Error("Unknown gallery");
  const d = await db();
  const n = Number((await d.query<{ n: number }>(`SELECT count(DISTINCT p.id)::int n FROM photos p JOIN photo_versions v ON v.photo_id = p.id
     WHERE p.client_id = $1 AND $2 = ANY(p.tags) AND v.review = 'approved' AND NOT v.sandbox`, [id, tag]))[0]?.n ?? 0);
  if (!n) throw new Error("No approved (non-test) photos in this gallery yet. Review and approve them first.");
  await d.query("INSERT INTO deliveries (client_id, gallery_tag, photos, note) VALUES ($1, $2, $3, $4)", [id, tag, n, String(form.get("note") ?? "").slice(0, 300) || null]);
  await audit("client.delivery", id, { tag, photos: n });
  revalidatePath(`/clients/${id}`); revalidatePath("/");
}

export async function addExpense(form: FormData) {
  const cat = String(form.get("category") ?? "other").slice(0, 60);
  await (await db()).query("INSERT INTO expenses (category, description, amount_usd, spent_on) VALUES ($1, $2, $3, COALESCE(NULLIF($4, '')::date, current_date))",
    [cat, String(form.get("description") ?? "").slice(0, 200) || null, money(form.get("amount")), String(form.get("date") ?? "")]);
  await audit("expense.record", cat);
  revalidatePath("/business"); revalidatePath("/");
}

/** Makes a client workspace for a prospect directly (same as choosing "Converted to client"). */
export async function makeClient(form: FormData) {
  const id = String(form.get("dealership")); const d = await db();
  await d.tx(async (t) => {
    await t.query("UPDATE dealerships SET pipeline = 'converted', stage = 'client', updated_at = now() WHERE id = $1", [id]);
    await t.query("INSERT INTO clients (dealership_id, status) VALUES ($1, 'onboarding') ON CONFLICT (dealership_id) DO UPDATE SET preferences = clients.preferences - 'demo_record'", [id]);
  });
  await audit("client.create", id);
  revalidatePath("/clients"); revalidatePath("/prospects");
}

/** Production allowance for a paying client: prepare, approve (only by you, with the credits typed out) or withdraw. */
export async function clientAllowanceAction(form: FormData) {
  const { redirect, unstable_rethrow } = await import("next/navigation");
  const id = String(form.get("client") ?? ""), op = String(form.get("op") ?? "");
  let msg = "";
  try {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Client not found.");
    const ca = await import("@/lib/client-allowance");
    const d = await db();
    if (op === "propose") { const p = await ca.proposeAllowance(d, id, Number(form.get("credits")), String(form.get("note") ?? "")); msg = `Proposal saved: ${p.credits} credits. Nothing is authorized until you approve it.`; }
    else if (op === "approve") { await ca.approveAllowance(d, id, String(form.get("typed") ?? ""), "owner"); msg = "Allowance approved. Full-resolution photos can now be made for this client, up to the approved credits."; }
    else if (op === "withdraw") { await ca.withdrawAllowance(d, id); msg = "Allowance withdrawn: no further paid work for this client."; }
    else throw new Error("Unknown action.");
  } catch (e) { unstable_rethrow(e); redirect(`/clients/${id}?allowance_err=${encodeURIComponent(e instanceof Error ? e.message : String(e))}#allowance`); }
  redirect(`/clients/${id}?allowance_msg=${encodeURIComponent(msg)}#allowance`);
}
