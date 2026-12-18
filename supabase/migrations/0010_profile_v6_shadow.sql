-- Draft v6: v5 plus the shadow setting chosen from the 5-style comparison (sandbox batch 8e4c6db4, engine v5.1).
-- Medium studio (softness 0.7, intensity 0.55, medium spread, behind) grounded every vehicle without the long sun
-- shadow of "automatic"; soft light looked floating; contact reads best only on the dark charcoal studio.
-- The five photos of that comparison are design photos: they cannot count towards v6's validation.
INSERT INTO photo_profiles (version, name, params, status, based_on, reason, design_photo_ids)
SELECT 6, 'v6 = v5 + chosen shadow per environment',
  params || '{"shadow":{"default":"medium_studio","byBackground":{"charcoal-studio":"contact"}}}'::jsonb,
  'draft', 5,
  'Shadow chosen by visual comparison of all five Photoroom styles in four studios: medium studio everywhere, contact on charcoal.',
  design_photo_ids || ARRAY['a36daf99-5f60-41eb-8271-cc89a1a65568','b2aff0ab-7446-4571-a9b7-451abb3b3bd4','2203e6ff-cb3c-4265-b717-e90c81f4fb0a','48fa1475-5d7d-4d05-bc0b-4860cd2d572e','ad14aa1e-e738-4e7c-86a2-0d157243e387']::uuid[]
FROM photo_profiles WHERE version = 5
ON CONFLICT (version) DO NOTHING;
