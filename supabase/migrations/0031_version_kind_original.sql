-- "Deliver the original unchanged" stores the untouched original as the deliverable version (kind 'original'); the
-- kind check did not allow it, so the button failed (found in the 22 Dec workflow test).
ALTER TABLE photo_versions DROP CONSTRAINT IF EXISTS photo_versions_kind_check;
ALTER TABLE photo_versions ADD CONSTRAINT photo_versions_kind_check CHECK (kind IN ('cutout', 'composite', 'branded', 'correction', 'export', 'original'));
