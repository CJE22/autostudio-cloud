-- Photography quality: environments, versioned photography profiles (AutoLearn), library categories, screening
-- feedback and a regression set of resolved mistakes.

-- more professional studio environments, rendered per photo (horizon and floor follow the camera), no extra API calls
INSERT INTO backgrounds (name, slug, kind, source, license_note, params, active) VALUES
 ('Soft gray booth', 'soft-gray-booth', 'studio', 'autostudio-cloud', 'Rendered by AutoStudio Cloud (no third-party content)',
  '{"wall":[200,201,202],"wallTop":[214,215,216],"floorNear":[150,151,153],"floorFar":[186,187,189],"cove":0.09,"grain":1.0,"pool":0.07,"shadow":0.8,"horizonAbove":0.75,"texture":{"wall":3,"floor":2.5,"scale":0.012}}', false),
 ('Bright white studio', 'bright-white-studio', 'studio', 'autostudio-cloud', 'Rendered by AutoStudio Cloud (no third-party content)',
  '{"wall":[236,237,238],"wallTop":[246,246,247],"floorNear":[205,206,208],"floorFar":[230,231,232],"cove":0.18,"grain":0.8,"pool":0.05,"shadow":0.7,"horizonAbove":0.7,"texture":{"wall":1.5,"floor":1.5,"scale":0.012}}', false),
 ('Charcoal studio', 'charcoal-studio', 'studio', 'autostudio-cloud', 'Rendered by AutoStudio Cloud (no third-party content)',
  '{"wall":[70,72,76],"wallTop":[96,98,102],"floorNear":[46,47,50],"floorFar":[78,80,84],"cove":0.06,"grain":1.4,"pool":0.16,"shadow":0.85,"horizonAbove":0.75,"texture":{"wall":3,"floor":2.5,"scale":0.012}}', false),
 ('Warm concrete loft', 'warm-concrete-loft', 'studio', 'autostudio-cloud', 'Rendered by AutoStudio Cloud (no third-party content)',
  '{"wall":[168,163,156],"wallTop":[190,185,178],"floorNear":[118,116,113],"floorFar":[160,157,152],"cove":0.03,"grain":1.6,"pool":0.10,"shadow":0.85,"horizonAbove":0.8,"texture":{"wall":7,"floor":5,"scale":0.02}}', false)
ON CONFLICT (slug) DO NOTHING;

-- versioned photography settings. Exactly one is active; drafts are tried on photos side by side; activating a draft
-- needs a validation record on photos that were NOT used to design it; the previous version stays for undo.
CREATE TABLE photo_profiles (
  version int PRIMARY KEY,
  name text NOT NULL,
  params jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  based_on int,
  reason text,
  design_photo_ids uuid[] NOT NULL DEFAULT '{}',
  validation jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz
);
CREATE UNIQUE INDEX photo_profiles_one_active ON photo_profiles ((status)) WHERE status = 'active';
INSERT INTO photo_profiles (version, name, params, status, reason) VALUES
 (4, 'v4 (current)', '{"framing":{"fill":0.78,"minVehicleShare":0.62,"groundAt":0.84},"backgrounds":["showroom-gray","white-cove","dark-showroom"]}', 'active',
  'Settings in use before profiles existed.');
INSERT INTO photo_profiles (version, name, params, status, based_on, reason, design_photo_ids) VALUES
 (5, 'v5 benchmark framing + textured environments', '{"framing":{"fill":0.86,"minVehicleShare":0.82,"groundAt":0.86},"backgrounds":["soft-gray-booth","bright-white-studio","charcoal-studio","warm-concrete-loft"]}',
  'draft', 4, 'Professional benchmark: vehicle about 86% of the width, shadow no longer allowed to shrink the vehicle; soft gray booth with plaster wall and concrete floor; three more studios.',
  -- designed while looking at these four results; they cannot count towards its validation
  ARRAY['0072ef18-6a2b-4060-b53d-c2c8c89db466','888b32ba-21e9-468f-91b5-445e862f1e46','da2d2027-b43b-4a02-ad7b-0577cdd086e5','01c2eb31-976a-413a-83a9-67b016512885']::uuid[]);

-- library organisation: your own category overrides the automatic one (from the photo check)
ALTER TABLE photos ADD COLUMN category text CHECK (category IN ('standard', 'challenging', 'unsuitable'));
-- was the free photo check right about this photo? (measures screening accuracy separately from editing quality)
ALTER TABLE photos ADD COLUMN screening_feedback text CHECK (screening_feedback IN ('correct', 'wrong'));

-- mistakes you rejected and later saw fixed: every new profile is re-checked on these before it can be activated
CREATE TABLE regression_cases (
  id bigserial PRIMARY KEY,
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  flaws text[] NOT NULL DEFAULT '{}',
  note text,
  bad_version_id uuid REFERENCES photo_versions(id) ON DELETE SET NULL,
  fixed_version_id uuid REFERENCES photo_versions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE photo_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE regression_cases ENABLE ROW LEVEL SECURITY;
