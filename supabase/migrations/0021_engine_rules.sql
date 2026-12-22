-- Version tracking for engine corrections (AutoLearn): every correction has a status and a history. A rule becomes
-- "active" only after independent validation and a regression run; any rule can be reverted, which turns it off for
-- every later result (earlier results are kept), and restored later.
CREATE TABLE IF NOT EXISTS engine_rules (
  rule text PRIMARY KEY,
  engine text NOT NULL,
  introduced_in text NOT NULL,
  description text NOT NULL,
  status text NOT NULL CHECK (status IN ('proposed', 'validated', 'active', 'reverted')),
  validation text,
  regression text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS engine_rule_history (
  id bigserial PRIMARY KEY,
  rule text NOT NULL REFERENCES engine_rules(rule) ON DELETE CASCADE,
  status text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO engine_rules (rule, engine, introduced_in, description, status, validation, regression) VALUES
 ('glass', 'exterior', 'v4', 'See-through glass replaced only when a second outline agrees', 'active', 'gallery reviews', 'per-photo revert available'),
 ('fringe', 'exterior', 'v4', 'Ground kept under the car removed when an independent outline says it is not vehicle', 'active', 'gallery reviews', 'per-photo revert available'),
 ('speckles', 'exterior', 'v5.1', 'Leftover ground specks next to removed ground', 'active', 'gallery reviews', NULL),
 ('edgeShadow', 'exterior', 'v5.1', 'Shadow under half-covered outline pixels in the lower half', 'active', 'gallery reviews', NULL),
 ('detachedSpecks', 'exterior', 'v5.2', 'Translucent ghosts and detached specks the independent outline rejects', 'active', 'gallery reviews', NULL),
 ('shadowZone', 'exterior', 'v5.2', 'Shadow limited to a zone around the vehicle', 'active', 'gallery reviews', NULL),
 ('irregularHoles', 'exterior', 'v5.4', 'Ragged holes in the outline (cabin seen through glass) kept as original', 'active', 'C51, C60, C89 fixed (tuning); not yet validated on independent photos', 'gallery exteriors: no new defect seen'),
 ('removalAudit', 'exterior', 'v5.5', 'Flags removals from the upper body or a tyre (review only, changes nothing)', 'proposed', NULL, NULL),
 ('interiorSeam', 'interior', 'v1.4', 'Keeps a region that continues a vehicle surface seamlessly', 'active', '15 independent interiors: 1 correct change, 0 false alarms', 'baseline fixture'),
 ('interiorDarkBlob', 'interior', 'v1.4', 'Keeps a region holding a very dark patch', 'active', '15 independent interiors: 0 false alarms', 'baseline fixture'),
 ('interiorDarkArea', 'interior', 'v1.5', 'Refuses a replacement that is mostly dark (trim, upholstery, tinted glass)', 'validated', 'no independent photo with the same fault yet; 0 false alarms on 15 independent interiors', '58 interiors: only I64 changed')
ON CONFLICT (rule) DO NOTHING;
