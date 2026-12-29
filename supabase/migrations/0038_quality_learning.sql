-- Quality control and learning for the collection tests (29 Dec 2026).
-- photo_analysis: local, free measurements of an original (suitability, compatibility), one row per kind.
-- quality_failures: every failure found (automatically, by the owner, or in a written review), with its cause, the
--   settings used and the corrective action. learned_rules: what was learned from them; each rule can be disabled
--   (undone) and is enabled only after it was tested.
CREATE TABLE IF NOT EXISTS photo_analysis (
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  kind text NOT NULL,
  result jsonb NOT NULL,
  override jsonb,
  measured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (photo_id, kind)
);
CREATE TABLE IF NOT EXISTS learned_rules (
  id text PRIMARY KEY,
  title text NOT NULL,
  kind text NOT NULL,
  scope text NOT NULL DEFAULT 'tests' CHECK (scope IN ('tests', 'production')),
  status text NOT NULL CHECK (status IN ('proposed', 'testing', 'enabled', 'disabled')),
  description text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}',
  history jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS quality_failures (
  id bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK (source IN ('auto', 'owner', 'review')),
  photo_id uuid REFERENCES photos(id) ON DELETE CASCADE,
  version_id uuid REFERENCES photo_versions(id) ON DELETE CASCADE,
  test_id text,
  code text NOT NULL,
  cause text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}',
  corrective_action text,
  rule_id text REFERENCES learned_rules(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'corrected', 'accepted'))
);
CREATE INDEX IF NOT EXISTS quality_failures_test ON quality_failures (test_id);
CREATE INDEX IF NOT EXISTS quality_failures_version ON quality_failures (version_id);
