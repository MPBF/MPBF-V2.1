import i18n, { intlLocale } from "../i18n";
import type { OfficialHolidayType, OvertimeSource } from "../../../shared/official-holidays";

export type DailyAttendanceStatus =
  | "present"
  | "absent"
  | "late"
  | "early_departure"
  | "on_duty"
  | "leave"
  | "incomplete"
  | "excused"
  | "official_holiday"
  | "rest_day"
  | "scheduled";

export type DailyAttendanceFlag =
  | "late"
  | "early_departure"
  | "on_break"
  | "conflicting"
  | "duplicate_actions"
  | "missing_checkout"
  | "undated_leave"
  | "corrected";

export type DailyExpectedEvent = {
  id: number;
  action: "check_in" | "break_start" | "break_end" | "check_out";
  occurredAt: string;
  updatedAt: string;
  source: string;
  siteId: string | null;
  siteName: string | null;
};

export type DailyAttendanceRow = {
  key: string;
  date: string;
  userId: number;
  username: string | null;
  displayName: string | null;
  displayNameAr: string | null;
  sectionId: string | null;
  sectionName: string | null;
  shiftId: string | null;
  shiftNameAr: string | null;
  shiftNameEn: string | null;
  shiftStartTime: string | null;
  shiftEndTime: string | null;
  sessionId: number | null;
  sessionStatus: string | null;
  checkInAt: string | null;
  breakStartAt: string | null;
  breakEndAt: string | null;
  checkOutAt: string | null;
  siteId: string | null;
  siteName: string | null;
  siteDistanceMeters: number | null;
  regularMinutes: number;
  overtimeMinutes: number;
  actualMinutes: number;
  overtimeSource?: OvertimeSource | null;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  status: DailyAttendanceStatus;
  flags: DailyAttendanceFlag[];
  isScheduledWorkday: boolean;
  isRestDay: boolean;
  isOfficialHoliday?: boolean;
  officialHolidayNameAr?: string | null;
  officialHolidayNameEn?: string | null;
  officialHolidayType?: OfficialHolidayType | null;
  correctionCount: number;
  expectedEvents: DailyExpectedEvent[];
};

export type DailyAttendanceResponse = {
  date: string | null;
  from: string;
  to: string;
  counts: Record<DailyAttendanceStatus | "total", number>;
  rows: DailyAttendanceRow[];
};

export type PeriodAttendanceSummaryRow = {
  id: number;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  section_id: string | null;
  section_name: string | null;
  scheduledDays: number;
  attendedDays: number;
  daysWorked: number;
  absentDays: number;
  leaveDays: number;
  excusedDays: number;
  officialHolidayDays?: number;
  restDays: number;
  incompleteDays: number;
  onDutyDays: number;
  actualMinutes: number;
  workedMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  regularOvertimeMinutes?: number;
  restDayOvertimeMinutes?: number;
  holidayOvertimeMinutes?: number;
  lateMinutes: number;
  lateCount: number;
  earlyDepartureMinutes: number;
  earlyDepartureCount: number;
  adherenceRate: number | null;
};

export type CorrectionAuditEvent = {
  id?: number;
  action: string;
  occurred_at: string;
  source?: string;
  site_id?: string | null;
  site_name?: string | null;
};

export type CorrectionAuditLog = {
  id: number;
  user_id: number;
  session_id: number | null;
  shift_date: string;
  actor_id: number;
  actor_username: string | null;
  actor_name_ar: string | null;
  actor_name_en: string | null;
  reason: string;
  original_events: CorrectionAuditEvent[];
  corrected_events: CorrectionAuditEvent[];
  source: string;
  created_at: string;
};

