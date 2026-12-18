-- Draft v5 soft gray booth: subtler plaster texture (looked blotchy on lower-resolution photos).
UPDATE backgrounds SET params = jsonb_set(params, '{texture}', '{"wall":4,"floor":2.5,"scale":0.02}') WHERE slug = 'soft-gray-booth';
