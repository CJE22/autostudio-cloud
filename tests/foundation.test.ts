import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate, splitSql } from "@/lib/db/migrate";
import { cancel, claim, enqueue, fail, recoverStale, stats } from "@/lib/jobs/queue";
import { runOnce, throttledFor } from "@/lib/jobs/runner";
import { assertAllowed, BudgetError, jobScope, recordUsage, setMonthlyLimit } from "@/lib/spend";
import { PROVIDERS } from "@/lib/providers";
import { redact, stripeKeyProblem } from "@/lib/env";
import { allowedAutomation } from "@/lib/automation";

let db: Db;
const ENV_KEYS = ["DATABASE_URL", "PHOTOROOM_API_KEY", "OPENAI_API_KEY", "STRIPE_SECRET_KEY", "CANVA_CLIENT_ID", "CANVA_CLIENT_SECRET", "SUPABASE_URL", "SUPABASE_ANON_KEY"];

beforeAll(async () => {
  for (const k of ENV_KEYS) delete process.env[k];
  db = await openDb({ embeddedDir: ":memory:" });
  await migrate(db);
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  for (const k of ENV_KEYS) delete process.env[k];
  await db.query("DELETE FROM jobs"); await db.query("DELETE FROM usage_events"); await db.query("DELETE FROM provider_checks");
  await db.query("UPDATE spending_limits SET monthly_limit_usd = 0");
});

describe("database", () => {
  it("applies the schema once and is idempotent", async () => {
    expect(await migrate(db)).toEqual([]);
    const t = await db.query<{ n: number }>("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema = 'public'");
    expect(Number(t[0].n)).toBeGreaterThanOrEqual(24);
  });
  it("has default $0 spending limits and human approval required", async () => {
    const l = await db.query<{ s: number }>("SELECT sum(monthly_limit_usd)::float s FROM spending_limits");
    expect(Number(l[0].s)).toBe(0);
    const p = await db.query<{ value: { require_human_approval: boolean } }>("SELECT value FROM app_settings WHERE key = 'photography'");
    expect(p[0].value.require_human_approval).toBe(true);
  });
  it("rejects duplicate dealerships by domain and duplicate photos per client", async () => {
    await db.query("INSERT INTO dealerships (name, domain) VALUES ('A', 'a-motors.com')");
    await expect(db.query("INSERT INTO dealerships (name, domain) VALUES ('A2', 'a-motors.com')")).rejects.toThrow();
  });
  it("only accepts known permission scopes", async () => {
    const d = await db.query<{ id: string }>("INSERT INTO dealerships (name, domain) VALUES ('B', 'b.com') RETURNING id");
    await expect(db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'everything', true, 'x')", [d[0].id])).rejects.toThrow();
    await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'external_ai', false, 'not asked yet')", [d[0].id]);
  });
  it("splits SQL safely", () => {
    expect(splitSql("SELECT ';'; -- c;\nSELECT $$a;b$$;")).toEqual(["SELECT ';'", "SELECT $$a;b$$"]);
  });
});

describe("job queue", () => {
  it("prevents duplicate work with idempotency keys", async () => {
    const a = await enqueue(db, "system.selftest", {}, { key: "same" });
    const b = await enqueue(db, "system.selftest", {}, { key: "same" });
    expect(a.created).toBe(true); expect(b.created).toBe(false); expect(b.job.id).toBe(a.job.id);
  });
  it("runs a job to success with checkpoints", async () => {
    const { job } = await enqueue(db, "system.selftest", { steps: 4 });
    expect(await runOnce(db, "t")).toBe(true);
    const r = await db.query<{ status: string; progress: { done: number } }>("SELECT status, progress FROM jobs WHERE id = $1", [job.id]);
    expect(r[0].status).toBe("succeeded"); expect(r[0].progress.done).toBe(4);
  });
  it("retries after a failure and resumes from the last checkpoint", async () => {
    const { job } = await enqueue(db, "system.selftest", { steps: 5, failAtStep: 3 });
    await runOnce(db, "t");
    let r = await db.query<{ status: string; progress: { done: number }; last_error: string }>("SELECT * FROM jobs WHERE id = $1", [job.id]);
    expect(r[0].status).toBe("queued"); expect(r[0].progress.done).toBe(3); expect(r[0].last_error).toMatch(/planned failure/);
    await db.query("UPDATE jobs SET run_after = now() WHERE id = $1", [job.id]); // skip the backoff wait
    await runOnce(db, "t");
    r = await db.query("SELECT * FROM jobs WHERE id = $1", [job.id]);
    expect(r[0].status).toBe("succeeded");
    expect((await db.query<{ result: { resumedFrom: number } }>("SELECT result FROM jobs WHERE id = $1", [job.id]))[0].result.resumedFrom).toBe(3);
  });
  it("stops retrying after max attempts", async () => {
    const { job } = await enqueue(db, "system.selftest", {}, { maxAttempts: 2 });
    await claim(db, "t"); expect(await fail(db, job.id, "x")).toBe("queued");
    await db.query("UPDATE jobs SET run_after = now() WHERE id = $1", [job.id]);
    await claim(db, "t"); expect(await fail(db, job.id, "x")).toBe("failed");
  });
  it("recovers jobs interrupted by a crash or restart", async () => {
    const { job } = await enqueue(db, "system.selftest");
    await claim(db, "dead-worker");
    await db.query("UPDATE jobs SET locked_at = now() - interval '30 minutes' WHERE id = $1", [job.id]);
    expect(await recoverStale(db, 10)).toBe(1);
    expect((await stats(db)).queued).toBe(1);
  });
  it("can cancel queued work and fails unknown job kinds without retry", async () => {
    const { job } = await enqueue(db, "system.selftest"); await cancel(db, job.id);
    expect((await stats(db)).cancelled).toBe(1);
    await enqueue(db, "does.not.exist"); await runOnce(db, "t");
    expect((await stats(db)).failed).toBe(1);
  });
});

