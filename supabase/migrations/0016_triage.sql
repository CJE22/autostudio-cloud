-- Inventory triage ($0, local): what each photo needs (replace background / already fine / no outside visible /
-- a person must decide / new photo needed). Kept with the reason and the measurements it was based on.
ALTER TABLE photos ADD COLUMN triage jsonb;
