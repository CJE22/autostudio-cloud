-- AutoStudio Cloud - Phase 1 foundation schema.
-- Runs unchanged on Supabase (Postgres 15+) and on the embedded local database (PGlite).
-- Row Level Security is enabled on every table with NO policies: the public/anon key can read nothing.
-- The app's server connects with DATABASE_URL (server-side only), which is not subject to these policies.

-- ---------------------------------------------------------------- settings and spending
CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE spending_limits (
  provider text PRIMARY KEY,
  monthly_limit_usd numeric(10,2) NOT NULL DEFAULT 0 CHECK (monthly_limit_usd >= 0),
  daily_free_calls integer,               -- e.g. Photoroom sandbox: 100/day
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- every external call is recorded here (also failed ones), so costs and quotas are always measurable
CREATE TABLE usage_events (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  operation text NOT NULL,
  sandbox boolean NOT NULL DEFAULT false,
  units integer NOT NULL DEFAULT 1,
  cost_usd numeric(10,4) NOT NULL DEFAULT 0,
  ok boolean NOT NULL,
  detail text,
  job_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_events_provider_time ON usage_events (provider, created_at);

CREATE TABLE provider_checks (
  provider text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('connected', 'error', 'unavailable')),
  message text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- dealerships and sales
CREATE TABLE dealerships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_id integer UNIQUE,                    -- id in the original AutoStudio, when imported
  name text NOT NULL,
  website text,
  domain text UNIQUE,                          -- duplicate prevention
  city text, state text, phone text, email text,
  phone_verified boolean NOT NULL DEFAULT false,
  inventory_size integer,
  stage text NOT NULL DEFAULT 'discovered' CHECK (stage IN (
    'discovered', 'qualified', 'saved', 'rejected', 'contacted', 'interested', 'awaiting_permission',
    'demo_sent', 'negotiating', 'client', 'recurring_client', 'lost')),
  score integer CHECK (score BETWEEN 0 AND 100),
  recommendation jsonb NOT NULL DEFAULT '{}',  -- why it was recommended: evidence with sources
  sources jsonb NOT NULL DEFAULT '[]',
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dealerships_stage ON dealerships (stage, score DESC);

-- saved / rejected decisions with reasons: the learning signal for Discover
CREATE TABLE dealership_decisions (
  id bigserial PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('saved', 'rejected', 'restored')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  name text, role text, phone text, email text,
  verified boolean NOT NULL DEFAULT false,
  source text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contact_log (
  id bigserial PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('call', 'email', 'visit', 'text', 'other')),
  outcome text, notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- sales package items: business info, analysis, phone script, pricing, follow-up email, objections
CREATE TABLE sales_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('business_info', 'photo_analysis', 'phone_script', 'pricing',
                                     'follow_up_email', 'objections')),
  content jsonb NOT NULL,
  provider text,                               -- who produced it (e.g. openai); null = written by hand
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'reviewed', 'sent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dealership_id, kind)
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid REFERENCES dealerships(id) ON DELETE CASCADE,
  title text NOT NULL,
  due_at timestamptz,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_open ON tasks (due_at) WHERE done_at IS NULL;

-- ---------------------------------------------------------------- clients, permissions, agreements
CREATE TABLE clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealership_id uuid NOT NULL UNIQUE REFERENCES dealerships(id),
  status text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'active', 'paused', 'ended')),
  branding jsonb NOT NULL DEFAULT '{}',        -- logo asset, colours, text; always rendered as a separate layer
  preferences jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE service_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  plan text NOT NULL,
  price_usd numeric(10,2) NOT NULL,
  interval text NOT NULL CHECK (interval IN ('one_time', 'month', 'year')),
  starts_on date, ends_on date,
  signed_document text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- the same permission scopes the original AutoStudio uses; nothing is assumed, every grant needs evidence
