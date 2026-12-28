-- Photography conditions measured locally for each original (indoor/outdoor with SigLIP; sun/overcast/uncertain for
-- outdoor photos). Informational: never approves or rejects anything.
CREATE TABLE IF NOT EXISTS photo_conditions (
  photo_id uuid PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  place text NOT NULL CHECK (place IN ('indoor', 'outdoor')),
  place_confidence real NOT NULL,
  light text CHECK (light IN ('sun', 'overcast', 'uncertain')),
  details jsonb NOT NULL DEFAULT '{}',
  measured_at timestamptz NOT NULL DEFAULT now()
);
