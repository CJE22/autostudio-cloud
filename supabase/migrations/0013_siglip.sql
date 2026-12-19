-- Optional local photo-type recognition (SigLIP). Image embeddings are cached so each photo is analysed once.
CREATE TABLE photo_embeddings (
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  model text NOT NULL,
  embedding real[] NOT NULL,
  ms integer, cpu_ms integer, loop_delay_ms real,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (photo_id, model)
);
CREATE TABLE classifier_benchmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model text NOT NULL,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- download approved by the owner on 2026-12-19 (one-time download of the pinned model files, ~211 MB);
-- enabled = false: SigLIP suggestions are NOT used for photo types until the benchmark has been reviewed
INSERT INTO app_settings (key, value) VALUES ('siglip', '{"download_approved": true, "enabled": false}')
ON CONFLICT (key) DO NOTHING;
