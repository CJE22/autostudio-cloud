-- One-off exception you authorized for ONE live-trial batch: Photoroom reports the trial's plan name as "unknown".
-- Set only at your approval of that batch, cleared automatically when the batch ends.
ALTER TABLE photo_batches ADD COLUMN unknown_plan_exception boolean NOT NULL DEFAULT false;
