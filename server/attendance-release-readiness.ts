import { readAttendanceEffectiveDate, readAttendancePolicy } from "./attendance-policy";
import { pool } from "./db";

/** Read-only startup gate. Migrations are applied separately with the deployment role. */
export async function assertAttendanceReleaseReady() {
  const { rows: [schema] } = await pool.query<{ sessions: boolean; exceptions: boolean; correctionLogs: boolean; indexes: boolean }>(`
    SELECT
      (SELECT count(*) = 3 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'attendance_sessions'
          AND column_name IN ('session_status', 'closed_at', 'policy_snapshot')) AS sessions,
      to_regclass('attendance_day_exceptions') IS NOT NULL AS exceptions,
      to_regclass('attendance_correction_logs') IS NOT NULL AS "correctionLogs",
      (SELECT count(*) = 3 FROM pg_index
        WHERE indisvalid AND indisready AND indexrelid IN (
          to_regclass('uniq_attendance_daily_session'), to_regclass('uniq_attendance_open_session'),
          to_regclass('uniq_attendance_day_exception'))) AS indexes
  `);
  if (!schema?.sessions || !schema.exceptions || !schema.correctionLogs || !schema.indexes || !await readAttendanceEffectiveDate()) {
    throw new Error("Attendance schema is not ready. Apply attendance migrations 0032, 0033, and 0036 before starting this release.");
  }
  if (!(await readAttendancePolicy()).configured) {
    throw new Error("Attendance location policy is missing or invalid. Approve and configure it before deployment.");
  }
}