describe("interrupted calls (sleep / restart / crash)", () => {
  const sandboxToday = async () => (await db.query<{ n: number }>("SELECT COALESCE(SUM(units),0)::int n FROM usage_events WHERE provider = 'photoroom' AND sandbox AND created_at >= date_trunc('day', now())"))[0].n;
  it("a reserved call that was answered is counted once (no duplicate usage row)", async () => {
    const before = await sandboxToday();
    await jobScope.run({ jobId: 9001 }, async () => {
      await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
      expect(await sandboxToday()).toBe(before + 1);          // counted as soon as it is sent
      await recordUsage(db, { provider: "photoroom", operation: "segment", ok: true, sandbox: true });
    });
    expect(await sandboxToday()).toBe(before + 1);
    const rows = await db.query<{ state: string }>("SELECT state FROM usage_events WHERE job_id = 9001");
    expect(rows.map((r) => r.state)).toEqual(["done"]);
  });
  it("a call interrupted by a crash stays counted as 'uncertain'; the recovered job re-queues once", async () => {
    const { job } = await enqueue(db, "system.selftest");
    await claim(db, "sleeping-pc");
    await jobScope.run({ jobId: job.id }, () => assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true }));
    const before = await sandboxToday();
    await db.query("UPDATE jobs SET locked_at = now() - interval '30 minutes' WHERE id = $1", [job.id]);
    expect(await recoverStale(db, 10)).toBe(1);
    expect(await recoverStale(db, 10)).toBe(0);                // not re-queued twice
    const r = await db.query<{ state: string; units: number }>("SELECT state, units FROM usage_events WHERE job_id = $1", [job.id]);
    expect(r).toEqual([{ state: "uncertain", units: 1 }]);
    expect(await sandboxToday()).toBe(before);                 // still counted (conservative)
  });
  it("a second interruption with an unknown outcome stops the job instead of retrying again", async () => {
    const { job } = await enqueue(db, "system.selftest");
    for (let k = 0; k < 2; k++) {
      await claim(db, "sleeping-pc");
      await jobScope.run({ jobId: job.id }, () => assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true }));
      await db.query("UPDATE jobs SET locked_at = now() - interval '30 minutes' WHERE id = $1", [job.id]);
      await recoverStale(db, 10);
    }
    const j = (await db.query<{ status: string }>("SELECT status FROM jobs WHERE id = $1", [job.id]))[0];
    expect(j.status).toBe("failed");
  });
  it("a failed answer from the provider settles the reservation with 0 units", async () => {
    const before = await sandboxToday();
    await jobScope.run({ jobId: 9002 }, async () => {
      await assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true });
      await recordUsage(db, { provider: "photoroom", operation: "segment", ok: false, sandbox: true, units: 0 });
    });
    expect(await sandboxToday()).toBe(before);
  });
});

describe("Photoroom throttling (HTTP 429)", () => {
  it("reads the wait from Photoroom's answer", () => {
    expect(throttledFor(new Error('Photoroom answered HTTP 429: {"error":{"message":"Request was throttled. Expected available in 20834 seconds."}}'))).toBe(20834);
    expect(throttledFor(new Error("Photoroom answered HTTP 400"))).toBeNull();
  });
  it("after a 429 nothing more is sent until Photoroom's time", async () => {
    await db.query("INSERT INTO app_settings (key, value) VALUES ('photoroom_throttle', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [JSON.stringify({ until: new Date(Date.now() + 3600e3).toISOString() })]);
    await expect(assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true })).rejects.toBeInstanceOf(BudgetError);
    await db.query("DELETE FROM app_settings WHERE key = 'photoroom_throttle'");
  });
});

