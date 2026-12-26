-- Paid production and environment results come before the long queue of free research composites.
UPDATE jobs SET priority = 9 WHERE status = 'queued' AND kind IN ('photo.native_compose', 'photo.environment_compose', 'photo.interior_render', 'photo.production');
