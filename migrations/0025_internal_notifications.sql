BEGIN;
-- Separate from self-service employee messages and external provider deliveries.
CREATE TABLE IF NOT EXISTS internal_notification_batches (
  id uuid PRIMARY KEY,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  fingerprint varchar(64) NOT NULL,
  recipient_count integer NOT NULL CHECK(recipient_count BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS internal_notifications (
  id serial PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES internal_notification_batches(id),
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title varchar(160) NOT NULL,
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
  deep_link varchar(100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  UNIQUE(batch_id,user_id)
);
CREATE INDEX IF NOT EXISTS internal_notifications_inbox ON internal_notifications(user_id,id DESC);
CREATE INDEX IF NOT EXISTS internal_notifications_unread ON internal_notifications(user_id,id DESC) WHERE read_at IS NULL;
COMMIT;
