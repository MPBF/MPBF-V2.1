import { and, eq, gt, gte, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { administrative_requests, attendance_day_exceptions, attendance_events, attendance_sessions, sections, shift_definitions, user_shift_assignments, users } from "../shared/schema";
import { db } from "./db";
import { readAttendanceEffectiveDate, readAttendancePolicy, WEEKLY_REST_DAYS } from "./attendance-policy";
import { readApprovedOfficialHolidays } from "./official-holidays";
import { reconcileAttendanceSessions } from "./attendance-session-expiry";
import { computeDailyAttendanceRange } from "./hr-daily-attendance";
import { dayRange } from "./hr-report";

/** One reconciled input pipeline for daily attendance, period summary and payroll. */
export async function loadReconciledAttendance(options: {
  from: string; to: string; userId?: number | null; sectionId?: string; now?: Date;
}) {
  const { from, to, userId, sectionId } = options;
  const now = options.now ?? new Date();
  await reconcileAttendanceSessions();
  const start = dayRange(from).start, end = dayRange(to).end;
  if (end <= start || +end - +start > 366 * 86400000) throw Object.assign(new Error("Invalid attendance period."), { status: 400 });
  const conditions: SQL[] = [eq(users.status, "active"), eq(users.include_in_attendance, true), eq(users.is_system_user, false)];
  if (userId) conditions.push(eq(users.id, userId));
  if (sectionId) conditions.push(eq(users.section_id, sectionId));
  const shiftDay = (day: string, delta: number) => new Date(+new Date(`${day}T00:00:00Z`) + delta * 86400000).toISOString().slice(0, 10);
  const [employees, shifts, sessions, assignments, leaves, exceptions, effectiveDate, policy, approvedHolidays] = await Promise.all([
    db.select({ id: users.id, username: users.username, displayName: users.display_name, displayNameAr: users.display_name_ar,
      sectionId: users.section_id, sectionName: sql<string | null>`COALESCE(${sections.name_ar}, ${sections.name})`,
      serviceStart: users.service_start_date, createdAt: users.created_at }).from(users)
      .leftJoin(sections, eq(users.section_id, sections.id)).where(and(...conditions)).orderBy(users.display_name_ar, users.display_name, users.username),
    db.select({ id: shift_definitions.id, nameAr: shift_definitions.name_ar, nameEn: shift_definitions.name_en,
      startTime: shift_definitions.start_time, endTime: shift_definitions.end_time, expectedCheckoutTime: shift_definitions.expected_checkout_time,
      cutoffTime: shift_definitions.cutoff_time, earlyCheckinMinutes: shift_definitions.early_checkin_minutes,
      lateCheckoutMinutes: shift_definitions.late_checkout_minutes, breakMinutes: shift_definitions.break_minutes }).from(shift_definitions),
    db.select({ id: attendance_sessions.id, userId: attendance_sessions.user_id, shiftId: attendance_sessions.shift_id,
      shiftDate: attendance_sessions.shift_date, shiftStartAt: attendance_sessions.shift_start_at, shiftEndAt: attendance_sessions.shift_end_at,
      windowEndAt: attendance_sessions.window_end_at, expectedMinutes: attendance_sessions.expected_minutes,
      checkInAt: attendance_sessions.check_in_at, checkOutAt: attendance_sessions.check_out_at,
      policy: attendance_sessions.policy_snapshot, sessionStatus: attendance_sessions.session_status }).from(attendance_sessions)
      .innerJoin(users, eq(users.id, attendance_sessions.user_id)).where(and(...conditions,
        gte(attendance_sessions.shift_date, shiftDay(from, -2)), lte(attendance_sessions.shift_date, shiftDay(to, 2)))),
    db.select({ id: user_shift_assignments.id, userId: user_shift_assignments.user_id, shiftId: user_shift_assignments.shift_id,
      effectiveDate: user_shift_assignments.effective_date, assignedAt: user_shift_assignments.assigned_at,
      unassignedAt: user_shift_assignments.unassigned_at }).from(user_shift_assignments).innerJoin(users, eq(users.id, user_shift_assignments.user_id))
      .where(and(...conditions, or(lte(user_shift_assignments.effective_date, to),
        and(isNull(user_shift_assignments.effective_date), lt(user_shift_assignments.assigned_at, end))),
      or(isNull(user_shift_assignments.unassigned_at), gt(user_shift_assignments.unassigned_at, start)))),
    db.select({ userId: administrative_requests.user_id, start: administrative_requests.leave_start_date, end: administrative_requests.leave_end_date })
      .from(administrative_requests).where(and(eq(administrative_requests.type, "leave"), eq(administrative_requests.status, "approved"),
        or(isNull(administrative_requests.leave_start_date), isNull(administrative_requests.leave_end_date),
          and(lte(administrative_requests.leave_start_date, to), gte(administrative_requests.leave_end_date, from))))),
    db.select({ userId: attendance_day_exceptions.user_id, accountingDate: attendance_day_exceptions.accounting_date })
      .from(attendance_day_exceptions).where(and(gte(attendance_day_exceptions.accounting_date, from), lte(attendance_day_exceptions.accounting_date, to))),
    readAttendanceEffectiveDate(), readAttendancePolicy(), readApprovedOfficialHolidays(),
  ]);
  const events = await db.select({ id: attendance_events.id, userId: attendance_events.user_id,
    assignmentId: attendance_events.shift_assignment_id, sessionId: attendance_events.session_id, action: attendance_events.action,
    occurredAt: attendance_events.occurred_at, updatedAt: attendance_events.updated_at, source: attendance_events.source,
    siteId: attendance_events.site_id, siteName: attendance_events.site_name, siteDistanceMeters: attendance_events.site_distance_meters })
    .from(attendance_events).innerJoin(users, eq(users.id, attendance_events.user_id)).where(and(...conditions,
      or(and(gte(attendance_events.occurred_at, new Date(+start - 2 * 86400000)), lt(attendance_events.occurred_at, new Date(+end + 2 * 86400000))),
        sessions.length ? inArray(attendance_events.session_id, sessions.map(row => row.id)) : sql`false`)))
    .orderBy(attendance_events.occurred_at, attendance_events.id);
  const weeklyRestDay = WEEKLY_REST_DAYS.indexOf(policy.weeklyRestDay);
  const dailyRows = computeDailyAttendanceRange({ from, to, employees, shifts, sessions, assignments, events, leaves, exceptions,
    now, effectiveDate, weeklyRestDay, scheduledAttendance: Boolean(policy.scheduledAttendance),
    officialHolidays: approvedHolidays.holidays });
  return { employees, dailyRows, policy, approvedHolidays };
}
