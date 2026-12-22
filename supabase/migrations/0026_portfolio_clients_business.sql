-- Portfolio categories, client galleries and deliveries, and manual (test-mode) invoices and expenses.
ALTER TABLE portfolio_items
  ADD COLUMN IF NOT EXISTS vehicle_type text,          -- sedan, suv, truck, coupe, van, other
  ADD COLUMN IF NOT EXISTS view text,                  -- exterior, interior, detail
  ADD COLUMN IF NOT EXISTS background text,
  ADD COLUMN IF NOT EXISTS gallery_tag text,
  ADD COLUMN IF NOT EXISTS permission_basis text,      -- copied from the photo: why it may be shown
  ADD COLUMN IF NOT EXISTS dealership_id uuid REFERENCES dealerships(id);
CREATE UNIQUE INDEX IF NOT EXISTS portfolio_after_unique ON portfolio_items (after_version_id);

CREATE TABLE IF NOT EXISTS deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  gallery_tag text NOT NULL,
  photos integer NOT NULL,
  note text,
  delivered_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS deliveries_client ON deliveries (client_id, delivered_at DESC);

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS due_at timestamptz,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';   -- manual record; no payment integration is live

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS client_id uuid REFERENCES clients(id);
