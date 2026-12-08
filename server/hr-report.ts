import { attendanceDay, calculateAttendanceSession, calculateLegacyAttendanceSession, isAttendanceRestDay, overlappingAttendanceDays, type AttendancePolicy, type SessionMovement } from "../shared/attendance-calculation";
import { legacyShiftOccurrence } from "./legacy-attendance-shift";

export type ReportEvent = {
  id: number; userId: number; assignmentId: number | null;
  sessionId?: number | null; action: string; occurredAt: Date;
};
export type ReportSession = {
  id: number; userId: number; shiftDate: string; shiftStartAt: Date;
  shiftEndAt: Date; expectedMinutes: number; checkInAt: Date; checkOutAt: Date | null;
  policy?: AttendancePolicy | null; sessionStatus?: string;
};
// Definitions remain available for non-attendance scheduling consumers.
export type ReportAssignment = {
  id: number; userId: number; assignedAt: Date; unassignedAt: Date | null;
  startTime: string; endTime: string; breakMinutes: number; lateCheckoutMinutes?: number;
};
export type AttendanceTotals = {
  workedMinutes: number; daysWorked: number; absentDays: number;
  overtimeMinutes: number; incompleteDays: number;
};
export const riyadhDayKey = attendanceDay;
const RIYADH_OFFSET = 3 * 60 * 60 * 1000;

export function monthRange(month: string) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) throw Object.assign(new Error("صيغة الشهر غير صالحة"), { status: 400 });
  const year = Number(match[1]), monthIndex = Number(match[2]) - 1;
  return {
    start: new Date(Date.UTC(year, monthIndex, 1) - RIYADH_OFFSET),
    end: new Date(Date.UTC(year, monthIndex + 1, 1) - RIYADH_OFFSET),
  };
}
export function dayRange(day: string) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(day);
  if (!match) throw Object.assign(new Error("صيغة اليوم غير صالحة"), { status: 400 });
  const start = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - RIYADH_OFFSET);
  if (riyadhDayKey(start) !== day) throw Object.assign(new Error("اليوم المحدد غير صالح"), { status: 400 });
  return { start, end: new Date(+start + 86_400_000) };
}

export type AttendanceAbsenceContext = {
  serviceStart?: string | null;
  approvedLeaves?: { start: string | null; end: string | null }[];
  exceptions?: string[];
  effectiveDate?: string;
  weeklyRestDay?: number;
};

