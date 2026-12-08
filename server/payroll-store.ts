import { and, eq, gte, isNull, lt, or, sql } from "drizzle-orm";
import {
  administrative_requests, attendance_day_exceptions, attendance_events, attendance_sessions, payroll_months, payroll_reviews,
  shift_definitions, system_settings, user_shift_assignments, users,
} from "@shared/schema";
import type { PayrollEntry, PayrollMonth, PayrollSavedReport } from "@shared/payroll";
import { db } from "./db";
import { attendancePayroll } from "./payroll-attendance";
import { monthDays, payrollError, payrollTotals } from "./payroll-engine";
import { readWeeklyRestDay } from "./scheduled-attendance";
import { readAttendanceEffectiveDate, readAttendancePolicy } from "./attendance-policy";
import { readSalaryDefaults } from "./salary-store";

/** Historical money belongs to the review, never today's month or salary register. */
export async function readPayrollReview(month: string, revision: number): Promise<PayrollSavedReport> {
  monthDays(month);
  const [review] = await db.select().from(payroll_reviews).where(and(
    eq(payroll_reviews.month, month), eq(payroll_reviews.revision, revision),
  ));
  if (!review) payrollError("Saved payroll revision was not found for this month.", 404);
  const employees = review.entries.length ? await db.select({
    id: users.id, nameAr: users.display_name_ar, nameEn: users.display_name, username: users.username,
  }).from(users).where(and(eq(users.include_in_attendance, true),
    sql`${users.id} IN (${sql.join(review.entries.map(entry => sql`${entry.userId}`), sql`, `)})`)) : [];
  const allowed = new Set(employees.map(employee => employee.id));
  return { month: review.month, revision: review.revision,
    status: review.action === "approve" ? "approved" : "draft",
    entries: review.entries.filter(entry => allowed.has(entry.userId)),
    totals: Object.fromEntries(Object.entries(review.totals).filter(([id]) => allowed.has(Number(id)))), employees };
}

export async function readPayrollMonth(month: string): Promise<PayrollMonth> {
  monthDays(month);
  const [[snapshot], salaryDefaults] = await Promise.all([
    db.select().from(payroll_months).where(eq(payroll_months.month, month)),
    readSalaryDefaults(),
  ]);
  const storedEntries = snapshot?.entries ?? [];
  const roster = await db.select({
    id: users.id, nameAr: users.display_name_ar, nameEn: users.display_name, username: users.username,
  }).from(users).where(and(eq(users.include_in_attendance, true), or(
    eq(users.status, "active"),
    // Saved historic employees remain visible even if they are now inactive.
    storedEntries.length ? sql`${users.id} IN (${sql.join(storedEntries.map(entry => sql`${entry.userId}`), sql`, `)})` : sql`false`,
  ))).orderBy(users.id);
  const visibleUsers = await db.select({ id: users.id }).from(users).where(eq(users.include_in_attendance, true));
  const allowed = new Set(visibleUsers.map(user => user.id));
  const entries = storedEntries.filter(entry => allowed.has(entry.userId));
  const reviews = await db.select().from(payroll_reviews).where(eq(payroll_reviews.month, month)).orderBy(payroll_reviews.revision);
  return { month, revision: snapshot?.revision ?? 0, status: snapshot?.status === "approved" ? "approved" : "draft",
    canReopen: false,
    reviews: reviews.map(review => ({ id: review.id, revision: review.revision, action: review.action,
      totals: Object.fromEntries(Object.entries(review.totals).filter(([id]) => allowed.has(Number(id)))),
      actorId: review.actor_id, reason: review.reason, createdAt: review.created_at.toISOString(),
      entries: review.entries.filter(entry => allowed.has(entry.userId)) })),
    employees: roster, salaryDefaults: Object.fromEntries(Object.entries(salaryDefaults).filter(([id]) => allowed.has(Number(id)))),
    entries, totals: payrollTotals(entries, month) };
}

