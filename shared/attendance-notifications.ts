export const ATTENDANCE_KINDS = ["check_in", "check_out", "start", "end"] as const;
export type AttendanceNotificationKind = typeof ATTENDANCE_KINDS[number];
export type AttendanceNotificationSettings = {
  enabled: boolean;
  confirmations: boolean;
  reminders: boolean;
  start_minutes: number;
  end_minutes: number;
  check_in_template: number | null;
  check_out_template: number | null;
  start_template: number | null;
  end_template: number | null;
};
