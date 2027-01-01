// The simple sales pipeline shown in the interface, derived from what is already recorded (pipeline step,
// Photoroom permission, demonstrations). Nothing new is stored, so nothing can drift out of step.
import type { Db } from "@/lib/db";

export const STAGES = [
  ["new", "New prospect"], ["contacted", "Contacted"], ["interested", "Interested"], ["permission", "Permission received"],
  ["demo_prepared", "Demo prepared"], ["demo_delivered", "Demo delivered"], ["negotiating", "Negotiating"], ["closed", "Won or lost"],
] as const;
export type Stage = (typeof STAGES)[number][0];

export type StageInput = { id: string; pipeline: string; phone: string | null; next_follow_up: string | null };
export type StageInfo = { stage: Stage; won?: boolean; next: string };

export async function stageContext(db: Db) {
  const perms = new Set((await db.query<{ dealership_id: string }>(
    "SELECT DISTINCT ON (dealership_id) dealership_id, granted FROM permissions WHERE scope = 'external_ai' ORDER BY dealership_id, recorded_at DESC"))
    .filter((r) => (r as unknown as { granted: boolean }).granted).map((r) => r.dealership_id));
  const { demoAuth } = await import("@/lib/demos");
  const demos = (await demoAuth(db))?.dealers ?? {};
  return { perms, demos };
}

export function salesStage(p: StageInput, ctx: Awaited<ReturnType<typeof stageContext>>): StageInfo {
  const fu = p.next_follow_up ? new Date(p.next_follow_up) : null;
  const due = fu ? ` (${fu.getTime() < Date.now() ? "overdue since " : "due "}${fu.toLocaleDateString(undefined, { month: "short", day: "numeric" })})` : "";
  if (p.pipeline === "converted") return { stage: "closed", won: true, next: "Won. Plan their first photography job." };
  if (p.pipeline === "not_interested") return { stage: "closed", won: false, next: "Lost. No action; revisit in a few months." };
  if (p.pipeline === "proposal_sent") return { stage: "negotiating", next: `Follow up on the proposal${due}.` };
  const demo = ctx.demos[p.id];
  if (demo?.approvedAt) return { stage: "demo_delivered", next: `Ask what they thought of the demonstration and send a proposal${due}.` };
  if (demo) return { stage: "demo_prepared", next: "Review and approve the demonstration (Create demonstration → step 8), then send it yourself." };
  if (ctx.perms.has(p.id)) return { stage: "permission", next: "Click Create demonstration and add the photos they sent you." };
  if (p.pipeline === "interested") return { stage: "interested", next: "Ask for their written OK to use their photos and process them through Photoroom." };
  if (p.pipeline === "contacted" || p.pipeline === "follow_up") return { stage: "contacted", next: fu ? `Follow up${due}.` : "Call again, or send the free-sample email." };
  return { stage: "new", next: p.phone ? `Call ${p.phone} with the script on their page.` : "Find a phone number on their website, then call." };
}
