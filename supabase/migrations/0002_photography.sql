-- Phase 2: photography testing workspace, Photoroom sandbox, approvals, reusable backgrounds.

-- extra facts about each photo
ALTER TABLE photos ADD COLUMN tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE photos ADD COLUMN attribution text;          -- licence / author / source for openly licensed test photos
ALTER TABLE photos ADD COLUMN legacy_id integer;         -- id in the original AutoStudio, when copied from there
ALTER TABLE photos ADD COLUMN file_bytes integer;

-- one mask per photo per provider: a mask that exists is never requested again (no repeated external calls)
CREATE TABLE masks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  provider text NOT NULL,                       -- photoroom, manual (corrected by hand), ...
  path text NOT NULL,
  sandbox boolean NOT NULL DEFAULT false,
  uncertainty numeric,                          -- Photoroom x-uncertainty-score (0 sure .. 1 unsure, -1 n/a)
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (photo_id, provider)
);

-- photographs are sent to an outside service only inside a batch you approved
CREATE TABLE photo_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('photoroom')),
  photo_ids uuid[] NOT NULL,
  operations text[] NOT NULL,                   -- segment, edit_ai_shadow
  calls_planned integer NOT NULL,
  sandbox boolean NOT NULL,
  status text NOT NULL DEFAULT 'awaiting_approval' CHECK (status IN ('awaiting_approval', 'approved', 'declined', 'done')),
  approved_at timestamptz,
  approval_text text,                           -- exactly what you agreed to
  created_at timestamptz NOT NULL DEFAULT now()
);

-- what you see in each result, recorded by you (or by me when reviewing): the flaw list behind every verdict
CREATE TABLE version_reviews (
  id bigserial PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES photo_versions(id) ON DELETE CASCADE,
  reviewer text NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('acceptable', 'needs_correction', 'unacceptable')),
  flaws text[] NOT NULL DEFAULT '{}',
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- reusable studio backgrounds: rendered per photo from these settings so floor, horizon and shadows match the camera
ALTER TABLE backgrounds ADD COLUMN kind text NOT NULL DEFAULT 'image' CHECK (kind IN ('image', 'studio'));
ALTER TABLE backgrounds ADD COLUMN params jsonb NOT NULL DEFAULT '{}';
ALTER TABLE backgrounds ADD COLUMN slug text UNIQUE;

INSERT INTO backgrounds (name, slug, kind, source, license_note, params) VALUES
 ('Showroom gray', 'showroom-gray', 'studio', 'autostudio-cloud', 'Rendered by AutoStudio Cloud (no third-party content)',
  '{"wall":[206,208,210],"wallTop":[224,225,227],"floorNear":[164,166,169],"floorFar":[198,199,201],"cove":0.035,"gloss":0.10,"grain":1.4,"pool":0.10,"shadow":0.80}'),
 ('White cove', 'white-cove', 'studio', 'autostudio-cloud', 'Rendered by AutoStudio Cloud (no third-party content)',
  '{"wall":[238,239,240],"wallTop":[246,246,247],"floorNear":[212,213,215],"floorFar":[233,234,235],"cove":0.22,"gloss":0.05,"grain":1.0,"pool":0.06,"shadow":0.70}'),
 ('Dark showroom', 'dark-showroom', 'studio', 'autostudio-cloud', 'Rendered by AutoStudio Cloud (no third-party content)',
  '{"wall":[58,60,64],"wallTop":[84,86,90],"floorNear":[40,41,44],"floorFar":[70,72,76],"cove":0.03,"gloss":0.20,"grain":1.6,"pool":0.18,"shadow":0.85}');

ALTER TABLE masks ENABLE ROW LEVEL SECURITY;
ALTER TABLE photo_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE version_reviews ENABLE ROW LEVEL SECURITY;