export async function actualPayrollMonth(month: string, previous: PayrollEntry[]) {
  const dates = monthDays(month), first = dates[0], last = dates[dates.length - 1];
  const start = new Date(`${first}T00:00:00+03:00`);
  const end = new Date(+new Date(`${last}T00:00:00+03:00`) + 86400000);
  const [roster, effectiveDate, policy] = await Promise.all([readPayrollMonth(month), readAttendanceEffectiveDate(), readAttendancePolicy()]);
  const weeklyRestDay = policy.scheduledAttendance ? await readWeeklyRestDay(db) : undefined;
  if (!roster.employees.length) return [];
  const scope = sql`${users.id} IN (${sql.join(roster.employees.map(employee => sql`${employee.id}`), sql`, `)})`;
  const [employees, assignments, sessions, events, leaves, exceptions, [overtimeSetting]] = await Promise.all([
    db.select({ id: users.id, serviceStart: users.service_start_date, createdAt: users.created_at })
      .from(users).where(scope),
    effectiveDate && first > effectiveDate ? Promise.resolve([]) : db.select({
      userId: user_shift_assignments.user_id, start: shift_definitions.start_time, end: shift_definitions.end_time,
      assignedAt: user_shift_assignments.assigned_at, unassignedAt: user_shift_assignments.unassigned_at,
      grace: shift_definitions.late_checkout_minutes,
    }).from(user_shift_assignments).innerJoin(users, eq(users.id, user_shift_assignments.user_id))
      .innerJoin(shift_definitions, eq(shift_definitions.id, user_shift_assignments.shift_id))
      .where(and(scope, lt(user_shift_assignments.assigned_at, end),
        or(isNull(user_shift_assignments.unassigned_at), gte(user_shift_assignments.unassigned_at, start)))),
    db.select({
      id: attendance_sessions.id, userId: attendance_sessions.user_id, date: attendance_sessions.shift_date,
      checkIn: attendance_sessions.check_in_at, checkOut: attendance_sessions.check_out_at,
      windowEnd: attendance_sessions.window_end_at,
      policy: attendance_sessions.policy_snapshot,
      sessionStatus: attendance_sessions.session_status,
    }).from(attendance_sessions).innerJoin(users, eq(users.id, attendance_sessions.user_id))
      .where(and(scope, gte(attendance_sessions.shift_date, first), sql`${attendance_sessions.shift_date} <= ${last}`)),
    db.select({
      id: attendance_events.id, userId: attendance_events.user_id, sessionId: attendance_events.session_id,
      action: attendance_events.action, at: attendance_events.occurred_at,
    }).from(attendance_events).innerJoin(users, eq(users.id, attendance_events.user_id))
      .leftJoin(attendance_sessions, eq(attendance_sessions.id, attendance_events.session_id))
      .where(and(scope, or(
        and(gte(attendance_sessions.shift_date, first), sql`${attendance_sessions.shift_date} <= ${last}`),
        and(isNull(attendance_events.session_id), gte(attendance_events.occurred_at, new Date(+start - 86400000)),
          lt(attendance_events.occurred_at, new Date(+end + 86400000))),
      ))),
    db.select({
      userId: administrative_requests.user_id,
      start: administrative_requests.leave_start_date, end: administrative_requests.leave_end_date,
    }).from(administrative_requests).innerJoin(users, eq(users.id, administrative_requests.user_id))
      .where(and(scope, eq(administrative_requests.type, "leave"), eq(administrative_requests.status, "approved"),
        or(isNull(administrative_requests.leave_start_date), isNull(administrative_requests.leave_end_date),
          and(sql`${administrative_requests.leave_start_date} <= ${last}`, gte(administrative_requests.leave_end_date, first))))),
    db.select({ userId: attendance_day_exceptions.user_id, start: attendance_day_exceptions.accounting_date,
      end: attendance_day_exceptions.accounting_date }).from(attendance_day_exceptions)
      .where(and(gte(attendance_day_exceptions.accounting_date, first), sql`${attendance_day_exceptions.accounting_date} <= ${last}`)),
    db.select({ value: system_settings.setting_value }).from(system_settings)
      .where(eq(system_settings.setting_key, "overtime_factor")),
  ]);
  const rate = Number(overtimeSetting?.value) * 100;
  const overtimeRatePercent: PayrollEntry["overtimeRatePercent"] = rate === 125 || rate === 175 || rate === 200 ? rate : 150;
  const initialValues = roster.employees.map(employee =>
    previous.find(entry => entry.userId === employee.id) ?? {
      userId: employee.id, salary: roster.salaryDefaults?.[employee.id]?.salary ?? "0.00",
      food: roster.salaryDefaults?.[employee.id]?.food ?? "0.00",
      other: roster.salaryDefaults?.[employee.id]?.other ?? "0.00", days: [],
    });
  return attendancePayroll(month, employees, assignments, sessions, events,
    [...leaves, ...exceptions.map(row => ({ ...row, exception: true }))], initialValues, new Date(), effectiveDate, weeklyRestDay)
    .map(entry => ({ ...entry, overtimeRatePercent }));
}
