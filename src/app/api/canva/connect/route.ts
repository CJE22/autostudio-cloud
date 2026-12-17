import { NextResponse } from "next/server";
import { isSet } from "@/lib/env";
import { startAuth } from "@/lib/providers/canva";

export const dynamic = "force-dynamic";

/** Starts Canva's sign-in/consent page. You approve access in Canva; nothing is shared until you do. */
export async function GET(req: Request) {
  if (!isSet("CANVA_CLIENT_ID") || !isSet("CANVA_CLIENT_SECRET")) return NextResponse.redirect(new URL("/settings", req.url));
  const { url, verifier, state } = startAuth();
  const res = NextResponse.redirect(url);
  const opts = { httpOnly: true, sameSite: "lax" as const, path: "/api/canva", maxAge: 600 };
  res.cookies.set("canva_verifier", verifier, opts);
  res.cookies.set("canva_state", state, opts);
  return res;
}
