-- A sandbox call is reserved (state in_flight) just before it is sent and settled when the answer arrives. If the
-- computer sleeps or restarts in between, the outcome is uncertain: the reservation is kept as 'uncertain' and
-- COUNTED against the free allowance (conservative), and the job only re-sends if no result was saved.
ALTER TABLE usage_events ADD COLUMN state text NOT NULL DEFAULT 'done';
CREATE INDEX usage_events_inflight ON usage_events (job_id) WHERE state <> 'done';