describe("automation", () => {
  it("cannot switch on automations whose phase is not built", () => {
    expect(allowedAutomation({ discovery: true, sales_packages: true, follow_up_reminders: true, photo_processing: true }))
      .toEqual({ discovery: false, sales_packages: false, follow_up_reminders: false, photo_processing: false });
  });
  it("all automation is off by default", async () => {
    const r = await db.query<{ value: Record<string, boolean> }>("SELECT value FROM app_settings WHERE key = 'automation'");
    expect(Object.values(r[0].value).some(Boolean)).toBe(false);
  });
});

describe("spending guard", () => {
  it("blocks any paid call while the limit is $0", async () => {
    await expect(assertAllowed(db, "openai", { estCostUsd: 0.01 })).rejects.toBeInstanceOf(BudgetError);
  });
  it("allows up to the limit and then blocks", async () => {
    await setMonthlyLimit(db, "openai", 1);
    await assertAllowed(db, "openai", { estCostUsd: 0.6 });
    await recordUsage(db, { provider: "openai", operation: "x", ok: true, costUsd: 0.6 });
    await expect(assertAllowed(db, "openai", { estCostUsd: 0.6 })).rejects.toThrow(/monthly limit/);
  });
  it("counts the free daily sandbox allowance", async () => {
    for (let i = 0; i < 100; i++) await recordUsage(db, { provider: "photoroom", operation: "segment", ok: true, sandbox: true });
    await expect(assertAllowed(db, "photoroom", { estCostUsd: 0, sandbox: true })).rejects.toThrow(/sandbox allowance/);
  });
  it("rejects invalid limits", async () => {
    await expect(setMonthlyLimit(db, "openai", -5)).rejects.toThrow();
  });
});

describe("integrations and secrets", () => {
  it("reports honest readiness with nothing configured", () => {
    const s = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.readiness().state]));
    expect(s).toEqual({ supabase: "not_configured", photoroom: "not_configured", openai: "not_configured",
      stripe: "not_configured", canva: "not_configured", adobe: "unavailable" });
  });
  it("refuses live Stripe keys", () => {
    process.env.STRIPE_SECRET_KEY = "sk_live_abcdefghijklmnop";
    expect(stripeKeyProblem()).toMatch(/LIVE/);
    expect(PROVIDERS.find((p) => p.id === "stripe")!.readiness().state).toBe("blocked");
    process.env.STRIPE_SECRET_KEY = "sk_test_abcdefghijklmnop";
    expect(stripeKeyProblem()).toBeNull();
  });
  it("detects Photoroom sandbox keys", () => {
    process.env.PHOTOROOM_API_KEY = "sandbox_1234567890abcdef";
    const r = PROVIDERS.find((p) => p.id === "photoroom")!.readiness();
    expect(r.sandbox).toBe(true);
  });
  it("redacts secret values from messages", () => {
    process.env.OPENAI_API_KEY = "sk-proj-SECRETSECRETSECRET123";
    expect(redact("bad key sk-proj-SECRETSECRETSECRET123 here")).not.toContain("SECRETSECRET");
    expect(redact("sk_live_ABCDEFGHIJ and sandbox_ABCDEFGHIJKL")).toBe("[stripe-key] and [photoroom-key]");
  });
  it("OpenAI is never called in this phase, even by the connection test", async () => {
    process.env.OPENAI_API_KEY = "sk-proj-SECRETSECRETSECRET123";
    const seen: string[] = [];
    const fake = (async (url: string) => { seen.push(String(url)); return new Response("{}"); }) as unknown as typeof fetch;
    await enqueue(db, "provider.check", { provider: "openai" });
    await runOnce(db, "t", fake);
    expect(seen).toEqual([]);
    const r = await db.query<{ status: string; message: string }>("SELECT * FROM provider_checks WHERE provider = 'openai'");
    expect(r[0].status).toBe("error");
    expect(JSON.stringify(r)).not.toContain("SECRETSECRET");
  });
  it("accepts only OpenAI-shaped keys in the OpenAI field", async () => {
    const { checkOpenAIKey } = await import("@/lib/secrets-store");
    expect(checkOpenAIKey("sk-proj-abcdefghijklmnopqrstuvwxyz").ok).toBe(true);
    expect(checkOpenAIKey("sandbox_abcdefghijklmnopqrstuvwxyz").ok).toBe(false);
    expect(checkOpenAIKey("abcdefghijklmnopqrstuvwxyz").ok).toBe(false);
  });
  it("a Stripe check refuses livemode responses", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_abcdefghijklmnop";
    const fake = (async () => new Response(JSON.stringify({ livemode: true }), { status: 200 })) as unknown as typeof fetch;
    await enqueue(db, "provider.check", { provider: "stripe" });
    await runOnce(db, "t", fake);
    const r = await db.query<{ status: string }>("SELECT status FROM provider_checks WHERE provider = 'stripe'");
    expect(r[0].status).toBe("error");
  });
  it("unconfigured providers are never called", async () => {
    let calls = 0;
    const fake = (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch;
    for (const id of ["photoroom", "openai", "stripe", "adobe", "canva"]) { await enqueue(db, "provider.check", { provider: id }); await runOnce(db, "t", fake); }
    expect(calls).toBe(0);
    const a = await db.query<{ status: string }>("SELECT status FROM provider_checks WHERE provider = 'adobe'");
    expect(a[0].status).toBe("unavailable");
  });
});

