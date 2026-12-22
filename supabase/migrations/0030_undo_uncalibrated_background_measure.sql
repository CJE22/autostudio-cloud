-- 22 Dec calibration: the new automatic background measure (rfdetr-bg-v1) called 100% of vehicles "busy" even at
-- dealerships the original AutoStudio had measured as clean, so it cannot tell clean from busy. Undo its effect:
-- restore the earlier background judgement (kept in research.previous_assessment) while keeping the newly measured
-- photo sizes and counts; restore the earlier score, stage and recommendation. The verification log keeps everything.
UPDATE dealerships x SET photo_assessment = (x.research->'previous_assessment')
    || jsonb_build_object('photo_source', x.photo_assessment->'photo_source', 'avg_photos', x.photo_assessment->'avg_photos', 'listings_checked', x.photo_assessment->'vehicles_analyzed')
WHERE x.photo_assessment->>'clutter_method' = 'rfdetr-bg-v1' AND x.research ? 'previous_assessment';

UPDATE dealerships x SET photo_assessment = jsonb_build_object('photo_source', x.photo_assessment->'photo_source', 'avg_photos', x.photo_assessment->'avg_photos',
    'listings_checked', x.photo_assessment->'vehicles_analyzed', 'measured_tags', '[]'::jsonb)
WHERE x.photo_assessment->>'clutter_method' = 'rfdetr-bg-v1';

UPDATE dealerships x SET score = (c.before->>'score')::int,
  stage = CASE WHEN x.stage IN ('discovered', 'qualified') AND (c.before->>'stage') IN ('discovered', 'qualified') THEN c.before->>'stage' ELSE x.stage END
FROM (SELECT DISTINCT ON (dealership_id) dealership_id, before FROM research_checks ORDER BY dealership_id, started_at) c
WHERE c.dealership_id = x.id AND c.before IS NOT NULL AND (c.before->>'score') IS NOT NULL;

UPDATE dealerships x SET recommendation = jsonb_build_object('source', 'original AutoStudio', 'reasons',
    COALESCE((SELECT jsonb_agg(e->>'reason') FROM jsonb_array_elements(x.legacy_score_evidence) e WHERE COALESCE(e->>'kind', '') <> 'minus' AND e ? 'reason'), '[]'::jsonb))
WHERE x.legacy_score_evidence IS NOT NULL AND x.recommendation->>'source' = 'AutoStudio website check';
