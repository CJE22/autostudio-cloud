import type { Db } from "@/lib/db";
import { checkpoint, type Job } from "@/lib/jobs/queue";
import { provider } from "@/lib/providers";
import type { ProviderId } from "@/lib/providers/types";
import { redact } from "@/lib/env";

import { PermanentError } from "@/lib/jobs/errors";
import { PHOTO_HANDLERS } from "@/lib/jobs/photo-handlers";
import { SIGLIP_HANDLERS } from "@/lib/jobs/siglip-handlers";
export { PermanentError };

export type Handler = (ctx: { db: Db; job: Job; fetch: typeof fetch }) => Promise<unknown>;

export const HANDLERS: Record<string, Handler> = {
  /** Verifies one integration with a free, read-only call and stores the outcome for the Settings page. */
  async "provider.check"({ db, job, fetch: f }) {
    const id = job.payload.provider as ProviderId;
    const p = provider(id);
    const ready = p.readiness();
    let status: "connected" | "error" | "unavailable", message: string, details: Record<string, unknown> = {};
    if (ready.state === "unavailable" || ready.state === "not_configured" || ready.state === "blocked" || !p.check) {
      status = ready.state === "unavailable" ? "unavailable" : "error";
      message = ready.note;
    } else {
      try {
        const r = await p.check({ db, fetch: f });
        status = r.ok ? "connected" : "error"; message = r.message; details = r.details ?? {};
      } catch (e) {
        status = "error"; message = `Could not reach ${p.name}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    message = redact(message);
    await db.query(
      `INSERT INTO provider_checks (provider, status, message, details, checked_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (provider) DO UPDATE SET status = EXCLUDED.status, message = EXCLUDED.message,
         details = EXCLUDED.details, checked_at = now()`,
      [id, status, message, JSON.stringify(details)]);
    return { status, message };
  },

  /** Exercises the queue end to end with checkpoints (used by tests and the Settings "self-test" button). */
  async "system.selftest"({ db, job }) {
    const steps = Number(job.payload.steps ?? 3);
    const done = Number(job.progress.done ?? 0);
    for (let i = done; i < steps; i++) {
      if (job.payload.failAtStep === i && job.attempts === 1) throw new Error(`planned failure at step ${i}`);
      await checkpoint(db, job.id, { done: i + 1 });
    }
    return { steps, resumedFrom: done };
  },

  /** Copies the original AutoStudio database and imports its dealership research (read-only, $0, no network). */
  async "legacy.import"({ db }) {
    const { importLegacy } = await import("@/lib/legacy/import");
    const r = await importLegacy(db);
    return { dealerships: r.dealerships, listings: r.listings, verified: r.verification.countsMatch };
  },

  /** One region of nationwide discovery (OpenStreetMap, free). Only queued when ongoing discovery is switched on. */
  async "research.discover"({ db, job, fetch: f }) {
    const { discoverRegion } = await import("@/lib/research");
    const { jobAuthorized } = await import("@/lib/research/control");
    const why = await jobAuthorized(db, "research.discover", job.payload); if (why) return { skipped: why };
    const r = await discoverRegion(db, String(job.payload.region), f, Number(job.payload.limit ?? 15));
    return { ...r, added: r.added.length };
  },

  /** Website check of one dealership (robots.txt and terms first). Only runs when website checks are switched on. */
  async "research.check_site"({ db, job, fetch: f }) {
    const { verifyDealer } = await import("@/lib/research");
    const { jobAuthorized, takeDailySlot } = await import("@/lib/research/control");
    const why = await jobAuthorized(db, "research.check_site", job.payload); if (why) return { skipped: why };
    const { researchSettings } = await import("@/lib/research");
    if (!(await takeDailySlot(db, (await researchSettings(db)).sites_per_day))) return { skipped: "today's website-check cap is used up" };
    const { localConvertedModel } = await import("@/lib/photo/independent");
    return verifyDealer(db, String(job.payload.id), f, { modelPath: localConvertedModel(), batch: job.payload.batch ? String(job.payload.batch) : undefined });
  },

  ...PHOTO_HANDLERS,
  ...SIGLIP_HANDLERS,
};
