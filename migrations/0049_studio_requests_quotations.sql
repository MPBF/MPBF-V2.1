-- Additive: customer design requests, page event log and quotations.
CREATE TABLE IF NOT EXISTS studio_design_requests (
  id serial PRIMARY KEY,
  phone text NOT NULL,
  name text,
  bags jsonb NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','done','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS studio_design_events (
  id bigserial PRIMARY KEY,
  visitor text NOT NULL,
  event text NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_studio_design_events_created ON studio_design_events(created_at);
CREATE TABLE IF NOT EXISTS studio_quotations (
  id serial PRIMARY KEY,
  design_request_id integer UNIQUE REFERENCES studio_design_requests(id) ON DELETE CASCADE,
  quote_request_id integer UNIQUE REFERENCES studio_quote_requests(id) ON DELETE CASCADE,
  customer_name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  lines jsonb NOT NULL,
  vat_percent numeric NOT NULL,
  valid_days integer NOT NULL,
  notes text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(design_request_id, quote_request_id) = 1)
);
