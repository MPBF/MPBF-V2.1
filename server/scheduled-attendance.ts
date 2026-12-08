import { shift_definitions, system_settings, user_shift_assignments } from "@shared/schema";
import { and, eq, isNull, lte } from "drizzle-orm";
import { attendanceDay, type AttendancePolicy } from "../shared/attendance-calculation";
import type { db } from "./db";
import { currentShiftOccurrence, parseTimeMinutes, type ShiftDefinition } from "./shift-geofence";

const MINUTE = 60_000;
const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export const factoryDayShift: ShiftDefinition = {
  id: "factory-day", nameAr: "الوردية النهارية", startTime: "07:00", endTime: "15:00",
  earlyCheckinMinutes: 60, lateCheckoutMinutes: 360, breakMinutes: 60, geofenceEnabled: true,
};

export function scheduledShift(shift: ShiftDefinition, now: Date, restDay: number) {
  const occurrence = currentShiftOccurrence({ ...shift, lateCheckoutMinutes: 0 }, now);
  // A check-in closes two hours after the occurrence starts even when checkout is later.
  if (!occurrence || +now > +occurrence.shiftStartAt + 120 * MINUTE) return undefined;
  const { shiftStartAt: start, shiftEndAt: end, shiftDate: day } = occurrence;
  const startMinutes = parseTimeMinutes(shift.startTime)!;
  const clockOffset = (clock?: string | null) => {
    const value = parseTimeMinutes(clock ?? "");
    return value === null ? undefined : (value - startMinutes + 1440) % 1440;
  };
  const breakStart = +start + (clockOffset(shift.breakWindowStart) ?? 120) * MINUTE;
  const breakEnd = Math.min(+start + (clockOffset(shift.breakWindowEnd) ?? 420) * MINUTE, +end);
  const checkoutEnd = new Date(+end + shift.lateCheckoutMinutes * MINUTE);
  const fri = new Date(day + "T12:00:00+03:00").getUTCDay() === restDay;
  const policy: AttendancePolicy = {
    creditRule: "eight_hours",
    creditStartAt: start.toISOString(),
    weeklyRest: fri,
    maxSessionMinutes: (+checkoutEnd - +occurrence.start) / MINUTE,
    basicWindowMinutes: 480,
    basicBreakMinutes: Math.min(60, shift.breakMinutes ?? 60),
    breakStartAt: new Date(breakStart).toISOString(),
    breakEndAt: new Date(breakEnd).toISOString(),
    checkoutStartAt: end.toISOString(),
  };
  return { day, start, end, checkoutEnd, policy, checkInStart: occurrence.start,
    canCheckIn: true as const, startTime: shift.startTime, endTime: shift.endTime, id: shift.id, name: shift.nameAr };
}

export async function readWeeklyRestDay(reader: Pick<typeof db, "select">) {
  const [setting] = await reader.select({ value: system_settings.setting_value }).from(system_settings)
    .where(eq(system_settings.setting_key, "weekly_holiday_day"));
  const day = weekdays.indexOf(setting?.value ?? "");
  return day < 0 ? 5 : day;
}

export async function readScheduledShift(reader: Pick<typeof db, "select">, userId: number, now: Date, accountingDay?: string) {
  const [[assigned], restDay] = await Promise.all([
    reader.select({ shift: shift_definitions, assignmentId: user_shift_assignments.id })
      .from(user_shift_assignments)
      .innerJoin(shift_definitions, eq(shift_definitions.id, user_shift_assignments.shift_id))
      .where(and(eq(user_shift_assignments.user_id, userId), isNull(user_shift_assignments.unassigned_at),
        lte(user_shift_assignments.assigned_at, now), eq(shift_definitions.is_active, true))).limit(1),
    readWeeklyRestDay(reader),
  ]);
  const row = assigned?.shift;
  const shift = row ? {
    id: row.id, nameAr: row.name_ar, startTime: row.start_time, endTime: row.end_time,
    earlyCheckinMinutes: row.early_checkin_minutes, lateCheckoutMinutes: row.late_checkout_minutes,
    breakMinutes: row.break_minutes, breakWindowStart: row.break_window_start,
    breakWindowEnd: row.break_window_end, geofenceEnabled: true,
  } : factoryDayShift;
  const shiftClock = accountingDay ? new Date(`${accountingDay}T${shift.startTime}:00+03:00`) : now;
  const matched = scheduledShift(shift, shiftClock, restDay);
  return matched ? { ...matched, assignmentId: assigned?.assignmentId } : {
    id: shift.id, name: shift.nameAr, startTime: shift.startTime, endTime: shift.endTime,
    day: attendanceDay(now), canCheckIn: false as const,
  };
}

export function shiftAllowsAction(policy: AttendancePolicy | null, action: string, now: Date) {
  if (policy?.creditRule !== "eight_hours") return true;
  const withinBreak = +now >= Date.parse(policy.breakStartAt ?? "") && +now <= Date.parse(policy.breakEndAt ?? "");
  if (action === "break_start") return withinBreak;
  // Allow a late return to be recorded so the excess break can be accounted for.
  if (action === "break_end") return true;
  return action === "check_out" && +now >= Date.parse(policy.checkoutStartAt ?? "");
}
