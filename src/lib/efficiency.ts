// Photography efficiency: what a completed vehicle costs in time and API credits. Measured values come from this
// PC's own records; everything else is an assumption, labelled as such. Nothing is shown as measured until there
// are enough results to mean something.
import type { Db } from "@/lib/db";

export const MIN_N = 20;                 // fewer measurements than this are shown as "not enough yet"
export const ASSUME = {
  pricePerCall: 0.10,                    // Photoroom Plus edit call (production, not sandbox); basic remove-background is $0.02
  photosPerVehicle: 20,                  // used only when dealers' own listings have not been measured
  callsPerPhoto: 1,                      // native Photoroom: one edit call per photo
};

export interface Metric { value: number | null; n: number; measured: boolean; note: string }
const m = (value: number | null, n: number, note: string): Metric => ({ value: n >= MIN_N ? value : null, n, measured: n >= MIN_N, note });

export async function efficiency(db: Db) {
  const [proc, calls, rev, photosPer, inv] = await Promise.all([
    db.query<{ med: number | null; n: number }>(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at) * 1000)::int med, count(*)::int n
       FROM jobs WHERE status = 'succeeded' AND kind IN ('photo.sandbox_full', 'photo.native_compose', 'photo.segment') AND started_at IS NOT NULL AND finished_at IS NOT NULL AND EXISTS (SELECT 1 FROM usage_events u WHERE u.job_id = jobs.id AND u.ok)`),
    // native workflow only: the one Photoroom edit call per photo (comparison and experiment calls are not counted)
    db.query<{ units: number; photos: number }>(`SELECT COALESCE(sum(u.units), 0)::int units, count(DISTINCT j.payload->>'photoId')::int photos
       FROM usage_events u JOIN jobs j ON j.id = u.job_id WHERE u.provider = 'photoroom' AND u.ok AND u.operation = 'sandbox.full_test'`),
    db.query<{ n: number; ok: number; corr: number; med: number | null; corr_med: number | null; timed: number; corr_timed: number }>(`SELECT count(*)::int n,
       count(*) FILTER (WHERE verdict = 'acceptable')::int ok, count(*) FILTER (WHERE verdict = 'needs_correction')::int corr,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY review_ms)::int med, count(review_ms)::int timed,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY review_ms) FILTER (WHERE verdict = 'needs_correction')::int corr_med,
       count(review_ms) FILTER (WHERE verdict = 'needs_correction')::int corr_timed FROM version_reviews`),
    db.query<{ med: number | null; n: number }>(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY photo_count)::float med, count(*)::int n FROM dealer_listings WHERE photo_count > 0`),
    db.query<{ med: number | null; n: number }>(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY inventory_size)::float med, count(*)::int n FROM dealerships
       WHERE NOT is_test AND inventory_size IS NOT NULL AND (pipeline IS NOT NULL OR stage = 'saved')`),
  ]);
  const p = proc[0], c = calls[0], r = rev[0], ph = photosPer[0], iv = inv[0];
  const out = {
    processing: m(p.med, p.n, "median time from start to finish of a Photoroom processing job on this PC"),
    callsPerPhoto: m(c.photos ? c.units / c.photos : null, c.photos, "Photoroom calls per photo in the native workflow (sandbox, $0; comparison experiments not counted)"),
    reviewTime: m(r.med, r.timed, "median time you spent deciding on one result"),
    correctionTime: m(r.corr_med, r.corr_timed, "median review time when a result needed correction"),
    acceptable: m(r.n ? r.ok / r.n : null, r.n, "share of reviewed results acceptable without correction"),
    photosPerVehicle: m(ph.med, ph.n, "median photos per vehicle on dealers' own listings"),
    inventory: m(iv.med, iv.n, "median inventory of your saved prospects"),
  };
  const photos = out.photosPerVehicle.value ?? ASSUME.photosPerVehicle;
  const cpp = out.callsPerPhoto.value ?? ASSUME.callsPerPhoto;
  const perVehicle = photos * cpp * ASSUME.pricePerCall;
  const vehicles = out.inventory.value ?? (iv.n ? iv.med : null);
  return {
    ...out,
    estimate: {
      perVehicle, perInventory: vehicles != null ? perVehicle * vehicles : null, vehicles,
      basis: [
        `${photos} photos per vehicle (${out.photosPerVehicle.measured ? "measured" : "assumed"})`,
        `${Math.round(cpp * 100) / 100} Photoroom call${cpp === 1 ? "" : "s"} per photo (${out.callsPerPhoto.measured ? "measured" : "assumed"})`,
        `$${ASSUME.pricePerCall.toFixed(2)} per production call (assumed from Photoroom's published Plus price; you pay $0 today in the sandbox)`,
        vehicles != null ? `${Math.round(vehicles)} vehicles per inventory (${out.inventory.measured ? "measured" : `only ${iv.n} saved prospects, treat as rough`})` : "inventory size unknown",
      ],
      reviewMinutesPerVehicle: out.reviewTime.value != null ? (out.reviewTime.value * photos) / 60000 : null,
    },
  };
}
