import type { PayrollEntry, PayrollRuleSnapshot, SalaryProfile } from "@shared/payroll";
import type { DailyAttendanceEmployee, DailyAttendanceRow } from "./hr-daily-attendance";
import { emptyDay, monthDays } from "./payroll-engine";
import { legacyShiftOccurrence } from "./legacy-attendance-shift";
import { calculateAttendanceSession, isAttendanceRestDay, overlappingAttendanceDays, type AttendancePolicy } from "../shared/attendance-calculation";

export type PayEmployee = { id: number; serviceStart: string | null; createdAt: Date | null };
export type PayAssignment = { userId: number; start: string; end: string; assignedAt: Date; unassignedAt: Date | null; grace: number };
export type PaySession = { id: number; userId: number; date: string; checkIn: Date; checkOut: Date | null; windowEnd: Date;
  policy?: AttendancePolicy | null; sessionStatus?: string };
export type PayEvent = { id: number; userId: number; sessionId: number | null; action: string; at: Date };
export type PayLeave = { userId: number; start: string | null; end: string | null; exception?: boolean };
const localDay = (at: Date) => new Date(at.getTime() + 10800000).toISOString().slice(0, 10);

/** Consume the exact same reconciled rows as Daily Attendance and Period Summary. */
export function reconciledPayrollEntries(month: string, employees: DailyAttendanceEmployee[], rows: DailyAttendanceRow[],
  previous: PayrollEntry[], salaries: Record<string, SalaryProfile>, rules: PayrollRuleSnapshot): PayrollEntry[] {
  return employees.map(employee => {
    const old = previous.find(entry => entry.userId === employee.id), salary = old ?? salaries[employee.id];
    const own = rows.filter(row => row.userId === employee.id);
    return { userId: employee.id, salary: salary?.salary ?? "0.00", food: salary?.food ?? "0.00",
      other: salary?.other ?? "0.00", calculationVersion: 3, ruleSnapshot: rules,
      adjustments: old?.adjustments ?? [],
      days: monthDays(month).map(date => {
        const row = own.find(row => row.date === date);
        if (!row) return emptyDay(date, "rest", "Outside employment period");
        if (["present", "late", "early_departure"].includes(row.status)) {
          // Late and early departure describe one shortfall, not two extra deductions.
          const note = row.isOfficialHoliday
            ? (row.officialHolidayNameAr ? `عمل في عطلة رسمية: ${row.officialHolidayNameAr}` : "Official holiday work")
            : "Reconciled daily attendance";
          return { ...emptyDay(date, "worked", note), minutes: row.actualMinutes,
            scheduled: row.isScheduledWorkday,
            attendanceTotals: { basicMinutes: row.regularMinutes, overtimeMinutes: row.overtimeMinutes,
              shortfallMinutes: row.isScheduledWorkday ? row.payrollShortfallMinutes ?? 0 : 0,
              basicTargetMinutes: row.payrollTargetMinutes ?? rules.dailyBasicHours * 60,
              ...(row.overtimeSource ? { overtimeSource: row.overtimeSource } : {}),
              ...(row.officialHolidayNameAr ? { holidayNameAr: row.officialHolidayNameAr } : {}),
              ...(row.officialHolidayNameEn ? { holidayNameEn: row.officialHolidayNameEn } : {}) } };
        }
        if (row.status === "absent") return emptyDay(date, "absent", "Reconciled absence");
        if (["leave", "incomplete", "on_duty", "scheduled"].includes(row.status))
          return emptyDay(date, "pending", row.status === "leave" ? "Approved leave: choose paid or unpaid" : "Attendance requires review");
        if (row.status === "official_holiday")
          return emptyDay(date, "rest", row.officialHolidayNameAr ? `عطلة رسمية: ${row.officialHolidayNameAr}` : "Official holiday");
        return emptyDay(date, "rest", "Weekly rest or approved attendance exception");
      }) };
  });
}

