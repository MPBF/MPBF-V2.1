ALTER TABLE shift_definitions
  ADD COLUMN IF NOT EXISTS late_checkin_minutes integer NOT NULL DEFAULT 120;
