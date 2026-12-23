-- Inventory history: every count a dealership has had, where it came from and when, so a new website reading never
-- silently overwrites an earlier figure. Significant changes carry a flag that says whether they are confirmed or
-- still uncertain.
CREATE TABLE IF NOT EXISTS inventory_history (
  id bigserial PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  count integer,
  source text,
  method text NOT NULL,
  note text,
  observed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_history_dealer ON inventory_history (dealership_id, observed_at DESC);
ALTER TABLE dealerships ADD COLUMN IF NOT EXISTS inventory_flag jsonb;

-- 1. the figure on record before the first website check (from the original AutoStudio)
INSERT INTO inventory_history (dealership_id, count, source, method, observed_at)
SELECT DISTINCT ON (c.dealership_id) c.dealership_id, (c.before->>'inventory_size')::int, c.before->>'inventory_source',
       'on record in the original AutoStudio', LEAST(x.created_at, c.started_at - interval '1 second')
FROM research_checks c JOIN dealerships x ON x.id = c.dealership_id
WHERE c.before->>'inventory_size' IS NOT NULL
ORDER BY c.dealership_id, c.started_at;

-- 2. each change a website check made
INSERT INTO inventory_history (dealership_id, count, source, method, observed_at)
SELECT c.dealership_id, (c.after->>'inventory_size')::int, c.after->>'inventory_source',
       CASE WHEN c.after->>'inventory_source' ILIKE '%number stated%' THEN 'stated on the dealer''s inventory page'
            WHEN c.after->>'inventory_source' ILIKE '%first inventory page%' THEN 'vehicles on the first inventory page (may be more)'
            ELSE 'website check' END, c.started_at
FROM research_checks c WHERE c.changes ? 'inventory_size' AND c.after->>'inventory_size' IS NOT NULL;

-- 3. counts put back by the 22 Dec correction (0029) appear as their own entry
INSERT INTO inventory_history (dealership_id, count, source, method, note, observed_at)
SELECT x.id, x.inventory_size, x.inventory_source, 'correction', 'Earlier count restored: a first-page or loose text reading had lowered it.', now()
FROM dealerships x
JOIN LATERAL (SELECT count FROM inventory_history h WHERE h.dealership_id = x.id ORDER BY observed_at DESC, id DESC LIMIT 1) last ON true
WHERE x.inventory_size IS DISTINCT FROM last.count;

-- 4. dealerships never checked: their single figure on record
INSERT INTO inventory_history (dealership_id, count, source, method, observed_at)
SELECT x.id, x.inventory_size, x.inventory_source, 'on record in the original AutoStudio', x.created_at
FROM dealerships x WHERE x.inventory_size IS NOT NULL AND NOT EXISTS (SELECT 1 FROM inventory_history h WHERE h.dealership_id = x.id);

-- 5. flag significant changes (below 60% or above 167% of the earlier figure, and at least 10 vehicles apart)
UPDATE dealerships x SET inventory_flag = jsonb_build_object(
    'status', CASE WHEN x.inventory_source ILIKE '%number stated%' THEN 'stated' ELSE 'uncertain' END,
    'from', f.count, 'to', x.inventory_size, 'from_at', f.observed_at, 'at', now(),
    'note', CASE WHEN x.inventory_source ILIKE '%number stated%'
      THEN 'The dealer''s own inventory page states this total. Not yet confirmed by hand.'
      ELSE 'Uncertain: the reading may be incomplete. Check by hand.' END)
FROM (SELECT DISTINCT ON (dealership_id) dealership_id, count, observed_at FROM inventory_history ORDER BY dealership_id, observed_at, id) f
WHERE f.dealership_id = x.id AND f.count > 0 AND x.inventory_size IS NOT NULL
  AND abs(x.inventory_size - f.count) >= 10 AND (x.inventory_size < f.count * 0.6 OR x.inventory_size > f.count * 1.67);

-- 6. the five changes checked by hand on 23 Dec 2026: each site's own inventory page states the current total across
--    all its pages (pre-owned vehicles). The earlier figures came from the original AutoStudio's research.
WITH confirmed (dom, n, note) AS (VALUES
  ('platinumautoplaza.com', 55, 'Confirmed by hand 23 Dec: the used-inventory page states 55 results across 3 pages. The earlier 132 matched the 132 listing links collected over time, which include vehicles since sold.'),
  ('gerald-autosales.com', 47, 'Confirmed by hand 23 Dec: the inventory page states 47 results across 2 pages (pre-owned). The earlier 102 matched the ~103 listing links collected over time.'),
  ('autopalacecolumbus.com', 160, 'Confirmed by hand 23 Dec: the inventory page states 160 results across 7 pages (one location). The earlier 308 was not reproducible on the site.'),
  ('texasautospot.com', 108, 'Confirmed by hand 23 Dec: the inventory page states 108 vehicles across 3 pages (at least one listing looks sold). The earlier 38 matched only the 38 listing links collected, a partial count.'),
  ('bestdealautogroup.com', 157, 'Confirmed by hand 23 Dec: the inventory page states 157 results, covering both the El Paso and Las Cruces locations. The earlier 214 was not reproducible.'))
UPDATE dealerships x SET inventory_flag = jsonb_build_object('status', 'confirmed', 'from', (SELECT h.count FROM inventory_history h WHERE h.dealership_id = x.id ORDER BY h.observed_at, h.id LIMIT 1), 'to', c.n, 'at', now(), 'note', c.note),
  inventory_size = c.n
FROM confirmed c WHERE lower(x.domain) IN (c.dom, 'www.' || c.dom);

INSERT INTO inventory_history (dealership_id, count, source, method, note, observed_at)
SELECT x.id, x.inventory_size, x.inventory_source, 'confirmed by hand', x.inventory_flag->>'note', now()
FROM dealerships x WHERE x.inventory_flag->>'status' = 'confirmed';
