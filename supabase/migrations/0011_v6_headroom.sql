-- Draft v6 (not yet used for anything): headroom for tall vehicles. The rear 3/4 Silverado filled 97% of the frame
-- height with v5 framing (cramped top and bottom); the professional references keep roughly 10% above the roof.
UPDATE photo_profiles SET params = jsonb_set(params, '{framing,maxHeightShare}', '0.78'::jsonb),
  reason = reason || ' Framing: a tall vehicle fills at most 78% of the height (headroom).'
WHERE version = 6 AND status = 'draft';
