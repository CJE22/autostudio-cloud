-- AutoScene (29 Dec 2026): one locked environment per vehicle gallery. The scene card fixes floor, walls, ceiling,
-- lighting, colours and architecture; the hero photo's result can guide the other angles. Informational tables:
-- nothing here approves a photo.
CREATE TABLE IF NOT EXISTS scenes (
  id text PRIMARY KEY,
  vehicle text NOT NULL,
  photo_ids uuid[] NOT NULL,
  collection text NOT NULL,
  variant text NOT NULL,
  weather text,
  seed bigint NOT NULL,
  card jsonb NOT NULL,
  prompt text NOT NULL,
  guidance jsonb,
  status text NOT NULL CHECK (status IN ('selected', 'locked', 'flagged', 'retired')),
  analysis jsonb NOT NULL DEFAULT '{}',
  consistency jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