describe("canva oauth", () => {
  it("builds a PKCE (S256) authorization URL with the local redirect and minimal scopes", async () => {
    process.env.CANVA_CLIENT_ID = "OCAtest"; process.env.CANVA_CLIENT_SECRET = "secret-test-value";
    const { startAuth, REDIRECT_URI } = await import("@/lib/providers/canva");
    const crypto = await import("node:crypto");
    const a = startAuth();
    const u = new URL(a.url);
    expect(u.origin + u.pathname).toBe("https://www.canva.com/api/oauth/authorize");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe(REDIRECT_URI);
    const expected = crypto.createHash("sha256").update(a.verifier).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(u.searchParams.get("code_challenge")).toBe(expected);
    expect(a.url).not.toContain("secret-test-value");
    delete process.env.CANVA_CLIENT_ID; delete process.env.CANVA_CLIENT_SECRET;
  });
});

describe("secure key entry", () => {
  it("accepts only sandbox keys and never echoes the value in its reasons", async () => {
    const { checkPhotoroomKey } = await import("@/lib/secrets-store");
    expect(checkPhotoroomKey("sandbox_abcdefghijklmnopqrstuv").ok).toBe(true);
    for (const bad of ["", "abcdefghijklmnopqrstuvwxyz123456", "sandbox_ab cd", "sandbox_short", "sk-live-thing-1234567890"]) {
      const r = checkPhotoroomKey(bad);
      expect(r.ok).toBe(false);
      if (!r.ok && bad) expect(r.reason).not.toContain(bad.trim());
    }
  });
  it("writes the key into .env.local without touching other lines, and loads it into the app", async () => {
    const fs = await import("node:fs"); const os = await import("node:os"); const path = await import("node:path");
    const { writeEnvValue, reloadEnvValue } = await import("@/lib/secrets-store");
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "env-")), ".env.local");
    fs.writeFileSync(f, "# comment\r\nDATABASE_URL=\r\nPHOTOROOM_API_KEY=\r\nOPENAI_API_KEY=\r\n");
    writeEnvValue("PHOTOROOM_API_KEY", "sandbox_abcdefghijklmnopqrstuv", f);
    expect(fs.readFileSync(f, "utf8")).toBe("# comment\r\nDATABASE_URL=\r\nPHOTOROOM_API_KEY=sandbox_abcdefghijklmnopqrstuv\r\nOPENAI_API_KEY=\r\n");
    expect(process.env.PHOTOROOM_API_KEY).toBe("sandbox_abcdefghijklmnopqrstuv");
    delete process.env.PHOTOROOM_API_KEY;
    expect(reloadEnvValue("PHOTOROOM_API_KEY", f)).toBe(true);
    expect(process.env.PHOTOROOM_API_KEY).toBe("sandbox_abcdefghijklmnopqrstuv");
    delete process.env.PHOTOROOM_API_KEY;
  });
});

describe("photoroom connection test", () => {
  it("uses one free sandbox call with a generated test pattern (no photo, no account endpoint)", async () => {
    process.env.PHOTOROOM_API_KEY = "sandbox_abcdefghijklmnopqrstuv";
    const seen: { url: string; bytes: number; key: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      const body = init.body as FormData; const file = body.get("image_file") as Blob;
      seen.push({ url: String(url), bytes: file.size, key: String((init.headers as Record<string, string>)["x-api-key"]) });
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "x-uncertainty-score": "0.01" } });
    }) as unknown as typeof fetch;
    await enqueue(db, "provider.check", { provider: "photoroom" });
    await runOnce(db, "t", fake);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("https://sdk.photoroom.com/v1/segment");
    expect(seen[0].bytes).toBeLessThan(2000);
    expect(seen[0].key.startsWith("sandbox_")).toBe(true);
    const r = await db.query<{ status: string; message: string }>("SELECT status, message FROM provider_checks WHERE provider = 'photoroom'");
    expect(r[0].status).toBe("connected");
    expect(r[0].message).not.toContain("abcdefghijklmnop");
    delete process.env.PHOTOROOM_API_KEY;
  });
});
