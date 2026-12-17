// Integration modules. Each is replaceable: the rest of the app depends only on ProviderModule.
// Phase 1 = readiness + a free connection check. No photo is sent anywhere and nothing billable is called.
import { isSet, photoroomIsSandbox, secret, stripeKeyProblem } from "@/lib/env";
import { recordUsage } from "@/lib/spend";
import type { CheckResult, ProviderId, ProviderModule, Readiness } from "@/lib/providers/types";
import { CANVA_SCOPES, hasTokens, probe, REDIRECT_URI } from "@/lib/providers/canva";

function missing(...names: Parameters<typeof isSet>[0][]): string[] {
  return names.filter((n) => !isSet(n));
}

async function getJson(f: typeof fetch, url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const res = await f(url, { headers, signal: AbortSignal.timeout(15000), cache: "no-store" });
  let body: unknown = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, body };
}

const supabase: ProviderModule = {
  id: "supabase",
  name: "Supabase",
  role: "Database, sign-in and storage",
  readiness(): Readiness {
    const m = missing("DATABASE_URL", "SUPABASE_URL", "SUPABASE_ANON_KEY");
    if (m.length === 3) return { state: "not_configured", missing: m, note: "Running on the built-in local database. Add your Supabase project's keys to switch." };
    return m.length ? { state: "not_configured", missing: m, note: "Partly configured." }
      : { state: "configured", missing: [], note: "Keys present. Press Test connection to verify." };
  },
  async check({ db, fetch: f }): Promise<CheckResult> {
    const r = await db.query<{ v: string }>("SELECT version() v");
    const out: CheckResult = { ok: db.mode === "postgres", message: "", details: { database: db.mode, version: String(r[0]?.v).slice(0, 60) } };
    if (db.mode !== "postgres") { out.message = "Using the local database; DATABASE_URL is not set."; return out; }
    const url = secret("SUPABASE_URL"), anon = secret("SUPABASE_ANON_KEY");
    if (url && anon) {
      const a = await getJson(f, `${url.replace(/\/$/, "")}/auth/v1/settings`, { apikey: anon });
      out.details!.auth_status = a.status;
      if (a.status !== 200) { out.ok = false; out.message = `Database OK, but Supabase Auth answered ${a.status}.`; return out; }
    }
    out.message = "Connected to Supabase Postgres" + (url && anon ? " and Auth." : ".");
    return out;
  },
};

