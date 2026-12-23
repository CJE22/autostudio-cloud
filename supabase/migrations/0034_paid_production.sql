-- Paid production with Photoroom: separate from sandbox and live-trial batches. Each paid batch needs your approval,
-- shows its maximum number of calls, can never use more, and runs only with the production key and the subscription
-- you confirmed (any change of plan or allocation at Photoroom stops it).
ALTER TABLE photo_batches DROP CONSTRAINT IF EXISTS photo_batches_mode_check;
ALTER TABLE photo_batches ADD CONSTRAINT photo_batches_mode_check CHECK (mode IN ('sandbox', 'live_trial', 'production'));
ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS unchanged_ids uuid[] NOT NULL DEFAULT '{}';  -- photos delivered unchanged (no call)
ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS client_id uuid;
ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS purpose text;                                -- 'client' or 'portfolio_test'

ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS steps jsonb NOT NULL DEFAULT '{}'::jsonb;    -- photo id -> paid steps
ALTER TABLE photo_batches ADD COLUMN IF NOT EXISTS correction_reason text;                   -- set only for an approved reprocessing

-- every paid call, claimed before it is sent. A photo's step is never paid twice by accident: a later attempt is
-- possible only in a correction batch you approve explicitly (attempt 2, 3, ...).
CREATE TABLE IF NOT EXISTS production_calls (
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  step text NOT NULL,
  attempt integer NOT NULL DEFAULT 1,
  batch_id uuid NOT NULL REFERENCES photo_batches(id),
  version_id uuid,
  mask_id uuid,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  error text,
  PRIMARY KEY (photo_id, step, attempt)
);