/** One accounting source for administration, reports and session-based payroll. */
export function summarizeAttendance(
  userId: number, events: ReportEvent[], assignments: ReportAssignment[],
  range: { start: Date; end: Date }, now = new Date(), sessions: ReportSession[] = [],
  context: AttendanceAbsenceContext = {},
): AttendanceTotals {
  const first = attendanceDay(range.start), last = attendanceDay(range.end);
  const inRange = (day: string) => day >= first && day < last;
  const groups: { day: string; events: SessionMovement[]; session?: ReportSession; expected?: number }[] = [];
  const ownAssignments = assignments.filter(assignment => assignment.userId === userId);
  const ownEvents = events.filter(event => event.userId === userId);
  const bySession = new Map<number, SessionMovement[]>();
  for (const event of ownEvents) {
    if (event.sessionId == null) continue;
    const list = bySession.get(event.sessionId) ?? [];
    list.push({ id: event.id, action: event.action, at: event.occurredAt });
    bySession.set(event.sessionId, list);
  }
  for (const session of sessions.filter(row => row.userId === userId && inRange(row.shiftDate))) {
    groups.push({ day: session.shiftDate, session, events: bySession.get(session.id) ?? [] });
  }
  // Retain old records without inventing a checkout or splitting overnight work.
  let legacy: SessionMovement[] = [];
  let legacyExpected: number | undefined;
  const finishLegacy = () => {
    if (legacy.length) {
      const day = attendanceDay(legacy[0].at);
      if (inRange(day)) groups.push({ day, events: legacy, expected: legacyExpected });
      legacy = [];
      legacyExpected = undefined;
    }
  };
  for (const event of ownEvents.filter(row => row.sessionId == null)
    .sort((a, b) => +a.occurredAt - +b.occurredAt || a.id - b.id)) {
    if (event.action === "check_in") {
      finishLegacy();
      const day = attendanceDay(event.occurredAt);
      if (context.effectiveDate && day < context.effectiveDate) {
        const assignment = ownAssignments.find(item => item.id === event.assignmentId) ??
          ownAssignments.find(item => item.assignedAt <= event.occurredAt &&
            (!item.unassignedAt || item.unassignedAt > event.occurredAt));
        const shift = assignment && legacyShiftOccurrence(day, { ...assignment, grace: assignment.lateCheckoutMinutes ?? 0 });
        legacyExpected = shift && assignment ? Math.max(0, shift.durationMinutes - assignment.breakMinutes) : 0;
      }
    }
    legacy.push({ id: event.id, action: event.action, at: event.occurredAt });
    if (event.action === "check_out") finishLegacy();
  }
  finishLegacy();
  const present = new Set(groups.map(group => group.day));
  const incomplete = new Set<string>(), worked = new Set<string>();
  let workedMinutes = 0, overtimeMinutes = 0, absentDays = 0;
  const spans: { day: string; start: number; end: number }[] = [];
  const results = groups.map(group => {
    const session = group.session;
    const closed = session?.sessionStatus === "missing_checkout";
    const expected = session && !session.policy ? session.expectedMinutes : group.expected;
    const result = expected === undefined
      ? calculateAttendanceSession(group.events, now, session?.policy ?? undefined, closed)
      : calculateLegacyAttendanceSession(group.events, now, expected, closed);
    return { group, result };
  });
  for (const { group, result } of results) {
    if (result.state === "completed") spans.push({ day: group.day,
      start: +new Date(group.events.find(event => event.action === "check_in")!.at),
      end: +new Date(group.events.find(event => event.action === "check_out")!.at) });
  }
  const conflicting = overlappingAttendanceDays(spans);
  const counts = new Map<string, number>();
  for (const group of groups) counts.set(group.day, (counts.get(group.day) ?? 0) + 1);
  for (const { group, result } of results) {
    const session = group.session;
    const stampsMatch = !session || (
      result.accountingDay === session.shiftDate &&
      +new Date(group.events.find(event => event.action === "check_in")?.at ?? NaN) === +session.checkInAt &&
      session.checkOutAt && +new Date(group.events.find(event => event.action === "check_out")?.at ?? NaN) === +session.checkOutAt
    );
    if (result.state !== "completed" || !stampsMatch || counts.get(group.day)! > 1 || conflicting.has(group.day)) {
      incomplete.add(group.day); continue;
    }
    worked.add(group.day);
    workedMinutes += result.payableMinutes!;
    overtimeMinutes += result.overtimeMinutes!;
  }
  const leaves = context.approvedLeaves ?? [];
  const undatedLeave = leaves.some(leave => !leave.start || !leave.end || leave.start > leave.end);
  const today = attendanceDay(now);
  for (let cursor = range.start; cursor < range.end; cursor = new Date(+cursor + 86_400_000)) {
    const day = attendanceDay(cursor);
    if (present.has(day) ||
      (context.serviceStart && day < context.serviceStart) || context.exceptions?.includes(day) ||
      undatedLeave || leaves.some(leave => leave.start && leave.end && leave.start <= day && leave.end >= day)) continue;
    if (context.effectiveDate && day < context.effectiveDate) {
      const weekday = new Date(day + "T12:00:00+03:00").getUTCDay();
      if (weekday === 5 || weekday === 6 || !ownAssignments.some(assignment => {
        const shift = legacyShiftOccurrence(day, { ...assignment, grace: assignment.lateCheckoutMinutes ?? 0 });
        return shift && shift.endWithGrace < +now;
      })) continue;
    } else if (day >= today || isAttendanceRestDay(day, context.weeklyRestDay)) continue;
    absentDays++;
  }
  return { workedMinutes: Math.round(workedMinutes), overtimeMinutes: Math.round(overtimeMinutes),
    daysWorked: worked.size, absentDays, incompleteDays: incomplete.size };
}
