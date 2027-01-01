// Client workspaces: galleries, what still needs processing, deliveries, agreements and payments.
import type { Db } from "@/lib/db";

export async function clientList(db: Db, test = false) {
  return db.query<{ id: string; name: string; status: string; city: string | null; state: string | null; photos: number; waiting: number; last_delivery: string | null; outstanding: number; monthly: number }>(
    `SELECT c.id, x.name, c.status, x.city, x.state,
       (SELECT count(*)::int FROM photos p WHERE p.client_id = c.id) photos,
       (SELECT count(*)::int FROM photos p WHERE p.client_id = c.id AND p.shot_type = 'exterior' AND (p.shot_type_source = 'manual' OR COALESCE(p.shot_type_confidence, 0) >= 0.8)
          AND NOT EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND (v.provider = 'photoroom-native' OR v.provider LIKE 'photoroom-%-padded' OR v.provider IN ('original-unchanged', 'simulated')))) waiting,
       (SELECT max(delivered_at) FROM deliveries d WHERE d.client_id = c.id) last_delivery,
       COALESCE((SELECT sum(amount_usd) FROM invoices i WHERE i.client_id = c.id AND i.paid_at IS NULL AND i.status <> 'void'), 0)::float outstanding,
       COALESCE((SELECT sum(price_usd) FROM service_agreements a WHERE a.client_id = c.id AND a.interval = 'month' AND (a.ends_on IS NULL OR a.ends_on >= current_date)), 0)::float monthly
     FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE x.is_test = $1 AND NOT (c.preferences ? 'demo_record') ORDER BY c.status = 'ended', x.name`, [test]);
}

export async function clientWorkspace(db: Db, id: string) {
  const [c] = await db.query<{ id: string; dealership_id: string; status: string; is_test: boolean; preferences: Record<string, string>; branding: Record<string, string>; name: string; website: string | null;
    phone: string | null; email: string | null; city: string | null; state: string | null; decision_maker: string | null }>(
    `SELECT c.id, c.dealership_id, c.status, c.preferences, c.branding, x.is_test, x.name, x.website, x.phone, x.email, x.city, x.state, x.decision_maker
     FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.id = $1`, [id]);
  if (!c) return null;
  const [galleries, deliveries, agreements, invoices, perms] = await Promise.all([
    db.query<{ tag: string; photos: number; exterior: number; processed: number; approved: number; waiting: number; unconfirmed: number; added: string }>(
      `SELECT t tag, count(*)::int photos, count(*) FILTER (WHERE p.shot_type = 'exterior')::int exterior,
         count(*) FILTER (WHERE EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND (v.provider IN ('photoroom-native', 'simulated') OR v.provider LIKE 'photoroom-%-padded')))::int processed,
         count(*) FILTER (WHERE EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND v.review = 'approved' AND NOT v.sandbox))::int approved,
         count(*) FILTER (WHERE p.shot_type = 'exterior' AND (p.shot_type_source = 'manual' OR COALESCE(p.shot_type_confidence, 0) >= 0.8) AND NOT EXISTS (SELECT 1 FROM photo_versions v WHERE v.photo_id = p.id AND (v.provider = 'photoroom-native' OR v.provider LIKE 'photoroom-%-padded' OR v.provider IN ('original-unchanged', 'simulated'))))::int waiting,
         count(*) FILTER (WHERE NOT (p.shot_type IS NOT NULL AND (p.shot_type_source = 'manual' OR COALESCE(p.shot_type_confidence, 0) >= 0.8)))::int unconfirmed,
         min(p.created_at)::text added
       FROM photos p, unnest(p.tags) t WHERE p.client_id = $1 AND t LIKE 'gallery:%' GROUP BY t ORDER BY min(p.created_at) DESC`, [id]),
    db.query<{ id: string; gallery_tag: string; photos: number; note: string | null; delivered_at: string }>("SELECT * FROM deliveries WHERE client_id = $1 ORDER BY delivered_at DESC LIMIT 50", [id]),
    db.query<{ id: string; plan: string; price_usd: number; interval: string; starts_on: string | null; ends_on: string | null }>("SELECT id, plan, price_usd::float price_usd, interval, starts_on::text, ends_on::text FROM service_agreements WHERE client_id = $1 ORDER BY created_at DESC", [id]),
    db.query<{ id: string; description: string | null; amount_usd: number; status: string; issued_at: string | null; paid_at: string | null; due_at: string | null }>(
      "SELECT id, description, amount_usd::float amount_usd, status, issued_at, paid_at, due_at FROM invoices WHERE client_id = $1 ORDER BY created_at DESC LIMIT 50", [id]),
    db.query<{ scope: string; granted: boolean; evidence: string }>("SELECT DISTINCT ON (scope) scope, granted, evidence FROM permissions WHERE dealership_id = $1 ORDER BY scope, recorded_at DESC", [c.dealership_id]),
  ]);
  return { c, galleries, deliveries, agreements, invoices, perms };
}
