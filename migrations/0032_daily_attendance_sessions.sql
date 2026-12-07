-- Additive only. No historical movements, accounts or financial snapshots are deleted.
BEGIN;
ALTER TABLE attendance_sessions ADD COLUMN IF NOT EXISTS session_status varchar(24) NOT NULL DEFAULT 'open';
ALTER TABLE attendance_sessions ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE attendance_sessions ADD COLUMN IF NOT EXISTS policy_snapshot jsonb;
UPDATE attendance_sessions SET session_status='completed',closed_at=coalesce(closed_at,check_out_at)
  WHERE check_out_at IS NOT NULL AND session_status='open';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_attendance_daily_session
  ON attendance_sessions(user_id,shift_date) WHERE policy_snapshot IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_attendance_open_session
  ON attendance_sessions(user_id)
  WHERE policy_snapshot IS NOT NULL AND session_status='open' AND check_out_at IS NULL;
CREATE TABLE IF NOT EXISTS attendance_day_exceptions (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  accounting_date date NOT NULL,
  reason text NOT NULL,
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_attendance_day_exception
  ON attendance_day_exceptions(user_id,accounting_date);
-- Reuse an already approved geographic scope only if all active definitions
-- agree exactly. Ambiguous/missing scopes require an explicit HR configuration.
WITH scopes AS (
  SELECT DISTINCT geofence_enabled AS enabled, geofence_center_lat AS lat,
    geofence_center_lng AS lng, geofence_radius_meters AS radius
  FROM shift_definitions WHERE is_active
)
INSERT INTO system_settings(setting_key,setting_value,setting_type,description)
SELECT 'attendance_session_policy', jsonb_build_object(
  'maxSessionMinutes',900,'basicWindowMinutes',480,'basicBreakMinutes',60,
  'geofenceEnabled',enabled,'centerLat',lat,'centerLng',lng,'radiusMeters',radius
)::text, 'json', 'Daily attendance session policy'
FROM scopes WHERE (SELECT count(*) FROM scopes)=1 AND radius BETWEEN 20 AND 5000
  AND (NOT enabled OR (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180))
ON CONFLICT(setting_key) DO NOTHING;
COMMIT;
