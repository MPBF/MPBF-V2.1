-- Additive migration: unify factory attendance sites, configurable shift cutoff/break/overtime rules,
-- assignment effective dates, and matched site metadata on attendance events.
-- Preserves all historical records.
BEGIN;

ALTER TABLE shift_definitions
  ADD COLUMN IF NOT EXISTS allowed_site_ids jsonb,
  ADD COLUMN IF NOT EXISTS cutoff_time varchar(5),
  ADD COLUMN IF NOT EXISTS expected_checkout_time varchar(5),
  ADD COLUMN IF NOT EXISTS break_mode varchar(24) NOT NULL DEFAULT 'paid_within_limit',
  ADD COLUMN IF NOT EXISTS overtime_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS overtime_max_minutes integer,
  ADD COLUMN IF NOT EXISTS overtime_multiplier numeric(4, 2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shift_definitions_break_mode_check'
  ) THEN
    ALTER TABLE shift_definitions
      ADD CONSTRAINT shift_definitions_break_mode_check
      CHECK (break_mode IN ('paid_within_limit', 'unpaid_deducted', 'fixed_deducted'));
  END IF;
END $$;

ALTER TABLE user_shift_assignments
  ADD COLUMN IF NOT EXISTS effective_date date;

UPDATE user_shift_assignments
  SET effective_date = (assigned_at AT TIME ZONE 'Asia/Riyadh')::date
  WHERE effective_date IS NULL;

ALTER TABLE attendance_events
  ADD COLUMN IF NOT EXISTS site_id varchar(80),
  ADD COLUMN IF NOT EXISTS site_name varchar(120),
  ADD COLUMN IF NOT EXISTS site_distance_meters integer;

INSERT INTO shift_definitions (
  id, name_ar, name_en, start_time, end_time,
  early_checkin_minutes, late_checkout_minutes, break_minutes,
  next_day_checkin_time, geofence_enabled, geofence_radius_meters,
  break_window_start, break_window_end,
  cutoff_time, expected_checkout_time, break_mode, overtime_enabled, overtime_max_minutes
) VALUES
  ('factory-day', 'الوردية النهارية', 'Day shift', '07:00', '15:00', 60, 240, 60, '06:00', false, 300, '09:00', '14:00', '19:00', '15:00', 'paid_within_limit', true, 240),
  ('factory-night', 'الوردية الليلية', 'Night shift', '19:00', '03:00', 60, 240, 60, '18:00', false, 300, '21:00', '02:00', '07:00', '03:00', 'paid_within_limit', true, 240)
ON CONFLICT (id) DO NOTHING;

UPDATE shift_definitions
  SET cutoff_time = COALESCE(cutoff_time, '19:00'),
      expected_checkout_time = COALESCE(expected_checkout_time, '15:00'),
      overtime_max_minutes = COALESCE(overtime_max_minutes, 240),
      geofence_enabled = CASE WHEN geofence_center_lat IS NULL AND geofence_center_lng IS NULL THEN false ELSE geofence_enabled END
  WHERE id = 'factory-day';

UPDATE shift_definitions
  SET cutoff_time = COALESCE(cutoff_time, '07:00'),
      expected_checkout_time = COALESCE(expected_checkout_time, '03:00'),
      overtime_max_minutes = COALESCE(overtime_max_minutes, 240),
      geofence_enabled = CASE WHEN geofence_center_lat IS NULL AND geofence_center_lng IS NULL THEN false ELSE geofence_enabled END
  WHERE id = 'factory-night';

COMMIT;
