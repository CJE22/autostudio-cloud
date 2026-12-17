-- Photoroom live free-trial testing: one explicitly approved batch at a time, hard call cap, no retries,
-- automatically switched off when the batch ends.
ALTER TABLE photo_batches ADD COLUMN mode text NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox', 'live_trial'));
ALTER TABLE photo_batches ADD COLUMN calls_used integer NOT NULL DEFAULT 0;   -- reserved BEFORE each call, never given back
ALTER TABLE photo_batches ADD COLUMN calls_done integer NOT NULL DEFAULT 0;   -- calls whose result was saved
ALTER TABLE photo_batches ADD COLUMN account_check jsonb;                      -- Photoroom account as checked at approval
ALTER TABLE photo_batches ADD COLUMN attestation text;                         -- what you confirmed from the dashboard
ALTER TABLE photo_batches ADD COLUMN finished_at timestamptz;
ALTER TABLE photo_batches ADD COLUMN stop_reason text;
ALTER TABLE photo_batches DROP CONSTRAINT photo_batches_status_check;
ALTER TABLE photo_batches ADD CONSTRAINT photo_batches_status_check
  CHECK (status IN ('awaiting_approval', 'approved', 'running', 'declined', 'done', 'stopped'));

-- the single switch for live processing: set only by approving a live-trial batch, cleared when it ends
CREATE TABLE live_trial_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  armed_batch_id uuid REFERENCES photo_batches(id),
  armed_at timestamptz,
  disarmed_at timestamptz,
  last_reason text,
  last_account jsonb,                 -- last free-trial balance check (no key, no photo)
  last_account_at timestamptz
);
INSERT INTO live_trial_state (id) VALUES (true);
ALTER TABLE live_trial_state ENABLE ROW LEVEL SECURITY;
