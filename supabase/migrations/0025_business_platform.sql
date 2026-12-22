-- Business platform: dealership research fields carried over from the original AutoStudio, a simple sales
-- pipeline, dealer listing evidence and the original app's learning signals. Nothing is deleted or rewritten.

ALTER TABLE dealerships
  ADD COLUMN IF NOT EXISTS address text,
  ADD COLUMN IF NOT EXISTS zip text,
  ADD COLUMN IF NOT EXISTS phones jsonb NOT NULL DEFAULT '[]',          -- [{number, label, source_url}]
  ADD COLUMN IF NOT EXISTS emails jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS phone_note text,
  ADD COLUMN IF NOT EXISTS decision_maker text,
  ADD COLUMN IF NOT EXISTS decision_maker_title text,
  ADD COLUMN IF NOT EXISTS inventory_source text,                        -- where the inventory count came from
  ADD COLUMN IF NOT EXISTS photo_assessment jsonb,                       -- measured listing-photo analysis (null = not measured)
  ADD COLUMN IF NOT EXISTS research jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS access_status text,                           -- allowed / access_restricted / blocked_terms / blocked_robots / unreachable / inactive_website / unknown
  ADD COLUMN IF NOT EXISTS access_evidence jsonb,
  ADD COLUMN IF NOT EXISTS platform text,
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS preference smallint NOT NULL DEFAULT 0,       -- 1 liked, -1 disliked
  ADD COLUMN IF NOT EXISTS pipeline text CHECK (pipeline IN ('new', 'ready', 'contacted', 'interested', 'proposal_sent',
      'follow_up', 'converted', 'not_interested')),
  ADD COLUMN IF NOT EXISTS next_follow_up timestamptz,
  ADD COLUMN IF NOT EXISTS quoted_price numeric(10,2),
  ADD COLUMN IF NOT EXISTS researched_at timestamptz,
  ADD COLUMN IF NOT EXISTS legacy_score_evidence jsonb;

CREATE INDEX IF NOT EXISTS dealerships_state ON dealerships (state);
CREATE INDEX IF NOT EXISTS dealerships_pipeline ON dealerships (pipeline) WHERE pipeline IS NOT NULL;
CREATE INDEX IF NOT EXISTS dealerships_name_lower ON dealerships (lower(name));

-- vehicle listings seen on a dealer's public website during research (evidence for photo assessments);
-- separate from client vehicles, which are real jobs
CREATE TABLE IF NOT EXISTS dealer_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_id integer UNIQUE,
  dealership_id uuid NOT NULL REFERENCES dealerships(id) ON DELETE CASCADE,
  listing_url text, vin text, stock_number text, title text,
  year integer, make text, model text, price numeric(12,2), mileage integer,
  photo_urls jsonb NOT NULL DEFAULT '[]', photo_count integer,
  analysis jsonb, demo_score real,
  found_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dealer_listings_dealer ON dealer_listings (dealership_id);

-- likes, saves, "more like this" and photo feedback: the signals the recommendations learn from
CREATE TABLE IF NOT EXISTS dealer_feedback (
  id bigserial PRIMARY KEY,
  legacy_id text UNIQUE,                     -- 'f:<id>' or 'p:<id>' from the original app
  dealership_id uuid REFERENCES dealerships(id) ON DELETE CASCADE,
  action text NOT NULL,
  reasons jsonb NOT NULL DEFAULT '[]',
  features jsonb NOT NULL DEFAULT '[]',      -- e.g. ["inv:40-100", "tag:cluttered_background"]
  photo_url text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dealer_feedback_dealer ON dealer_feedback (dealership_id);

-- where and when discovery searched, so ongoing discovery can move on to regions not searched recently
CREATE TABLE IF NOT EXISTS research_runs (
  id bigserial PRIMARY KEY,
  legacy_id integer UNIQUE,
  region text, level text, provider text, status text,
  found integer, candidates integer, added integer, duplicates integer, error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS research_runs_region ON research_runs (region, created_at DESC);
