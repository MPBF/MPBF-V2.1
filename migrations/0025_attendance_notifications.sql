BEGIN;
CREATE TABLE IF NOT EXISTS notification_attendance_settings (
  id integer PRIMARY KEY CHECK(id=1),
  enabled boolean NOT NULL DEFAULT false,
  confirmations boolean NOT NULL DEFAULT true,
  reminders boolean NOT NULL DEFAULT true,
  start_minutes integer NOT NULL DEFAULT 30 CHECK(start_minutes BETWEEN 1 AND 240),
  end_minutes integer NOT NULL DEFAULT 15 CHECK(end_minutes BETWEEN 1 AND 240),
  check_in_template integer REFERENCES notification_templates(id),
  check_out_template integer REFERENCES notification_templates(id),
  start_template integer REFERENCES notification_templates(id),
  end_template integer REFERENCES notification_templates(id),
  updated_by integer REFERENCES users(id) ON DELETE SET NULL,
  activated_at timestamptz,
  revision integer NOT NULL DEFAULT 1
);
INSERT INTO notification_attendance_settings(id) VALUES(1) ON CONFLICT DO NOTHING;
ALTER TABLE notification_batches ADD COLUMN IF NOT EXISTS attendance_context jsonb;
COMMIT;
