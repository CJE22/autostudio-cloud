-- Inventory triage setting: one consistent photography environment across the inventory (default on). When on,
-- photos with an already acceptable studio background are still re-done in the selected environment.
INSERT INTO app_settings (key, value) VALUES ('triage', '{"consistent_environment": true}') ON CONFLICT (key) DO NOTHING;
