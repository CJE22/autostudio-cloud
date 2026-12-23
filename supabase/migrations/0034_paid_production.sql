-- Paid production with Photoroom: separate from sandbox and live-trial batches. Each paid batch needs your approval,
-- shows its maximum number of calls, can never use more, and runs only with the production key and the subscription
-- you confirmed (any change of plan or allocation at Photoroom stops it).
ALTER TABLE photo_batches DROP CONSTRAINT IF EXISTS photo_batches_mode_check;
ALTER TABLE photo_batches ADD CONSTRAINT photo_batches_mode_check CHECK (mode IN ('sandbox', 'live_trial', 'production'));
ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS unchanged_ids uuid[] NOT NULL DEFAULT '{}';  -- photos delivered unchanged (no call)
ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS client_id uuid;
ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS purpose text;                                -- 'client' or 'portfolio_test'

-- a photo is never sent twice in paid production (any batch): one row per photo, claimed before the call
CREATE TABLE IF NOT EXISTS production_calls (
  photo_id uuid PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES photo_batches(id),
  version_id uuid,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  error text
);
