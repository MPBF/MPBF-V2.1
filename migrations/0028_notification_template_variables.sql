BEGIN;
CREATE TABLE IF NOT EXISTS notification_template_variables (
  template_id integer PRIMARY KEY REFERENCES notification_templates(id) ON DELETE CASCADE,
  template_signature varchar(64) NOT NULL,
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) <= 20),
  revision uuid NOT NULL,
  updated_by integer REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMIT;
