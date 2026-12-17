-- Source-photo check (run on the free outline before any paid credit): problems that come from the ORIGINAL photo,
-- kept apart from editing problems found in results.
ALTER TABLE photos ADD COLUMN screening jsonb;
ALTER TABLE photos ADD COLUMN screened_at timestamptz;
-- Photoroom AI-shadow style used by a batch (documented Photoroom settings only), fixed when the batch is prepared
-- and shown on its approval page.
ALTER TABLE photo_batches ADD COLUMN shadow_style text NOT NULL DEFAULT 'auto';
INSERT INTO app_settings (key, value) VALUES ('shadow_style', '"auto"') ON CONFLICT (key) DO NOTHING;
