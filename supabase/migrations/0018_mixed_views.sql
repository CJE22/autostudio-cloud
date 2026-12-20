-- Mixed views: exterior photos with a door, tailgate or hood open, or the interior seen from outside. Processed
-- background-only with everything inside the vehicle outline kept as original, and only after a person confirms.
ALTER TABLE photos DROP CONSTRAINT IF EXISTS photos_shot_type_check;
ALTER TABLE photos ADD CONSTRAINT photos_shot_type_check CHECK (shot_type IN ('exterior', 'mixed', 'dashboard', 'seats_front', 'seats_rear',
  'steering_console', 'instrument_cluster', 'infotainment', 'door_panel', 'cargo', 'sunroof', 'engine', 'detail', 'interior_other'));
