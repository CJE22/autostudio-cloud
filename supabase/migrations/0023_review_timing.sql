-- measured review effort and region-by-region independent findings
ALTER TABLE version_reviews ADD COLUMN IF NOT EXISTS review_ms integer;
ALTER TABLE version_reviews ADD COLUMN IF NOT EXISTS flagged boolean;
ALTER TABLE outline_checks ADD COLUMN IF NOT EXISTS regions jsonb;
