-- Additive migration for the unified API, MCP & Webhooks Integration Hub
-- Safe for existing rows; development application only until production approval.

ALTER TABLE integration_api_keys
  ADD COLUMN IF NOT EXISTS description varchar(240),
  ADD COLUMN IF NOT EXISTS rate_limit_per_min integer NOT NULL DEFAULT 120,
  ADD COLUMN IF NOT EXISTS allowed_ips text;

ALTER TABLE integration_api_keys
  DROP CONSTRAINT IF EXISTS integration_api_keys_scopes_check;

ALTER TABLE integration_api_keys
  ADD CONSTRAINT integration_api_keys_scopes_check
  CHECK (
    cardinality(scopes) > 0
    AND scopes <@ ARRAY[
      'users:read'::text,
      'orders:read'::text,
      'production:read'::text,
      'customers:read'::text,
      'warehouse:read'::text,
      'machines:read'::text,
      'attendance:read'::text,
      'mcp:access'::text
    ]
  );

ALTER TABLE integration_external_connections
  ADD COLUMN IF NOT EXISTS direction varchar(20) NOT NULL DEFAULT 'outbound',
  ADD COLUMN IF NOT EXISTS auth_type varchar(30) NOT NULL DEFAULT 'bearer',
  ADD COLUMN IF NOT EXISTS auth_header_name varchar(80),
  ADD COLUMN IF NOT EXISTS timeout_ms integer NOT NULL DEFAULT 10000,
  ADD COLUMN IF NOT EXISTS notes varchar(300),
  ADD COLUMN IF NOT EXISTS last_tested_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_test_status varchar(30),
  ADD COLUMN IF NOT EXISTS last_test_message varchar(240);

CREATE TABLE IF NOT EXISTS integration_webhooks (
  id uuid PRIMARY KEY,
  name varchar(100) NOT NULL,
  target_url text NOT NULL,
  events text[] NOT NULL DEFAULT ARRAY[]::text[],
  enabled boolean NOT NULL DEFAULT false,
  signing_secret_ciphertext text,
  custom_headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_triggered_at timestamptz,
  last_status_code integer,
  last_error varchar(240),
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS integration_webhook_deliveries (
  id serial PRIMARY KEY,
  webhook_id uuid NOT NULL REFERENCES integration_webhooks(id) ON DELETE CASCADE,
  event_type varchar(80) NOT NULL,
  status_code integer,
  success boolean NOT NULL DEFAULT false,
  duration_ms integer,
  response_snippet varchar(300),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS integration_webhook_deliveries_webhook_idx
  ON integration_webhook_deliveries(webhook_id, id DESC);

CREATE TABLE IF NOT EXISTS integration_mcp_servers (
  id uuid PRIMARY KEY,
  name varchar(100) NOT NULL,
  transport varchar(30) NOT NULL DEFAULT 'streamable_http',
  server_url text NOT NULL,
  auth_type varchar(30) NOT NULL DEFAULT 'bearer',
  auth_header_name varchar(80),
  secret_ciphertext text,
  enabled boolean NOT NULL DEFAULT false,
  notes varchar(300),
  cached_tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_tested_at timestamptz,
  last_test_status varchar(30),
  last_test_message varchar(240),
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