const photoroom: ProviderModule = {
  id: "photoroom",
  name: "Photoroom",
  role: "Vehicle extraction, background replacement, shadows",
  readiness(): Readiness {
    if (!isSet("PHOTOROOM_API_KEY")) return { state: "not_configured", missing: ["PHOTOROOM_API_KEY"], note: "Create an API key in the Photoroom API dashboard. Use the sandbox_ prefix for free, watermarked testing." };
    return photoroomIsSandbox()
      ? { state: "configured", sandbox: true, missing: [], note: "Sandbox key: free (1,000/month, 100/day), results carry a watermark and can never be delivered." }
      : { state: "blocked", sandbox: false, missing: [], note: "This is a production (paid) key. Paid usage is not activated: photo processing only accepts a sandbox key (sandbox_ + your key)." };
  },
  async check({ db, fetch: f }) {
    // Sandbox keys: one free sandbox call with a computer-generated 64x64 test pattern (never a photograph).
    // The account endpoint does not accept sandbox keys, and the paid key underneath must not be used.
    if (photoroomIsSandbox()) {
      const { segmentMask } = await import("@/lib/providers/photoroom");
      const { assertAllowed } = await import("@/lib/spend");
      await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
      const sharp = (await import("sharp")).default;
      const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#808080" } })
        .composite([{ input: Buffer.from('<svg width="64" height="64"><rect x="16" y="20" width="32" height="24" fill="#202020"/></svg>'), top: 0, left: 0 }])
        .png().toBuffer();
      try {
        const r = await segmentMask(f, png, "autostudio-connection-test.png");
        await recordUsage(db, { provider: "photoroom", operation: "segment.connection_test", ok: true, sandbox: true });
        return { ok: true, message: `Photoroom sandbox key works (1 free sandbox call with a generated test pattern, no photograph; mask ${r.png.length} bytes${r.uncertainty !== null ? `, uncertainty ${r.uncertainty}` : ""}).` };
      } catch (e) {
        await recordUsage(db, { provider: "photoroom", operation: "segment.connection_test", ok: false, sandbox: true, units: 0, detail: e instanceof Error ? e.message : String(e) });
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    }
    return { ok: false, message: "Only a sandbox key can be tested in this phase. Paid usage is not activated." };
  },
};

const openai: ProviderModule = {
  id: "openai",
  name: "OpenAI",
  role: "Research, photo analysis, quality inspection, sales materials",
  readiness(): Readiness {
    if (!isSet("OPENAI_API_KEY")) return { state: "not_configured", missing: ["OPENAI_API_KEY"], note: "API access is billed separately from ChatGPT. It needs an API key from platform.openai.com and prepaid API credit." };
    return { state: "configured", missing: [], note: "Key present. Model calls are blocked by the $0 spending limit until you raise it." };
  },
  async check({ db, fetch: f }) {
    // Listing models is free and proves the key works; it does not prove the account has credit.
    const r = await getJson(f, "https://api.openai.com/v1/models", { Authorization: `Bearer ${secret("OPENAI_API_KEY")}` });
    await recordUsage(db, { provider: "openai", operation: "models.list", ok: r.status === 200, units: 0, detail: `HTTP ${r.status}` });
    if (r.status !== 200) return { ok: false, message: `OpenAI answered HTTP ${r.status}. Check the key.` };
    const n = Array.isArray((r.body as { data?: unknown[] })?.data) ? (r.body as { data: unknown[] }).data.length : 0;
    return { ok: true, message: `OpenAI key accepted (${n} models visible). Billing/credit is not verified by this check.` };
  },
};

const stripe: ProviderModule = {
  id: "stripe",
  name: "Stripe",
  role: "Invoices, payments, subscriptions (test mode)",
  readiness(): Readiness {
    if (!isSet("STRIPE_SECRET_KEY")) return { state: "not_configured", missing: ["STRIPE_SECRET_KEY"], note: "Use a sandbox (test-mode) secret key starting with sk_test_." };
    const p = stripeKeyProblem();
    if (p) return { state: "blocked", missing: [], note: p };
    return { state: "configured", sandbox: true, missing: [], note: "Test-mode key present. No real money can move." };
  },
  async check({ db, fetch: f }) {
    const p = stripeKeyProblem();
    if (p) return { ok: false, message: p };
    const r = await getJson(f, "https://api.stripe.com/v1/balance", { Authorization: `Bearer ${secret("STRIPE_SECRET_KEY")}` });
    await recordUsage(db, { provider: "stripe", operation: "balance.retrieve", ok: r.status === 200, sandbox: true, units: 0, detail: `HTTP ${r.status}` });
    if (r.status !== 200) return { ok: false, message: `Stripe answered HTTP ${r.status}. Check the key.` };
    const live = (r.body as { livemode?: boolean })?.livemode;
    if (live) return { ok: false, message: "Stripe reports livemode=true. Refusing: only test mode is allowed." };
    return { ok: true, message: "Stripe test mode connected." };
  },
};

const canva: ProviderModule = {
  id: "canva",
  name: "Canva",
  role: "Portfolios, proposals, marketing materials",
  readiness(): Readiness {
    const m = missing("CANVA_CLIENT_ID", "CANVA_CLIENT_SECRET");
    if (m.length) return { state: "not_configured", missing: m, note: `Create a Public integration (keep it in draft; no review needed for your own use) in the Canva Developer Portal. Enable the scopes ${CANVA_SCOPES.join(", ")} and add the redirect URL ${REDIRECT_URI}. Private integrations need Canva Enterprise.` };
    if (!hasTokens()) return { state: "needs_authorization", missing: [], note: "Credentials present. Press Connect Canva and approve access in Canva." };
    return { state: "configured", missing: [], note: "Authorized. Test connection lists what your Canva plan allows through the API." };
  },
  async check({ fetch: f }) { return probe(f); },
};

const adobe: ProviderModule = {
  id: "adobe",
  name: "Adobe (manual correction)",
  role: "Optional manual mask correction in Photoshop",
  readiness(): Readiness {
    return { state: "unavailable", missing: [], note: "Adobe's Photoshop/Firefly APIs need an Enterprise agreement, so there is no automatic connection. Adobe stays available as a manual tool: on any photo in Studio, download the mask, correct it in Photoshop and upload it; the studio photo is rebuilt from the original pixels." };
  },
};

export const PROVIDERS: ProviderModule[] = [supabase, photoroom, openai, stripe, canva, adobe];
export function provider(id: ProviderId): ProviderModule {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown provider ${id}`);
  return p;
}
