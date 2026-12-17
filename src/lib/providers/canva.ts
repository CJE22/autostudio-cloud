// Canva Connect API (official). OAuth with PKCE; tokens stay on this computer (data/secrets, never in git or chat).
// Phase 2 only verifies what your account can do: profile + capabilities. Nothing is created in Canva.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir, secret } from "@/lib/env";

export const CANVA_SCOPES = ["profile:read", "design:meta:read", "design:content:read", "design:content:write", "asset:read", "asset:write", "brandtemplate:meta:read"];
export const REDIRECT_URI = "http://127.0.0.1:3000/api/canva/callback";
const TOKEN_URL = "https://api.canva.com/rest/v1/oauth/token";
const API = "https://api.canva.com/rest/v1";

type Tokens = { access_token: string; refresh_token: string; expires_at: number; scope?: string };

function tokenFile() { return path.join(dataDir(), "secrets", "canva.json"); }
export function hasTokens(): boolean { return fs.existsSync(tokenFile()); }
function readTokens(): Tokens | null { try { return JSON.parse(fs.readFileSync(tokenFile(), "utf8")); } catch { return null; } }
function writeTokens(t: Tokens) {
  fs.mkdirSync(path.dirname(tokenFile()), { recursive: true });
  fs.writeFileSync(tokenFile(), JSON.stringify(t), { mode: 0o600 });
}
export function forgetTokens() { try { fs.unlinkSync(tokenFile()); } catch { /* none */ } }

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function startAuth(): { url: string; verifier: string; state: string } {
  const verifier = b64url(crypto.randomBytes(64));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = b64url(crypto.randomBytes(24));
  const q = new URLSearchParams({ code_challenge: challenge, code_challenge_method: "S256", scope: CANVA_SCOPES.join(" "),
    response_type: "code", client_id: secret("CANVA_CLIENT_ID") ?? "", state, redirect_uri: REDIRECT_URI });
  return { url: `https://www.canva.com/api/oauth/authorize?${q}`, verifier, state };
}

async function tokenRequest(f: typeof fetch, body: Record<string, string>): Promise<Tokens> {
  const basic = Buffer.from(`${secret("CANVA_CLIENT_ID")}:${secret("CANVA_CLIENT_SECRET")}`).toString("base64");
  const res = await f(TOKEN_URL, { method: "POST", headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body), signal: AbortSignal.timeout(20000) });
  const j = await res.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
  if (!res.ok || !j.access_token) throw new Error(`Canva token request failed (HTTP ${res.status}${j.error ? `: ${j.error}` : ""})`);
  const t = { access_token: j.access_token, refresh_token: j.refresh_token ?? "", expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000, scope: j.scope };
  writeTokens(t);
  return t;
}

export function exchangeCode(f: typeof fetch, code: string, verifier: string) {
  return tokenRequest(f, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT_URI });
}

async function accessToken(f: typeof fetch): Promise<string> {
  const t = readTokens();
  if (!t) throw new Error("Canva is not connected yet.");
  if (Date.now() < t.expires_at) return t.access_token;
  return (await tokenRequest(f, { grant_type: "refresh_token", refresh_token: t.refresh_token })).access_token;
}

/** What this Canva account can do through the API (read-only calls). */
export async function probe(f: typeof fetch): Promise<{ ok: boolean; message: string; details: Record<string, unknown> }> {
  const token = await accessToken(f);
  const get = async (p: string) => {
    const r = await f(`${API}${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    return { status: r.status, body: await r.json().catch(() => null) as Record<string, unknown> | null };
  };
  const [profile, caps] = await Promise.all([get("/users/me/profile"), get("/users/me/capabilities")]);
  const capabilities = (caps.body?.capabilities as string[] | undefined) ?? [];
  const name = (profile.body?.profile as { display_name?: string } | undefined)?.display_name;
  const ok = profile.status === 200 && caps.status === 200;
  const has = (c: string) => capabilities.includes(c);
  const details = {
    display_name: name ?? null, capabilities, scopes: readTokens()?.scope ?? null,
    available_now: ["Upload photos as assets", "Create designs", "Export designs (PDF/PNG/JPG)", "List and read your designs"],
    needs_capability: { autofill_from_templates: has("autofill"), brand_templates: has("brand_template"), resize: has("resize") },
  };
  const message = ok
    ? `Connected as ${name ?? "your Canva account"}. Capabilities: ${capabilities.length ? capabilities.join(", ") : "none of the premium ones (autofill, brand templates, resize)"}.`
    : `Canva answered HTTP ${profile.status}/${caps.status}.`;
  return { ok, message, details };
}
