// AutoQuality report (read-only, local): editing success by photo category and route, kept apart from photos that
// were correctly returned unchanged; vehicle preservation; false approvals and false rejections of the automatic
// verdict; manual intervention; processing time; outside calls and estimated cost. Ground truth = photo_evaluations.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { qualityMetrics } from "@/lib/photo/quality";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return NextResponse.json(await qualityMetrics(await db(), new URL(req.url).searchParams.get("tag")));
}
