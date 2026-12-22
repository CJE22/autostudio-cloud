-- First verification runs: some inventory counts were replaced by smaller, less reliable numbers (a loose "N vehicles"
-- text match, and the first page of a paginated inventory). Restore the earliest recorded count where the current one
-- is smaller and came from a first-page count or dropped by more than half. The verification log keeps all values.
UPDATE dealerships x SET inventory_size = (c.before->>'inventory_size')::int,
  inventory_source = COALESCE(c.before->>'inventory_source', x.inventory_source)
FROM (SELECT DISTINCT ON (dealership_id) dealership_id, before FROM research_checks
      WHERE (before->>'inventory_size') IS NOT NULL ORDER BY dealership_id, started_at) c
WHERE c.dealership_id = x.id AND x.inventory_size IS NOT NULL
  AND x.inventory_size < (c.before->>'inventory_size')::int
  AND (x.inventory_source LIKE '%first inventory page%' OR x.inventory_size < (c.before->>'inventory_size')::int * 0.5);
