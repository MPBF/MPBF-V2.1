export const ATTENDANCE_KINDS = ["check_in", "check_out", "start", "end"] as const;
export type AttendanceNotificationKind = typeof ATTENDANCE_KINDS[number];
export const ATTENDANCE_REASON_COPY = {
  automation_disabled: ["الإرسال التلقائي متوقف", "Automatic sending is disabled"],
  kind_disabled: ["نوع الرسالة متوقف", "This message type is disabled"],
  channel_not_ready: ["قناة واتساب غير جاهزة", "WhatsApp channel is not ready"],
  issuer_not_authorized: ["مسؤول التفعيل غير مخوّل حاليًا", "The activation owner is no longer authorized"],
  consent_missing: ["موافقة الإرسال ناقصة", "Sending consent is missing"],
  phone_changed: ["تغير الرقم بعد الموافقة", "Phone changed after consent"],
  phone_invalid: ["رقم الهاتف غير صالح", "Phone number is invalid"],
  approved_leave: ["إجازة معتمدة في تاريخ الوردية", "Approved leave on the shift date"],
  assignment_ineligible: ["تكليف الوردية غير مؤهل", "Shift assignment is not eligible"],
  template_not_ready: ["القالب غير جاهز", "Template is not ready"],
  reminder_expired: ["انتهت نافذة إنشاء التذكير", "Reminder creation window has expired"],
  reminder_not_due: ["لم يحن وقت التذكير", "Reminder is not due yet"],
  before_activation: ["الحدث أو التذكير يسبق التفعيل", "Event or reminder predates activation"],
  already_checked_in: ["سُجل الحضور؛ لا يلزم تذكير البداية", "Already checked in; no start reminder needed"],
  no_open_session: ["لا توجد جلسة حضور مفتوحة", "No open attendance session"],
  event_missing: ["لم يسجل حدث الحضور أو الانصراف", "Check-in or checkout event has not been recorded"],
  event_expired: ["انتهت مهلة تأكيد الحدث", "Event confirmation window has expired"],
  event_future: ["وقت الحدث لم يحن بعد", "Event timestamp is in the future"],
} as const;
export type AttendanceReason = keyof typeof ATTENDANCE_REASON_COPY;
export type AttendanceReadinessRow = {
  user_id: number; name: string; name_ar: string | null;
  assignment_id: number | null; shift_date: string; kind: AttendanceNotificationKind;
  event_at: string | null; reasons: AttendanceReason[]; message_status: string | null;
};
export type AttendanceReadiness = {
  rows: AttendanceReadinessRow[]; total: number; evaluated_at: string; date: string;
};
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
