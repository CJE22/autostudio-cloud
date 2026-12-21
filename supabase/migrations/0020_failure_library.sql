-- AutoLearn failure library and AutoQuality ground truth.
-- photo_evaluations: what a person (or a documented visual review) found when looking at a result. Kept apart from
-- the owner's approvals: an evaluation never approves anything for delivery.
CREATE TABLE IF NOT EXISTS photo_evaluations (
  id bigserial PRIMARY KEY,
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  version_id uuid REFERENCES photo_versions(id) ON DELETE SET NULL,
  evaluator text NOT NULL,
  status text NOT NULL CHECK (status IN ('edited_ok', 'unchanged_ok', 'not_processed', 'needs_correction', 'manual', 'unsuitable')),
  altered boolean NOT NULL DEFAULT false,      -- a genuine vehicle part was removed, added or changed
  photo_set text NOT NULL DEFAULT 'tuning' CHECK (photo_set IN ('tuning', 'validation')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS photo_evaluations_photo ON photo_evaluations (photo_id, created_at DESC);

-- failure_cases: one row per failure found, with its cause, the engine, the outline evidence, the correction tried,
-- its outcome, and the independent validation and regression results that decided whether it shipped.
CREATE TABLE IF NOT EXISTS failure_cases (
  id bigserial PRIMARY KEY,
  key text UNIQUE NOT NULL,
  photo_id uuid REFERENCES photos(id) ON DELETE SET NULL,
  version_id uuid REFERENCES photo_versions(id) ON DELETE SET NULL,
  category text NOT NULL,
  route text,
  engine text,
  outline jsonb NOT NULL DEFAULT '{}',          -- mask providers, Photoroom uncertainty, independent check
  symptom text NOT NULL,
  cause text,
  correction text,
  outcome text NOT NULL DEFAULT 'open' CHECK (outcome IN ('open', 'fixed', 'partly_fixed', 'not_fixed', 'method_rejected', 'manual_only')),
  validation text,
  regression text,
  photo_set text NOT NULL DEFAULT 'tuning' CHECK (photo_set IN ('tuning', 'validation')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- processing time per job (AutoQuality: time per photograph); set when a worker claims the job
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS started_at timestamptz;
