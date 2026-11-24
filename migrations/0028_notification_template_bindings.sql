-- Additive only. Production application requires separate approval.
BEGIN;
CREATE TABLE IF NOT EXISTS notification_template_bindings (
  template_id integer PRIMARY KEY REFERENCES notification_templates(id) ON DELETE CASCADE,
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array'
    AND sources <@ '["recipient_name","username","phone"]'::jsonb
    AND jsonb_array_length(sources) <= 20),
  revision text NOT NULL,
  needs_review boolean NOT NULL DEFAULT false,
  updated_by integer REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMIT;