CREATE TABLE permissions (
  id bigserial PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealerships(id),
  scope text NOT NULL CHECK (scope IN ('automated_access', 'photos', 'branding', 'ongoing', 'external_ai', 'publishing')),
  granted boolean NOT NULL,
  evidence text NOT NULL,                      -- e.g. "signed agreement 2026-12-20", "email from owner"
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX permissions_lookup ON permissions (dealership_id, scope, recorded_at DESC);

-- ---------------------------------------------------------------- photography
CREATE TABLE vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id),
  vin text, stock_number text,
  year integer, make text, model text, trim text, color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, vin)
);

CREATE TABLE photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id),       -- null = my own / portfolio / test photo
  vehicle_id uuid REFERENCES vehicles(id),
  original_path text NOT NULL,                 -- originals are written once and never modified
  original_name text NOT NULL,
  sha256 text NOT NULL,
  width integer, height integer,
  authorization_basis text NOT NULL CHECK (authorization_basis IN (
    'own_photos', 'dealer_written_permission', 'dealer_provided_folder', 'test_image')),
  status text NOT NULL DEFAULT 'uploaded' CHECK (status IN (
    'uploaded', 'queued', 'processing', 'needs_review', 'approved', 'rejected', 'delivered', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, sha256)                   -- the same file is never processed twice for a client
);

-- every edited result is a separate file; originals are never overwritten
CREATE TABLE photo_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  photo_id uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('cutout', 'composite', 'branded', 'correction', 'export')),
  path text NOT NULL,
  provider text NOT NULL,                      -- photoroom, adobe, local-compositor, ...
  sandbox boolean NOT NULL DEFAULT false,      -- sandbox output is watermarked and never delivered
  params jsonb NOT NULL DEFAULT '{}',
  checks jsonb NOT NULL DEFAULT '{}',          -- deterministic comparisons + AI inspection results
  review text NOT NULL DEFAULT 'pending' CHECK (review IN ('pending', 'flagged', 'approved', 'rejected')),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE backgrounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  path text,
  source text NOT NULL,                        -- e.g. legacy-autostudio, photographed, licensed
  license_note text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE portfolio_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  before_photo_id uuid REFERENCES photos(id),
  after_version_id uuid REFERENCES photo_versions(id),
  caption text,
  position integer NOT NULL DEFAULT 0,
  published boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- business
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id),
  stripe_invoice_id text UNIQUE,
  livemode boolean NOT NULL DEFAULT false,
  amount_usd numeric(10,2) NOT NULL,
  status text NOT NULL,
  issued_at timestamptz, paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category text NOT NULL,
  description text,
  amount_usd numeric(10,2) NOT NULL,
  spent_on date NOT NULL DEFAULT current_date,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- jobs, notifications, audit
CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  idempotency_key text UNIQUE,                 -- the same work is never queued twice
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  priority integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  progress jsonb NOT NULL DEFAULT '{}',        -- checkpoints: a resumed job skips finished steps
  result jsonb,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX jobs_ready ON jobs (priority DESC, run_after, id) WHERE status = 'queued';

CREATE TABLE notifications (
  id bigserial PRIMARY KEY,
  level text NOT NULL CHECK (level IN ('info', 'attention', 'problem')),
  title text NOT NULL,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor text NOT NULL,                         -- 'casey', 'system', 'job:<id>'
  action text NOT NULL,
  target text,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- defaults
INSERT INTO spending_limits (provider, monthly_limit_usd, daily_free_calls) VALUES
  ('photoroom', 0, 100), ('openai', 0, NULL), ('adobe', 0, NULL), ('canva', 0, NULL), ('stripe', 0, NULL);

INSERT INTO app_settings (key, value) VALUES
  ('automation', '{"discovery": false, "sales_packages": false, "photo_processing": false, "follow_up_reminders": false}'),
  ('photography', '{"require_human_approval": true, "flag_uncertain": true, "branding_layer_separate": true, "preserve_vehicle_pixels": true}');

-- ---------------------------------------------------------------- row level security (deny-all for the public key)
ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE spending_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE dealerships ENABLE ROW LEVEL SECURITY;
ALTER TABLE dealership_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE photo_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE backgrounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE portfolio_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