/** Strict timeline validation: never turn an unverified interval into payable hours. */
export function verifiedMinutes(events: PayEvent[], now: Date) {
  const ordered = events.slice().sort((a, b) => +a.at - +b.at || a.id - b.id);
  let state = "start", since = 0, minutes = 0, breaks = 0;
  const intervals: [number, number][] = [];
  for (let i = 0; i < ordered.length; i++) {
    const event = ordered[i], at = +event.at;
    if (!Number.isFinite(at) || at > +now || (i > 0 && at < +ordered[i - 1].at)) return null;
    if (state === "start" && event.action === "check_in") { state = "work"; since = at; }
    else if (state === "work" && (event.action === "break_start" || event.action === "check_out")) {
      intervals.push([since, at]);
      minutes += Math.round((at - since) / 60000);
      if (event.action === "break_start") { if (++breaks > 1) return null; state = "break"; }
      else state = "closed";
    } else if (state === "break" && event.action === "break_end") { since = at; state = "work"; }
    else return null;
  }
  if (state !== "closed" || +ordered[ordered.length - 1].at - +ordered[0].at > 86400000) return null;
  return { minutes, intervals, start: +ordered[0].at, end: +ordered[ordered.length - 1].at };
}

export function attendancePayroll(
  month: string, employees: PayEmployee[], assignments: PayAssignment[], sessions: PaySession[],
  events: PayEvent[], leaves: PayLeave[], previous: PayrollEntry[], now = new Date(), effectiveDate?: string, weeklyRestDay?: number,
): PayrollEntry[] {
  const dates = monthDays(month);
  const eventsByUser = new Map<number, PayEvent[]>();
  const eventsBySession = new Map<number, PayEvent[]>();
  for (const event of events) {
    const own = eventsByUser.get(event.userId) ?? [];
    own.push(event);
    eventsByUser.set(event.userId, own);
    if (event.sessionId != null) {
      const sessionEvents = eventsBySession.get(event.sessionId) ?? [];
      sessionEvents.push(event);
      eventsBySession.set(event.sessionId, sessionEvents);
    }
  }
  return employees.map(employee => {
    const old = previous.find(entry => entry.userId === employee.id);
    const ownLeaves = leaves.filter(a => a.userId === employee.id);
    const undated = ownLeaves.some(leave => !leave.start || !leave.end || leave.start > leave.end);
    const ownEvents = eventsByUser.get(employee.id) ?? [];
    const ownAssignments = assignments.filter(assignment => assignment.userId === employee.id);
    const groups = new Map<string, { events: PayEvent[]; session?: PaySession }[]>();
    const put = (date: string, group: { events: PayEvent[]; session?: PaySession }) => groups.set(date, [...(groups.get(date) ?? []), group]);
    for (const session of sessions.filter(s => s.userId === employee.id)) {
      put(session.date, { session, events: (eventsBySession.get(session.id) ?? []).filter(event => event.userId === employee.id) });
    }
    // Legacy events: pair complete timelines across midnight by actual check-in day.
    let legacy: PayEvent[] = [];
    for (const event of ownEvents.filter(e => e.sessionId === null).sort((a, b) => +a.at - +b.at || a.id - b.id)) {
      if (event.action === "check_in" && legacy.length) { put(localDay(legacy[0].at), { events: legacy }); legacy = []; }
      legacy.push(event);
      if (event.action === "check_out") { put(localDay(legacy[0].at), { events: legacy }); legacy = []; }
    }
    if (legacy.length) put(localDay(legacy[0].at), { events: legacy });
    const spans = [...groups.entries()].flatMap(([date, entries]) => entries.flatMap(group => {
      const result = verifiedMinutes(group.events, now);
      return result ? [{ day: date, start: result.start, end: result.end }] : [];
    }));
    const conflictingDays = overlappingAttendanceDays(spans);
    return {
      userId: employee.id, salary: old?.salary ?? "0.00", food: old?.food ?? "0.00", other: old?.other ?? "0.00",
      days: dates.map(date => {
        const hired = employee.serviceStart || (employee.createdAt ? localDay(employee.createdAt) : null);
        if (hired && date < hired) return emptyDay(date, "rest", "Before employment");
        if (date > localDay(now)) return emptyDay(date, "pending", "Future day");
        const dayGroups = groups.get(date) ?? [];
        if (dayGroups.length) {
          if (conflictingDays.has(date)) return emptyDay(date, "pending", "Overlapping attendance sessions");
          const results = dayGroups.map(group => {
            if (group.session && !group.session.checkOut) return null;
            const result = verifiedMinutes(group.events, now);
            if (result && group.session && (result.start !== +group.session.checkIn || result.end !== +group.session.checkOut!)) return null;
            return result;
          });
          if (results.some(value => value === null)) {
            return emptyDay(date, "pending", "Incomplete or ongoing attendance; review required");
          }
          const valid = results.filter((result): result is NonNullable<typeof result> => result !== null);
          const spans = valid.map(result => [result.start, result.end]).sort((a, b) => a[0] - b[0]);
          if (spans.some((span, i) => i > 0 && span[0] < spans[i - 1][1])) return emptyDay(date, "pending", "Overlapping attendance sessions");
          const minutes = valid.reduce((sum, result) => sum + result.minutes, 0);
          if (minutes > 1440) return emptyDay(date, "pending", "Conflicting daily duration");
          if (dayGroups.length !== 1) return emptyDay(date, "pending", "Multiple daily sessions require review");
          const group = dayGroups[0];
          if (group.session ? !group.session.policy : effectiveDate && date < effectiveDate) {
            const shifts = ownAssignments.flatMap(shift => legacyShiftOccurrence(date, {
              ...shift, startTime: shift.start, endTime: shift.end,
            }) ?? []);
            if (shifts.some(shift => shift.endWithGrace > +now) ||
              (group.session && group.session.windowEnd > now))
              return emptyDay(date, "pending", "Incomplete or ongoing attendance; review required");
            return { ...emptyDay(date, "worked", "Verified historical attendance"), minutes, scheduled: shifts.length > 0 };
          }
          const calculation = calculateAttendanceSession(group.events.map(event => ({
            id: event.id, action: event.action, at: event.at,
          })), now, group.session?.policy ?? undefined,
          group.session?.sessionStatus === "missing_checkout");
          if (calculation.state !== "completed" || calculation.accountingDay !== date)
            return emptyDay(date, "pending", "Incomplete or invalid attendance session");
          return { ...emptyDay(date, "worked", "Verified daily session"), minutes: Math.round(calculation.payableMinutes!),
            scheduled: !calculation.friday,
            attendanceTotals: { creditRule: group.session?.policy?.creditRule, basicMinutes: calculation.basicMinutes!, overtimeMinutes: calculation.overtimeMinutes!,
              shortfallMinutes: calculation.shortfallMinutes!, basicTargetMinutes: calculation.basicTargetMinutes } };
        }
        const historicalDay = effectiveDate !== undefined && date < effectiveDate;
        if (!historicalDay && isAttendanceRestDay(date, weeklyRestDay)) return emptyDay(date, "rest", "Weekly rest day");
        if (ownLeaves.some(leave => leave.exception && leave.start && leave.end && leave.start <= date && leave.end >= date))
          return emptyDay(date, "rest", "Approved administrative attendance exception");
        if (ownLeaves.some(leave => leave.start && leave.end && leave.start <= date && leave.end >= date)) {
          return emptyDay(date, "pending", "Approved leave: choose paid or unpaid");
        }
        if (historicalDay) {
          const shifts = ownAssignments.flatMap(shift => legacyShiftOccurrence(date, {
            ...shift, startTime: shift.start, endTime: shift.end,
          }) ?? []);
          if (!shifts.length) return emptyDay(date, "rest", "No assigned shift");
          if (shifts.some(shift => shift.endWithGrace > +now)) return emptyDay(date, "pending", "Shift has not ended");
        } else if (date >= localDay(now)) return emptyDay(date, "pending", "Accounting day has not ended");
        if (undated) return emptyDay(date, "pending", "Approved leave has no reliable date range");
        return emptyDay(date, "absent", "Workday ended without attendance");
      }),
    };
  });
}
