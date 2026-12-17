-- Where an imported photo came from, kept with the untouched original: page, file URL, author, license and the
-- fingerprint the source published.
ALTER TABLE photos ADD COLUMN source jsonb;
