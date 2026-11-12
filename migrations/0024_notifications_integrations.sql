BEGIN;
CREATE TABLE IF NOT EXISTS integration_api_keys (
  id serial PRIMARY KEY, name varchar(100) NOT NULL, prefix varchar(20) NOT NULL,
  key_hash varchar(64) NOT NULL UNIQUE, scopes text[] NOT NULL,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL, revoked_at timestamptz, last_used_at timestamptz,
  window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  window_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(cardinality(scopes)>0 AND scopes <@ ARRAY['users:read','orders:read','production:read']::text[])
);
CREATE TABLE IF NOT EXISTS integration_external_connections (
  id uuid PRIMARY KEY, name varchar(100) NOT NULL, provider varchar(30) NOT NULL,
  base_url text, enabled boolean NOT NULL DEFAULT false, secret_ciphertext text,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS integration_audit (
  id serial PRIMARY KEY, actor_id integer REFERENCES users(id) ON DELETE SET NULL,
  action varchar(80) NOT NULL, resource varchar(150) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS notification_settings (
  id integer PRIMARY KEY CHECK(id=1), waba_id varchar(40) NOT NULL DEFAULT '',
  phone_number_id varchar(40) NOT NULL DEFAULT '', graph_version varchar(12) NOT NULL DEFAULT 'v23.0',
  enabled boolean NOT NULL DEFAULT false, app_secret_ciphertext text, verify_token_ciphertext text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO notification_settings(id) VALUES(1) ON CONFLICT(id) DO NOTHING;
CREATE TABLE IF NOT EXISTS notification_templates (
  id serial PRIMARY KEY, meta_id varchar(80) NOT NULL UNIQUE, name varchar(512) NOT NULL,
  language varchar(20) NOT NULL, status varchar(40) NOT NULL, category varchar(40) NOT NULL,
  body text NOT NULL, parameter_count integer NOT NULL DEFAULT 0,
  supported boolean NOT NULL, unsupported_reason text, components jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(name,language)
);
CREATE TABLE IF NOT EXISTS notification_consents (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  consented boolean NOT NULL DEFAULT false, phone varchar(30), consented_at timestamptz,
  recorded_by integer REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS notification_batches (
  id uuid PRIMARY KEY, fingerprint varchar(64) NOT NULL,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS notification_messages (
  id serial PRIMARY KEY, batch_id uuid NOT NULL REFERENCES notification_batches(id),
  user_id integer REFERENCES users(id) ON DELETE SET NULL,
  recipient_name varchar(300) NOT NULL, phone varchar(30) NOT NULL,
  template_name varchar(512) NOT NULL, language varchar(20) NOT NULL,
  parameters jsonb NOT NULL, body text NOT NULL, category varchar(30) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'queued',
  provider_id varchar(300) UNIQUE, error_code varchar(80), retryable boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0, attempt_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(batch_id,user_id),
  CHECK(status IN('queued','sending','accepted','sent','delivered','read','failed','unknown','cancelled'))
);
CREATE INDEX IF NOT EXISTS notification_messages_status_id ON notification_messages(status,id);
CREATE INDEX IF NOT EXISTS notification_messages_created ON notification_messages(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS integration_audit_created ON integration_audit(created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS notification_delivery_events (
  event_key varchar(64) PRIMARY KEY, provider_id varchar(300) NOT NULL,
  status varchar(20) NOT NULL, error_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS notification_delivery_provider ON notification_delivery_events(provider_id);
COMMIT;
