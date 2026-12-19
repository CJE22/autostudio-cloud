-- A genuine vehicle component known to be missing from the outline of a photo (marked by a reviewer, or found by
-- AutoQuality). While unresolved, no result of that photo can be approved unless the reviewer confirms, for that
-- specific result, that the component is present.
CREATE TABLE missing_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  component text NOT NULL,
  source text NOT NULL,                 -- review | autoquality
  note text,
  resolved_version_id uuid REFERENCES photo_versions(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX missing_components_photo ON missing_components (photo_id) WHERE resolved_at IS NULL;
-- Ford Bronco set: the thin roof antenna is missing from every Photoroom outline (investigated 2026-12-19)
INSERT INTO missing_components (photo_id, component, source, note)
SELECT id, 'antenna', 'autoquality', 'Thin antenna on the front fender/roof is missing from all Photoroom outlines (cutout, final and reference masks); not removed by AutoStudio.'
FROM photos WHERE 'gallery:ford-bronco-big-bend' = ANY(tags) AND shot_type = 'exterior';
