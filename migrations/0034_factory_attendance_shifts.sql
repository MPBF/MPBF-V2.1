-- Add default factory shifts without modifying existing shift definitions or sessions.
ALTER TABLE shift_definitions
  ADD COLUMN IF NOT EXISTS break_window_start varchar(5),
  ADD COLUMN IF NOT EXISTS break_window_end varchar(5);

INSERT INTO shift_definitions
  (id, name_ar, name_en, start_time, end_time, early_checkin_minutes, late_checkout_minutes,
   break_minutes, next_day_checkin_time, geofence_enabled, geofence_radius_meters, break_window_start, break_window_end)
VALUES
  ('factory-day', 'الوردية النهارية', 'Day shift', '07:00', '15:00', 60, 360, 60, '06:00', false, 300, '09:00', '14:00'),
  ('factory-night', 'الوردية الليلية', 'Night shift', '19:00', '03:00', 60, 360, 60, '18:00', false, 300, '21:00', '02:00')
ON CONFLICT (id) DO NOTHING;
