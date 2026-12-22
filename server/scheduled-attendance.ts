import { shift_definitions, user_shift_assignments } from "@shared/schema";
import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { attendanceDay, type AttendanceBreakMode, type AttendancePolicy } from "../shared/attendance-calculation";
import { findOfficialHolidayForDay, type OfficialHolidayDayInfo } from "../shared/official-holidays";
import { readAttendancePolicy, WEEKLY_REST_DAYS, type ShiftOverridePriority } from "./attendance-policy";
import type { db } from "./db";
import { readApprovedOfficialHolidays } from "./official-holidays";
import { currentShiftOccurrence, parseTimeMinutes, type ShiftDefinition } from "./shift-geofence";

const MINUTE = 60_000;

export const factoryDayShift: ShiftDefinition = {
  id: "factory-day",
  nameAr: "الوردية النهارية",
  nameEn: "Day shift",
  startTime: "07:00",
  endTime: "15:00",
  expectedCheckoutTime: "15:00",
  cutoffTime: "19:00",
  earlyCheckinMinutes: 60,
  lateCheckinMinutes: 120,
  lateCheckoutMinutes: 240,
  breakMinutes: 60,
  breakWindowStart: "09:00",
  breakWindowEnd: "14:00",
  breakMode: "paid_within_limit",
  overtimeEnabled: true,
  overtimeMaxMinutes: 240,
  geofenceEnabled: false,
};

export const factoryNightShift: ShiftDefinition = {
  id: "factory-night",
  nameAr: "الوردية الليلية",
  nameEn: "Night shift",
  startTime: "19:00",
  endTime: "03:00",
  expectedCheckoutTime: "03:00",
  cutoffTime: "07:00",
  earlyCheckinMinutes: 60,
  lateCheckinMinutes: 120,
  lateCheckoutMinutes: 240,
  breakMinutes: 60,
  breakWindowStart: "21:00",
  breakWindowEnd: "02:00",
  breakMode: "paid_within_limit",
  overtimeEnabled: true,
  overtimeMaxMinutes: 240,
  geofenceEnabled: false,
};

export type FactoryShiftDefaults = {
  dailyBasicHours?: number;
  overtimeMultiplier?: number;
  maxDailyOvertimeHours?: number;
  shiftOverridePriority?: ShiftOverridePriority;
};