export const STATUS_META: Record<DailyAttendanceStatus, { ar: string; en: string; shortAr: string; shortEn: string; tone: string }> = {
  present: { ar: "حاضر", en: "Present", shortAr: "حاضر", shortEn: "Present", tone: "present" },
  late: { ar: "متأخر", en: "Late", shortAr: "متأخر", shortEn: "Late", tone: "late" },
  early_departure: { ar: "انصراف مبكر", en: "Early departure", shortAr: "مبكر", shortEn: "Early", tone: "early" },
  on_duty: { ar: "على رأس العمل", en: "On duty", shortAr: "يعمل", shortEn: "Active", tone: "on-duty" },
  absent: { ar: "غائب", en: "Absent", shortAr: "غائب", shortEn: "Absent", tone: "absent" },
  leave: { ar: "إجازة", en: "Leave", shortAr: "إجازة", shortEn: "Leave", tone: "leave" },
  incomplete: { ar: "سجل ناقص يحتاج مراجعة", en: "Incomplete – needs review", shortAr: "ناقص", shortEn: "Incomplete", tone: "incomplete" },
  excused: { ar: "مستثنى", en: "Excused", shortAr: "مستثنى", shortEn: "Excused", tone: "excused" },
  official_holiday: { ar: "عطلة رسمية", en: "Official holiday", shortAr: "عطلة", shortEn: "Holiday", tone: "holiday" },
  rest_day: { ar: "يوم راحة", en: "Rest day", shortAr: "راحة", shortEn: "Rest", tone: "rest" },
  scheduled: { ar: "لم يسجل بعد", en: "Not checked in", shortAr: "مجدول", shortEn: "Pending", tone: "scheduled" },
};

export function statusLabel(status: DailyAttendanceStatus): string {
  const meta = STATUS_META[status];
  return i18n.language === "en" ? meta.en : meta.ar;
}

export function statusShortLabel(status: DailyAttendanceStatus): string {
  const meta = STATUS_META[status];
  return i18n.language === "en" ? meta.shortEn : meta.shortAr;
}

export function formatHM(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes)) return "—";
  const rounded = Math.max(0, Math.round(minutes));
  return `${String(Math.floor(rounded / 60)).padStart(2, "0")}:${String(rounded % 60).padStart(2, "0")}`;
}

export function formatMinutesShort(minutes: number): string {
  if (!minutes || minutes <= 0) return "—";
  const isEn = i18n.language === "en";
  if (minutes < 60) return isEn ? `${minutes}m` : `${minutes} د`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (isEn) return m ? `${h}h ${m}m` : `${h}h`;
  return m ? `${h} س ${m} د` : `${h} س`;
}

export function formatRiyadhTimeOnly(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Riyadh",
  }).format(new Date(iso));
}

export function formatRiyadhClock(iso: string | null, accountingDate: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  const time = new Intl.DateTimeFormat(intlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Riyadh",
  }).format(date);
  const actualDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  return actualDate === accountingDate ? time : `${time} · ${actualDate}`;
}

export function formatRiyadhDateTime(iso: string): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  }).format(new Date(iso));
}

export function displayEmployeeName(row: {
  userId?: number;
  id?: number;
  displayName?: string | null;
  displayNameAr?: string | null;
  display_name?: string | null;
  display_name_ar?: string | null;
  username?: string | null;
}): string {
  const isEn = i18n.language === "en";
  const ar = row.displayNameAr ?? row.display_name_ar;
  const en = row.displayName ?? row.display_name;
  const uid = row.userId ?? row.id ?? "";
  if (isEn) return (en && !/[\u0600-\u06ff]/.test(en) ? en : row.username) || `User ${uid}`;
  return ar || en || row.username || `مستخدم ${uid}`;
}

export function displayShiftName(row: {
  shiftId: string | null;
  shiftNameAr: string | null;
  shiftNameEn: string | null;
}): string {
  if (!row.shiftId && !row.shiftNameAr && !row.shiftNameEn) return "—";
  if (i18n.language === "en") {
    if (row.shiftNameEn && !/[\u0600-\u06ff]/.test(row.shiftNameEn)) return row.shiftNameEn;
    if (row.shiftId && !/[\u0600-\u06ff]/.test(row.shiftId)) return row.shiftId;
    return "—";
  }
  return row.shiftNameAr || row.shiftNameEn || row.shiftId || "—";
}
