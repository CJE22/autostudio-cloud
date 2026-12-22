import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stats } from "@/lib/jobs/queue";

export const dynamic = "force-dynamic";

export async function GET() {
  const t = Date.now();
  try {
    const d = await db();
    await d.query("SELECT 1");
    return NextResponse.json({ ok: true, database: d.mode, db_ms: Date.now() - t, node: process.versions.node, jobs: await stats(d) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message.slice(0, 200) : "error" }, { status: 503 });
  }
}