export function scheduledShift(
  shift: ShiftDefinition,
  now: Date,
  restDay: number,
  factoryDefaults?: FactoryShiftDefaults,
  officialHoliday?: OfficialHolidayDayInfo | null,
) {
  const occurrence = currentShiftOccurrence({ ...shift, lateCheckoutMinutes: 0 }, now);
  // A check-in closes after the shift's configured late check-in allowance (default 120 min).
  const lateCheckinMinutes = Math.max(0, shift.lateCheckinMinutes ?? 120);
  if (!occurrence || +now > +occurrence.shiftStartAt + lateCheckinMinutes * MINUTE) return undefined;
  const { shiftStartAt: start, shiftEndAt: end, shiftDate: day } = occurrence;
  const startMinutes = parseTimeMinutes(shift.startTime)!;
  const clockOffset = (clock?: string | null) => {
    const value = parseTimeMinutes(clock ?? "");
    return value === null ? undefined : (value - startMinutes + 1440) % 1440;
  };
  const breakStart = +start + (clockOffset(shift.breakWindowStart) ?? 120) * MINUTE;
  const breakEnd = Math.min(+start + (clockOffset(shift.breakWindowEnd) ?? 420) * MINUTE, +end);

  const expectedCheckoutOffset = clockOffset(shift.expectedCheckoutTime);
  const expectedCheckout = expectedCheckoutOffset !== undefined && expectedCheckoutOffset > 0
    ? new Date(+start + expectedCheckoutOffset * MINUTE)
    : end;

  const cutoffOffset = clockOffset(shift.cutoffTime);
  const checkoutEnd = cutoffOffset !== undefined
    ? new Date(+start + (cutoffOffset === 0 ? 1440 : cutoffOffset) * MINUTE)
    : new Date(+end + shift.lateCheckoutMinutes * MINUTE);

  const fri = new Date(day + "T12:00:00+03:00").getUTCDay() === restDay;
  const factoryOnly = factoryDefaults?.shiftOverridePriority === "factory_only";
  const basicWindowMinutes = (factoryDefaults?.dailyBasicHours ?? 8) * 60;
  const breakMode: AttendanceBreakMode = factoryOnly ? "paid_within_limit" : (shift.breakMode ?? "paid_within_limit");
  const overtimeEnabled = factoryOnly ? true : (shift.overtimeEnabled ?? true);
  const factoryMaxOvertime = factoryDefaults?.maxDailyOvertimeHours !== undefined
    ? factoryDefaults.maxDailyOvertimeHours * 60
    : undefined;
  const overtimeMaxMinutes = factoryOnly
    ? factoryMaxOvertime
    : (shift.overtimeMaxMinutes ?? factoryMaxOvertime);
  const overtimeMultiplier = factoryOnly
    ? (factoryDefaults?.overtimeMultiplier ?? 1.5)
    : (shift.overtimeMultiplier ?? factoryDefaults?.overtimeMultiplier ?? 1.5);

  const rawMaxMinutes = Math.round((+checkoutEnd - +occurrence.start) / MINUTE);
  const maxSessionMinutes = Math.min(1440, Math.max(1, rawMaxMinutes));

  const policy: AttendancePolicy = {
    creditRule: "eight_hours",
    creditStartAt: start.toISOString(),
    weeklyRest: fri,
    ...(officialHoliday ? {
      officialHoliday: true,
      officialHolidayNameAr: officialHoliday.nameAr,
      officialHolidayNameEn: officialHoliday.nameEn,
      officialHolidayType: officialHoliday.type,
      officialHolidayWorkedRule: "all_hours_overtime" as const,
    } : {}),
    maxSessionMinutes,
    basicWindowMinutes,
    basicBreakMinutes: Math.min(60, shift.breakMinutes ?? 60),
    breakMode,
    overtimeEnabled,
    ...(overtimeMaxMinutes !== undefined ? { overtimeMaxMinutes } : {}),
    overtimeMultiplier,
    cutoffAt: checkoutEnd.toISOString(),
    breakStartAt: new Date(breakStart).toISOString(),
    breakEndAt: new Date(breakEnd).toISOString(),
    checkoutStartAt: expectedCheckout.toISOString(),
  };

  return {
    day,
    start,
    end,
    checkoutEnd,
    policy,
    checkInStart: occurrence.start,
    canCheckIn: true as const,
    startTime: shift.startTime,
    endTime: shift.endTime,
    cutoffTime: shift.cutoffTime ?? null,
    id: shift.id,
    name: shift.nameAr || shift.nameEn || shift.id,
  };
}

export async function readWeeklyRestDay(reader: Pick<typeof db, "select">) {
  const policy = await readAttendancePolicy(reader);
  const day = (WEEKLY_REST_DAYS as readonly string[]).indexOf(policy.weeklyRestDay);
  return day < 0 ? 5 : day;
}

