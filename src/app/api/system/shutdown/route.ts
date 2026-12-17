import { NextResponse } from "next/server";
import { shutdown } from "@/lib/lifecycle";

export const dynamic = "force-dynamic";

/** Clean stop (used by "Stop AutoStudio Cloud"). Requires a custom header, which browsers cannot send cross-site
 *  without a CORS preflight this server never approves - so other websites cannot stop the app. */
export async function POST(req: Request) {
  if (req.headers.get("x-autostudio") !== "stop") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  setTimeout(() => { void shutdown("stop requested"); }, 100);
  return NextResponse.json({ ok: true });
}
