CREATE TABLE IF NOT EXISTS notification_sms_messages (
  id BIGSERIAL PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  provider TEXT NOT NULL DEFAULT 'taqnyat',
  provider_id TEXT,
  sender_name TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recipient_name TEXT,
  phone TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  error_code TEXT,
  raw_payload JSONB,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_notification_sms_messages_created
  ON notification_sms_messages (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_sms_messages_provider_id
  ON notification_sms_messages (provider_id)
  WHERE provider_id IS NOT NULL;
