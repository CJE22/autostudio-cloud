// Source-photo check. Runs locally ($0) on an outline we already have (Photoroom sandbox outline first) and stores a
// plain verdict on the photo: suitable / review / retake. "retake" photos are never offered for paid processing.
import fs from "node:fs";
import type { Db } from "@/lib/db";
import { abs } from "@/lib/photo/storage";

export type Screening = { verdict: "suitable" | "review" | "retake"; issues: { code: string; severity: string; label: string; detail?: string; source: string }[];
  metrics: Record<string, unknown>; maskProvider?: string; at?: string };

export const SCREEN_TEXT: Record<Screening["verdict"], string> = {
  suitable: "Photo suitable", review: "Photo OK, please check", retake: "Retake photo",
};

/** The outline used for the check: the free Photoroom sandbox outline first, else any other stored outline. */
export async function bestOutline(db: Db, photoId: string): Promise<{ path: string; provider: string } | null> {
  const masks = await db.query<{ path: string; provider: string }>("SELECT path, provider FROM masks WHERE photo_id = $1 ORDER BY (provider = 'photoroom') DESC, created_at DESC", [photoId]);
  for (const m of masks) if (fs.existsSync(abs(m.path))) return m;
  return null;
}

export async function screenPhotoById(db: Db, photoId: string, outline?: { path: string; provider: string } | null): Promise<Screening | null> {
  const { engineCall } = await import("@/lib/photo/pool");
  const p = (await db.query<{ original_path: string }>("SELECT original_path FROM photos WHERE id = $1", [photoId]))[0];
  if (!p) return null;
  const o = outline ?? await bestOutline(db, photoId);
  if (!o) return null;
  const r = await engineCall<Screening>("screenFiles", { originalPath: abs(p.original_path), maskPath: abs(o.path) });
  const s: Screening = { ...r, maskProvider: o.provider, at: new Date().toISOString() };
  await db.query("UPDATE photos SET screening = $2, screened_at = now() WHERE id = $1", [photoId, JSON.stringify(s)]);
  return s;
}