function formatClockMinutes(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hours = Math.floor(normalized / 60);
  const minutes = normalized % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export async function readScheduledShift(
  reader: Pick<typeof db, "select">,
  userId: number,
  now: Date,
  accountingDay?: string,
) {
  const lookupAt = accountingDay ? new Date(`${accountingDay}T23:59:59+03:00`) : now;
  const [[assigned], factoryPolicy, approvedHolidays] = await Promise.all([
    reader.select({ shift: shift_definitions, assignmentId: user_shift_assignments.id })
      .from(user_shift_assignments)
      .innerJoin(shift_definitions, eq(shift_definitions.id, user_shift_assignments.shift_id))
      .where(and(
        eq(user_shift_assignments.user_id, userId),
        lte(user_shift_assignments.assigned_at, lookupAt),
        or(isNull(user_shift_assignments.unassigned_at), gt(user_shift_assignments.unassigned_at, lookupAt)),
        eq(shift_definitions.is_active, true),
      ))
      .orderBy(desc(user_shift_assignments.assigned_at), desc(user_shift_assignments.id))
      .limit(1),
    readAttendancePolicy(reader),
    readApprovedOfficialHolidays(reader),
  ]);

  const restDayIndex = (WEEKLY_REST_DAYS as readonly string[]).indexOf(factoryPolicy.weeklyRestDay);
  const restDay = restDayIndex < 0 ? 5 : restDayIndex;

  const row = assigned?.shift;
  const shift: ShiftDefinition = row ? {
    id: row.id,
    nameAr: row.name_ar,
    nameEn: row.name_en ?? undefined,
    startTime: row.start_time,
    endTime: row.end_time,
    earlyCheckinMinutes: row.early_checkin_minutes,
    lateCheckinMinutes: row.late_checkin_minutes ?? 120,
    lateCheckoutMinutes: row.late_checkout_minutes,
    breakMinutes: row.break_minutes,
    breakWindowStart: row.break_window_start,
    breakWindowEnd: row.break_window_end,
    cutoffTime: row.cutoff_time,
    expectedCheckoutTime: row.expected_checkout_time,
    breakMode: row.break_mode,
    overtimeEnabled: row.overtime_enabled,
    overtimeMaxMinutes: row.overtime_max_minutes,
    overtimeMultiplier: row.overtime_multiplier == null ? null : Number(row.overtime_multiplier),
    allowedSiteIds: row.allowed_site_ids,
    geofenceEnabled: row.geofence_enabled,
  } : factoryDayShift;

  const shiftClock = accountingDay ? new Date(`${accountingDay}T${shift.startTime}:00+03:00`) : now;
  const provisionalOccurrence = currentShiftOccurrence({ ...shift, lateCheckoutMinutes: 0 }, shiftClock);
  const matchedHoliday = provisionalOccurrence
    ? findOfficialHolidayForDay(provisionalOccurrence.shiftDate, approvedHolidays.holidays)
    : null;
  const matched = scheduledShift(shift, shiftClock, restDay, {
    dailyBasicHours: factoryPolicy.dailyBasicHours,
    overtimeMultiplier: factoryPolicy.overtimeMultiplier,
    maxDailyOvertimeHours: factoryPolicy.maxDailyOvertimeHours,
    shiftOverridePriority: factoryPolicy.shiftOverridePriority,
  }, matchedHoliday);

  const startMinutes = parseTimeMinutes(shift.startTime);
  const earlyCheckinMinutes = Math.max(0, shift.earlyCheckinMinutes ?? 0);
  const lateCheckinMinutes = Math.max(0, shift.lateCheckinMinutes ?? 120);
  const checkInWindowStart = startMinutes !== null ? formatClockMinutes(startMinutes - earlyCheckinMinutes) : null;
  const checkInWindowEnd = startMinutes !== null ? formatClockMinutes(startMinutes + lateCheckinMinutes) : null;

  return matched ? {
    ...matched,
    assignmentId: assigned?.assignmentId,
    earlyCheckinMinutes,
    lateCheckinMinutes,
    checkInWindowStart,
    checkInWindowEnd,
  } : {
    id: shift.id,
    name: shift.nameAr || shift.nameEn || shift.id,
    startTime: shift.startTime,
    endTime: shift.endTime,
    cutoffTime: shift.cutoffTime ?? null,
    earlyCheckinMinutes,
    lateCheckinMinutes,
    checkInWindowStart,
    checkInWindowEnd,
    day: attendanceDay(now),
    canCheckIn: false as const,
  };
}

export function shiftAllowsAction(policy: AttendancePolicy | null, action: string, now: Date) {
  if (policy?.creditRule !== "eight_hours") return true;
  if (policy.cutoffAt && +now > Date.parse(policy.cutoffAt)) return false;
  const withinBreak = +now >= Date.parse(policy.breakStartAt ?? "") && +now <= Date.parse(policy.breakEndAt ?? "");
  if (action === "break_start") return withinBreak;
  // Allow a late return to be recorded so the excess break can be accounted for.
  if (action === "break_end") return true;
  return action === "check_out" && +now >= Date.parse(policy.checkoutStartAt ?? "");
}
