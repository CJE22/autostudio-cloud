-- Imported saved prospects get the same preparation as newly saved ones: "Ready to contact" when a phone number
-- is known, and a first call task (only where no open task exists).
UPDATE dealerships SET pipeline = 'ready' WHERE pipeline = 'new' AND phone IS NOT NULL;
INSERT INTO tasks (dealership_id, title, due_at)
SELECT x.id, CASE WHEN x.phone IS NOT NULL THEN 'Call ' || x.name || ' (script on the prospect page)' ELSE 'Find a phone number for ' || x.name END, now()
FROM dealerships x WHERE x.pipeline IN ('new', 'ready') AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.dealership_id = x.id AND t.done_at IS NULL);
