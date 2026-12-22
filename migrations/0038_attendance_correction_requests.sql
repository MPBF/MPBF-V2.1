BEGIN;

ALTER TABLE administrative_requests
  ADD COLUMN IF NOT EXISTS correction_date date,
  ADD COLUMN IF NOT EXISTS correction_action varchar(20),
  ADD COLUMN IF NOT EXISTS correction_time varchar(5),
  ADD COLUMN IF NOT EXISTS correction_session_id integer REFERENCES attendance_sessions(id) ON DELETE SET NULL;

ALTER TABLE administrative_requests
  DROP CONSTRAINT IF EXISTS administrative_requests_type_check;

ALTER TABLE administrative_requests
  ADD CONSTRAINT administrative_requests_type_check
  CHECK (type IN ('leave', 'permission', 'correction', 'other'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'administrative_requests_correction_check'
      AND conrelid = 'administrative_requests'::regclass
  ) THEN
    ALTER TABLE administrative_requests
      ADD CONSTRAINT administrative_requests_correction_check
      CHECK (
        (
          correction_date IS NULL
          AND correction_action IS NULL
          AND correction_time IS NULL
          AND correction_session_id IS NULL
        )
        OR (
          type = 'correction'
          AND correction_date IS NOT NULL
          AND correction_action IN ('check_in', 'break_start', 'break_end', 'check_out')
          AND correction_time ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_administrative_requests_correction_lookup
  ON administrative_requests (user_id, correction_date, created_at DESC)
  WHERE type = 'correction';

COMMIT;
