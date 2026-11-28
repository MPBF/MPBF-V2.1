BEGIN;
-- Only the production copy is authoritative. Never replicate or expire claims.
CREATE TABLE IF NOT EXISTS notification_attendance_authority (
  id integer PRIMARY KEY CHECK(id=1),
  primary_environment text NOT NULL DEFAULT 'production'
    CHECK(primary_environment IN('production','development')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO notification_attendance_authority(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS notification_attendance_claims (
  occurrence_key varchar(64) PRIMARY KEY,
  owner_environment text NOT NULL CHECK(owner_environment IN('production','development')),
  state text NOT NULL CHECK(state IN('reserved','attempted')),
  attempt_token uuid,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((state='attempted') = (attempt_token IS NOT NULL))
);
COMMIT;
