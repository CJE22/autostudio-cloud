import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { redact } from "@/lib/env";
import { exchangeCode, probe } from "@/lib/providers/canva";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const jar = await cookies();
  const state = jar.get("canva_state")?.value, verifier = jar.get("canva_verifier")?.value;
  const d = await db();
  let status = "error", message = "";
  if (u.searchParams.get("error")) message = `Canva: ${u.searchParams.get("error")}`;
  else if (!state || !verifier || u.searchParams.get("state") !== state) message = "The Canva sign-in could not be verified (state mismatch). Try again.";
  else {
    try {
      await exchangeCode(fetch, String(u.searchParams.get("code")), verifier);
      const r = await probe(fetch);
      status = r.ok ? "connected" : "error"; message = r.message;
      await d.query(`INSERT INTO provider_checks (provider, status, message, details) VALUES ('canva', $1, $2, $3)
        ON CONFLICT (provider) DO UPDATE SET status = EXCLUDED.status, message = EXCLUDED.message, details = EXCLUDED.details, checked_at = now()`,
        [status, redact(message), JSON.stringify(r.details)]);
    } catch (e) { message = e instanceof Error ? e.message : String(e); }
  }
  if (status !== "connected") await d.query(`INSERT INTO provider_checks (provider, status, message) VALUES ('canva', 'error', $1)
    ON CONFLICT (provider) DO UPDATE SET status = 'error', message = EXCLUDED.message, checked_at = now()`, [redact(message)]);
  await d.query("INSERT INTO audit_log (actor, action, target, details) VALUES ('casey', 'canva.connect', 'canva', $1)", [JSON.stringify({ status })]);
  const res = NextResponse.redirect(new URL("/settings", req.url));
  res.cookies.delete({ name: "canva_state", path: "/api/canva" }); res.cookies.delete({ name: "canva_verifier", path: "/api/canva" });
  return res;
}
