// Read-only manifest of one complete gallery (every original photo, in order): routing, triage, the newest result in
// the chosen studio, automated flags, known missing components, reviews and an SHA-256 check of the original file.
// Local only; nothing is sent anywhere. Used to assemble the dealer-view gallery and its counts.
import fs from "node:fs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { abs, sha256 } from "@/lib/photo/storage";
import { routeFor } from "@/lib/photo/routes";

export const dynamic = "force-dynamic";

const num = (n: string) => Number(n.match(/\((\d+)\)/)?.[1] ?? 1e9);

export async function GET(req: Request) {
  const u = new URL(req.url);
  const tag = u.searchParams.get("tag") ?? "";
  const studio = u.searchParams.get("studio") ?? "soft-gray-booth";
  if (!/^gallery:[a-z0-9-]+$/.test(tag) || !/^[a-z0-9-]+$/.test(studio)) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const d = await db();
  const photos = await d.query<{ id: string; original_name: string; original_path: string; sha256: string; width: number; height: number; shot_type: string | null;
    shot_type_source: string | null; triage: Record<string, unknown> | null; screening: { verdict?: string } | null }>(
    "SELECT id, original_name, original_path, sha256, width, height, shot_type, shot_type_source, triage, screening FROM photos WHERE $1 = ANY(tags)", [tag]);
  photos.sort((a, b) => num(a.original_name) - num(b.original_name) || a.original_name.localeCompare(b.original_name));
  const out = [];
  for (const p of photos) {
    let originalOk: boolean | null = null;
    try { originalOk = sha256(fs.readFileSync(abs(p.original_path))) === p.sha256; } catch { originalOk = false; }
    const versions = await d.query<{ id: string; provider: string; path: string; sandbox: boolean; params: Record<string, unknown>; checks: Record<string, unknown>; review: string; created_at: string }>(
      `SELECT DISTINCT ON (provider) id, provider, path, sandbox, params, checks, review, created_at FROM photo_versions
       WHERE photo_id = $1 AND (provider IN ('hybrid-photoroom-shadow', 'interior-background') AND params->>'background' = $2
         OR provider IN ('photoroom-sandbox-hd-shadow-padded'))
       ORDER BY provider, created_at DESC`, [p.id, studio]);
    const masks = await d.query<{ provider: string; created_at: string }>("SELECT provider, created_at FROM masks WHERE photo_id = $1", [p.id]);
    const missing = await d.query<{ component: string; resolved_at: string | null }>("SELECT component, resolved_at FROM missing_components WHERE photo_id = $1", [p.id]);
    const reviews = await d.query<{ verdict: string; flaws: string[]; note: string | null; reviewer: string }>(
      "SELECT r.verdict, r.flaws, r.note, r.reviewer FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id WHERE v.photo_id = $1 ORDER BY r.created_at", [p.id]);
    const oc = (await d.query<{ flags: string[]; iou: number; extra_share: number; missing_share: number }>(
      "SELECT flags, iou, extra_share, missing_share FROM outline_checks WHERE photo_id = $1 ORDER BY (model = 'isnet-general-use') DESC", [p.id]))[0] ?? null;
    const newest = versions.filter((v) => v.provider !== "photoroom-sandbox-hd-shadow-padded").sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    const codes = ((newest?.checks?.flags as { code: string }[] | undefined) ?? []).map((f) => f.code);
    const route = routeFor({ shotType: p.shot_type, typeSource: p.shot_type_source, screening: p.screening?.verdict ?? null,
      triage: (p.triage as { decision?: string } | null)?.decision ?? null, flags: codes, outlineCheck: oc ? oc.flags : null,
      missingParts: missing.filter((m) => !m.resolved_at).length });
    out.push({ route: { id: route.id, review: route.review }, outlineCheck: oc, id: p.id, name: p.original_name, original: p.original_path, originalOk, width: p.width, height: p.height,
      type: p.shot_type, typeSource: p.shot_type_source, triage: p.triage, screening: p.screening?.verdict ?? null,
      masks: masks.map((m) => m.provider), versions, missing, reviews });
  }
  return NextResponse.json({ tag, studio, count: out.length, photos: out });
}
