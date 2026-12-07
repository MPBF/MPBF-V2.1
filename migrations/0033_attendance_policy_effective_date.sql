-- Record the first Riyadh accounting date of the new policy once.
-- An existing installation uses its earliest employee check-in under the new policy.
-- A backdated manual correction cannot set the policy start date.
BEGIN;
INSERT INTO system_settings(setting_key, setting_value, setting_type, description, is_editable)
SELECT 'attendance_session_effective_date',
  LEAST((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Riyadh')::date, MIN(session.shift_date))::text,
  'string', 'First accounting date governed by daily attendance policy', false
FROM attendance_sessions session
WHERE session.policy_snapshot IS NOT NULL
  AND EXISTS (SELECT 1 FROM attendance_events event WHERE event.session_id = session.id
    AND event.action = 'check_in' AND event.source = 'employee')
ON CONFLICT (setting_key) DO NOTHING;
COMMIT;
