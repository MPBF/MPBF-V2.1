BEGIN;
-- Opt-in only. Applying this migration does not fetch historical or live media.
CREATE TABLE IF NOT EXISTS notification_whatsapp_media_policy (
  id integer PRIMARY KEY CHECK(id=1),
  enabled boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  CHECK(NOT enabled OR activated_at IS NOT NULL)
);
INSERT INTO notification_whatsapp_media_policy(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS notification_whatsapp_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  archive_key varchar(500) NOT NULL UNIQUE REFERENCES notification_whatsapp_archive(archive_key),
  phone_number_id varchar(40) NOT NULL,
  media_id varchar(40) NOT NULL CHECK(media_id ~ '^[0-9]{1,40}$'),
  media_type varchar(20) NOT NULL CHECK(media_type IN('image','audio','video','document')),
  state varchar(30) NOT NULL DEFAULT 'queued'
    CHECK(state IN('queued','downloading','uploading','stored','failed','rejected','capacity_exceeded','uncertain')),
  object_key varchar(200) NOT NULL UNIQUE,
  allocated_bytes bigint NOT NULL DEFAULT 0 CHECK(allocated_bytes BETWEEN 0 AND 26214400),
  byte_size integer CHECK(byte_size BETWEEN 1 AND 26214400),
  mime varchar(150),
  sha256 varchar(64),
  attempts integer NOT NULL DEFAULT 0,
  lease uuid,
  error_code varchar(60),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(state <> 'stored' OR (byte_size IS NOT NULL AND mime IS NOT NULL AND sha256 IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS notification_whatsapp_media_pending
  ON notification_whatsapp_media(created_at) WHERE state='queued';
COMMIT;
