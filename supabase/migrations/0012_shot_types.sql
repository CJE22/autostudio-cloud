-- Photo types (shot types): exterior photos use the exterior studio process; every other type uses the separate
-- interior background-only process. The exterior vehicle extraction is never applied to a non-exterior photo.
ALTER TABLE photos ADD COLUMN shot_type text CHECK (shot_type IN ('exterior', 'dashboard', 'seats_front', 'seats_rear',
  'steering_console', 'instrument_cluster', 'infotainment', 'door_panel', 'cargo', 'sunroof', 'engine', 'detail', 'interior_other'));
-- auto = AutoStudio's own suggestion (needs a person's confirmation before the interior process runs unless confident),
-- manual = set by you
ALTER TABLE photos ADD COLUMN shot_type_source text CHECK (shot_type_source IN ('auto', 'manual'));
ALTER TABLE photos ADD COLUMN shot_type_confidence real;
ALTER TABLE photos ADD COLUMN shot_type_reason text;
-- every photo in the library before interiors were supported is an exterior photograph
UPDATE photos SET shot_type = 'exterior', shot_type_source = 'manual', shot_type_confidence = 1, shot_type_reason = 'library before interior support: all exterior'
WHERE shot_type IS NULL;
