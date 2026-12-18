-- Soft gray booth closer to the benchmark: lighter floor towards the camera, crisper wall-to-floor seam, visible but
-- subtle plaster texture.
UPDATE backgrounds SET params = '{"wall":[206,207,208],"wallTop":[218,219,220],"floorNear":[198,199,201],"floorFar":[172,173,175],"cove":0.025,"grain":1.0,"pool":0.04,"shadow":0.8,"horizonAbove":0.62,"texture":{"wall":6,"floor":3,"scale":0.02}}'
WHERE slug = 'soft-gray-booth';
