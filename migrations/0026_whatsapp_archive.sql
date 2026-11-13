BEGIN;
CREATE TABLE IF NOT EXISTS notification_whatsapp_archive (
  id bigserial PRIMARY KEY,
  archive_key varchar(500) NOT NULL UNIQUE,
  superseded_by varchar(500),
  phone_number_id varchar(40) NOT NULL,
  provider_id varchar(300),
  direction varchar(10) NOT NULL CHECK(direction IN('inbound','outbound')),
  peer varchar(40) NOT NULL,
  contact_name varchar(300),
  message_type varchar(40) NOT NULL,
  body text NOT NULL DEFAULT '',
  content jsonb NOT NULL DEFAULT '{}',
  status varchar(30) NOT NULL,
  error_code varchar(80),
  source_updated_at timestamptz NOT NULL,
  occurred_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS notification_whatsapp_archive_feed
  ON notification_whatsapp_archive(occurred_at DESC,id DESC) WHERE superseded_by IS NULL;
CREATE INDEX IF NOT EXISTS notification_whatsapp_archive_provider
  ON notification_whatsapp_archive(phone_number_id,provider_id);
CREATE TABLE IF NOT EXISTS notification_whatsapp_events (
  id bigserial PRIMARY KEY,
  event_key varchar(64) NOT NULL UNIQUE,
  origin uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS notification_whatsapp_events_webhook_time
  ON notification_whatsapp_events(created_at DESC) WHERE payload->>'kind'='webhook';
CREATE TABLE IF NOT EXISTS notification_whatsapp_sync (
  id integer PRIMARY KEY CHECK(id=1),
  instance_id uuid NOT NULL DEFAULT gen_random_uuid(),
  peer_url text,
  pull_cursor bigint NOT NULL DEFAULT 0,
  push_cursor bigint NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  error_code varchar(60)
);
INSERT INTO notification_whatsapp_sync(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS notification_whatsapp_outbound_marks (
  message_id integer PRIMARY KEY REFERENCES notification_messages(id) ON DELETE CASCADE,
  fingerprint varchar(32) NOT NULL
);
COMMIT;
