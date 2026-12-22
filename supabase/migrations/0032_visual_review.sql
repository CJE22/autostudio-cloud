-- Visual Review: your quick judgement of a dealership from its listing photos (save / maybe / pass + photography
-- class), with the time it took. Your judgement is kept apart from researched facts.
CREATE TABLE IF NOT EXISTS visual_reviews (
  id bigserial PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('save', 'maybe', 'pass')),
  photo_class text CHECK (photo_class IN ('busy', 'mixed', 'professional', 'unsuitable')),
  photos_shown integer NOT NULL DEFAULT 0,
  ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visual_reviews_dealer ON visual_reviews (dealership_id, created_at DESC);
