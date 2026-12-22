-- Website verification log, clearly marked test records, and dealerships added by hand from any source.
CREATE TABLE IF NOT EXISTS research_checks (
  id bigserial PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  batch text,                               -- e.g. 'verification-test-1'
  started_at timestamptz NOT NULL DEFAULT now(),
  ms integer, requests integer, policy text,
  before jsonb, after jsonb, changes jsonb, notes jsonb, error text
);
CREATE INDEX IF NOT EXISTS research_checks_dealer ON research_checks (dealership_id, started_at DESC);
CREATE INDEX IF NOT EXISTS research_checks_batch ON research_checks (batch);

ALTER TABLE dealerships ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;
ALTER TABLE dealerships ADD COLUMN IF NOT EXISTS added_by text;   -- 'openstreetmap', 'original-autostudio', 'manual'
UPDATE dealerships SET added_by = 'original-autostudio' WHERE legacy_id IS NOT NULL AND added_by IS NULL;
CREATE INDEX IF NOT EXISTS dealerships_test ON dealerships (is_test) WHERE is_test;
