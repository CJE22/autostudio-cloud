-- process memory (MB) right after the independent model ran, to measure stability on this PC
ALTER TABLE outline_checks ADD COLUMN IF NOT EXISTS rss_mb integer;
