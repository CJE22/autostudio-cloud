// A client's saved branding and the rules for using it.
import fs from "node:fs";
import type { Db } from "@/lib/db";
import { DEFAULT_BRANDING, logoPath, type Branding } from "@/lib/photo/brand";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";

export async function clientBranding(db: Db, clientId: string) {
  const r = (await db.query<{ branding: Branding | null; dealership_id: string }>("SELECT branding, dealership_id FROM clients WHERE id = $1", [clientId]))[0];
  if (!r) return null;
  const b: Branding = { ...DEFAULT_BRANDING, ...(r.branding ?? {}) };
  if (!b.style) b.style = "none";
  const logo = fs.existsSync(logoPath(clientId)) ? logoPath(clientId) : null;
  // branding is used only with the dealer's recorded permission to use their branding
  const perm = (await db.query<{ granted: boolean }>("SELECT granted FROM permissions WHERE dealership_id = $1 AND scope = 'branding' ORDER BY recorded_at DESC LIMIT 1", [r.dealership_id]))[0];
  return { b, logo, authorized: !!perm?.granted, dealershipId: r.dealership_id };
}

/** The flat studio colour of a native exterior result (where empty background can be measured), else null. */
export function flatBackground(provider: string | null, background: string | null, shotType: string | null): string | null {
  if (provider !== "photoroom-native" || !background || !(shotType === "exterior" || shotType === "mixed")) return null;
  return SIMPLE_BACKGROUNDS[background]?.color ?? null;
}
