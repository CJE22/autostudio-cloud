// Photography economics: what was supplied, what needed editing, what was correctly left unchanged, what it cost
// (API calls, subscription, your time) and what it earned. Measured values come from this PC's records; anything
// else is an assumption and labelled as such. Not every photo needs a paid call: interiors and details are delivered
// as photographed.
import type { Db } from "@/lib/db";

export const MIN_N = 20;                // fewer measurements than this are shown as "not enough yet"
export const PRICING_TEST = { pricePerVehicle: 15, photosPerVehicle: 20 };
export const ASSUME = { subscription: 100, includedCalls: 1000, exteriorShare: 0.6, reviewSecondsPerPhoto: 20 };

export interface Metric { value: number | null; n: number; measured: boolean; note: string }
const m = (value: number | null, n: number, note: string): Metric => ({ value: n >= MIN_N ? value : null, n, measured: n >= MIN_N, note });
const REAL = "NOT EXISTS (SELECT 1 FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.id = p.client_id AND x.is_test)";

export async function efficiency(db: Db) {
  const [sup, calls, rev, money, shareRows, plan] = await Promise.all([
    db.query<{ supplied: number; edited: number; unchanged: number; waiting: number }>(`SELECT count(*)::int supplied,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND NOT v.sandbox AND v.provider = 'photoroom-native'))::int edited,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND v.provider = 'original-unchanged' AND v.review = 'approved'))::int unchanged,
       count(*) FILTER (WHERE p.shot_type = 'exterior' AND NOT EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND NOT v.sandbox AND v.provider IN ('photoroom-native', 'original-unchanged')))::int waiting
       FROM photos p WHERE p.client_id IS NOT NULL AND ${REAL}`),
    db.query<{ paid: number; paid_month: number; sandbox_month: number }>(`SELECT
       COALESCE(sum(units) FILTER (WHERE ok AND NOT sandbox AND operation = 'production.edit'), 0)::int paid,
       COALESCE(sum(units) FILTER (WHERE ok AND NOT sandbox AND operation = 'production.edit' AND created_at >= date_trunc('month', now())), 0)::int paid_month,
       COALESCE(sum(units) FILTER (WHERE ok AND sandbox AND created_at >= date_trunc('month', now())), 0)::int sandbox_month FROM usage_events WHERE provider = 'photoroom'`),
    db.query<{ n: number; ok: number; corr: number; ms: number | null; timed: number; med: number | null }>(`SELECT count(*)::int n,
       count(*) FILTER (WHERE r.verdict = 'acceptable')::int ok, count(*) FILTER (WHERE r.verdict = 'needs_correction')::int corr,
       sum(r.review_ms)::float ms, count(r.review_ms)::int timed, percentile_cont(0.5) WITHIN GROUP (ORDER BY r.review_ms)::int med
       FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id WHERE NOT v.sandbox`),
    db.query<{ revenue: number; revenue_month: number; expenses: number; expenses_month: number; photoroom_month: number }>(`SELECT
       (SELECT COALESCE(sum(i.amount_usd) FILTER (WHERE i.paid_at IS NOT NULL), 0)::float FROM invoices i JOIN clients c ON c.id = i.client_id JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test AND NOT i.livemode) revenue,
       (SELECT COALESCE(sum(i.amount_usd) FILTER (WHERE i.paid_at >= date_trunc('month', now())), 0)::float FROM invoices i JOIN clients c ON c.id = i.client_id JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test AND NOT i.livemode) revenue_month,
       (SELECT COALESCE(sum(amount_usd), 0)::float FROM expenses) expenses,
       (SELECT COALESCE(sum(amount_usd) FILTER (WHERE spent_on >= date_trunc('month', now())), 0)::float FROM expenses) expenses_month,
       (SELECT COALESCE(sum(amount_usd) FILTER (WHERE spent_on >= date_trunc('month', now()) AND (category ILIKE '%photoroom%' OR description ILIKE '%photoroom%')), 0)::float FROM expenses) photoroom_month`),
    db.query<{ ext: number; n: number }>("SELECT count(*) FILTER (WHERE shot_type = 'exterior')::int ext, count(*)::int n FROM photos WHERE shot_type IS NOT NULL AND (shot_type_source = 'manual' OR shot_type_confidence >= 0.8)"),
    db.query<{ value: { monthly_price_usd?: number; subscription?: number } }>("SELECT value FROM app_settings WHERE key = 'photoroom_production'"),
  ]);
  const s = sup[0], c = calls[0], r = rev[0], mo = money[0], sh = shareRows[0];
  const p = plan[0]?.value ?? {};
  const subscription = p.monthly_price_usd ?? ASSUME.subscription, included = p.subscription ?? ASSUME.includedCalls;
  const exteriorShare = m(sh.n ? sh.ext / sh.n : null, sh.n, "share of your photos that are exteriors (the ones that need a paid call)");
  const reviewTime = m(r.med, r.timed, "median time you spend deciding on one result");
  const acceptable = m(r.n ? r.ok / r.n : null, r.n, "share of reviewed results acceptable without correction");
  const share = exteriorShare.value ?? ASSUME.exteriorShare;
  const callsPerVehicle = PRICING_TEST.photosPerVehicle * share;
  const callCost = subscription / included;             // what one included call is worth when the subscription is fully used
  const apiPerVehicle = callsPerVehicle * callCost;
  const reviewMinPerVehicle = (PRICING_TEST.photosPerVehicle * ((reviewTime.value ?? ASSUME.reviewSecondsPerPhoto * 1000) / 1000)) / 60;
  return {
    supplied: s.supplied, edited: s.edited, unchanged: s.unchanged, waiting: s.waiting,
    paidCalls: c.paid, paidCallsMonth: c.paid_month, sandboxCallsMonth: c.sandbox_month,
    subscription: { monthly: subscription, included, confirmed: !!p.monthly_price_usd, recordedThisMonth: mo.photoroom_month },
    labor: { reviews: r.n, corrections: r.corr, hours: r.ms ? r.ms / 3600000 : 0, timed: r.timed, reviewTime, acceptable },
    money: { revenue: mo.revenue, revenueMonth: mo.revenue_month, expenses: mo.expenses, expensesMonth: mo.expenses_month, profit: mo.revenue - mo.expenses, profitMonth: mo.revenue_month - mo.expenses_month },
    pricingTest: {
      ...PRICING_TEST, exteriorShare, callsPerVehicle, callCost, apiPerVehicle, reviewMinPerVehicle, marginPerVehicle: PRICING_TEST.pricePerVehicle - apiPerVehicle,
      breakEvenVehicles: Math.ceil(subscription / PRICING_TEST.pricePerVehicle),   // the subscription is a fixed monthly cost
      vehiclesPerSubscription: Math.floor(included / Math.max(1, callsPerVehicle)),
      basis: [
        `${Math.round(share * 100)}% of photos need a paid call (${exteriorShare.measured ? `measured on ${sh.n} of your photos` : "assumed"}); interiors and details are delivered unchanged`,
        `each call worth $${callCost.toFixed(2)} ($${subscription}/month for ${included} calls${p.monthly_price_usd ? ", your confirmed plan" : ", Photoroom's published Plus price; not bought yet"})`,
        `review ${reviewTime.measured ? `${Math.round((reviewTime.value ?? 0) / 1000)} s per photo (measured)` : `${ASSUME.reviewSecondsPerPhoto} s per photo (assumed)`}`,
      ],
    },
  };
}
