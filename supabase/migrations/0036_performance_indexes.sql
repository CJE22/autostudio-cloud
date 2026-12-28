-- Performance: indexes for the lookups the interface makes most often. Read paths only; no data changes.
-- Measured on a copy of the real database: these lookups were full-table scans of photo_versions (5,500 rows)
-- repeated per photo, which blocked the whole app because the embedded database runs on the server's main thread.
CREATE INDEX IF NOT EXISTS photo_versions_photo ON photo_versions (photo_id, provider, created_at DESC);
CREATE INDEX IF NOT EXISTS photo_versions_provider ON photo_versions (provider, created_at DESC);
CREATE INDEX IF NOT EXISTS version_reviews_version ON version_reviews (version_id, created_at DESC);
CREATE INDEX IF NOT EXISTS photos_tags ON photos USING gin (tags);
CREATE INDEX IF NOT EXISTS photos_created ON photos (created_at DESC);
CREATE INDEX IF NOT EXISTS outline_checks_photo ON outline_checks (photo_id);
CREATE INDEX IF NOT EXISTS usage_events_job ON usage_events (job_id);
CREATE INDEX IF NOT EXISTS jobs_photo ON jobs ((payload->>'photoId'));
CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, kind);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications (created_at DESC) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS audit_log_time ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS photo_versions_profile ON photo_versions ((COALESCE((params->>'profileVersion')::int, 4))) WHERE provider = 'hybrid-photoroom-shadow';
