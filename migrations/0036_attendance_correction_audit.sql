-- Additive migration: audit log table for administrative attendance punch corrections.
-- Preserves original timestamps, corrected timestamps, mandatory reason, and actor identity.
BEGIN;

CREATE TABLE IF NOT EXISTS attendance_correction_logs (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id integer REFERENCES attendance_sessions(id) ON DELETE SET NULL,
  shift_date date NOT NULL,
  actor_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason text NOT NULL,
  original_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  corrected_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  source varchar(24) NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attendance_correction_logs_user_date
  ON attendance_correction_logs (user_id, shift_date, created_at DESC);

COMMIT;
