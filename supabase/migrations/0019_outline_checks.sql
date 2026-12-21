-- Independent outline check (local ISNet, $0): how far Photoroom's outline and an independent model disagree.
-- Used only to send photos to a person; never to change an outline. One row per photo and model (newest wins).
CREATE TABLE IF NOT EXISTS outline_checks (
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  model text NOT NULL,
  used_mask text NOT NULL,
  iou numeric NOT NULL,
  extra_share numeric NOT NULL,
  missing_share numeric NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (photo_id, model)
);
