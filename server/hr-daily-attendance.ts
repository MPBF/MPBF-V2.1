import {
  attendanceDay,
  calculateAttendanceSession,
  calculateLegacyAttendanceSession,
  isAttendanceRestDay,
  overlappingAttendanceDays,
  type AttendancePolicy,
  type SessionMovement,
} from "../shared/attendance-calculation";
import {
  expandOfficialHolidayDates,
  type OfficialHolidayEntry,
  type OfficialHolidayType,
  type OvertimeSource,
} from "../shared/official-holidays";
import { factoryDayShift } from "./scheduled-attendance";
import { parseTimeMinutes } from "./shift-geofence";

const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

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

export type DailyAttendanceEmployee = {
  id: number;
  username: string | null;
  displayName: string | null;
  displayNameAr: string | null;
  sectionId: string | null;
  sectionName: string | null;
  serviceStart: string | null;
  createdAt: Date | null;
};

export type DailyShiftDefinition = {
  id: string;
  nameAr: string;
  nameEn: string | null;
  startTime: string;
  endTime: string;
  expectedCheckoutTime: string | null;
  cutoffTime: string | null;
  earlyCheckinMinutes: number;
  lateCheckoutMinutes: number;
  breakMinutes: number;
};

export type DailyShiftAssignment = {
  id: number;
  userId: number;
  shiftId: string;
  effectiveDate: string | null;
  assignedAt: Date;
  unassignedAt: Date | null;
};

export type DailySessionRecord = {
  id: number;
  userId: number;
  shiftId: string;
  shiftDate: string;
  shiftStartAt: Date;
  shiftEndAt: Date;
  windowEndAt: Date;
  expectedMinutes: number;
  checkInAt: Date;
  checkOutAt: Date | null;
  policy: AttendancePolicy | null;
  sessionStatus: string;
};

export type DailyEventRecord = {
  id: number;
  userId: number;
  assignmentId: number | null;
  sessionId: number | null;
  action: string;
  occurredAt: Date;
  updatedAt: Date;
  source: string;
  siteId: string | null;
  siteName: string | null;
  siteDistanceMeters: number | null;
};

export type DailyLeaveRecord = {
  userId: number;
  start: string | null;
  end: string | null;
};

export type DailyExceptionRecord = {
  userId: number;
  accountingDate: string;
};

export type DailyCorrectionCountRecord = {
  userId: number;
  shiftDate: string;
  count: number;
};

export type DailyExpectedEvent = {
  id: number;
  action: string;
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
  /** Verified entitlement, separate from display-only late/early clock metrics. */
  payrollShortfallMinutes?: number;
  payrollTargetMinutes?: number;
  overtimeSource?: OvertimeSource | null;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  status: DailyAttendanceStatus;
  flags: DailyAttendanceFlag[];
  isScheduledWorkday: boolean;
  isRestDay: boolean;
  isOfficialHoliday: boolean;
  officialHolidayNameAr: string | null;
  officialHolidayNameEn: string | null;
  officialHolidayType: OfficialHolidayType | null;
  correctionCount: number;
  expectedEvents: DailyExpectedEvent[];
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
  officialHolidayDays: number;
  restDays: number;
  incompleteDays: number;
  onDutyDays: number;
  actualMinutes: number;
  workedMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  regularOvertimeMinutes: number;
  restDayOvertimeMinutes: number;
  holidayOvertimeMinutes: number;
  lateMinutes: number;
  lateCount: number;
  earlyDepartureMinutes: number;
  earlyDepartureCount: number;
  adherenceRate: number | null;
};

export type DailyAttendanceInput = {
  from: string;
  to: string;
  employees: DailyAttendanceEmployee[];
  shifts: DailyShiftDefinition[];
  assignments: DailyShiftAssignment[];
  sessions: DailySessionRecord[];
  events: DailyEventRecord[];
  leaves: DailyLeaveRecord[];
  exceptions: DailyExceptionRecord[];
  correctionCounts?: DailyCorrectionCountRecord[];
  now?: Date;
  effectiveDate?: string;
  weeklyRestDay?: number;
  scheduledAttendance?: boolean;
  officialHolidays?: readonly OfficialHolidayEntry[];
};

export type DailyAttendanceFilter = {
  search?: string;
  shiftId?: string;
  status?: string;
  siteId?: string;
};

const defaultFactoryDayShiftDef: DailyShiftDefinition = {
  id: factoryDayShift.id,
  nameAr: factoryDayShift.nameAr ?? "الوردية النهارية",
  nameEn: factoryDayShift.nameEn ?? "Day shift",
  startTime: factoryDayShift.startTime,
  endTime: factoryDayShift.endTime,
  expectedCheckoutTime: factoryDayShift.expectedCheckoutTime ?? factoryDayShift.endTime,
  cutoffTime: factoryDayShift.cutoffTime ?? null,
  earlyCheckinMinutes: factoryDayShift.earlyCheckinMinutes,
  lateCheckoutMinutes: factoryDayShift.lateCheckoutMinutes,
  breakMinutes: factoryDayShift.breakMinutes ?? 60,
};

export function enumerateCalendarDays(from: string, to: string): string[] {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || start > end) return [];
  const days: string[] = [];
  for (let cursor = +start; cursor <= +end; cursor += DAY_MS) {
    days.push(new Date(cursor).toISOString().slice(0, 10));
  }
  return days;
}

export function computeShiftOccurrenceForDay(shift: DailyShiftDefinition, day: string) {
  const startMinutes = parseTimeMinutes(shift.startTime);
  const endMinutes = parseTimeMinutes(shift.endTime);
  if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) return null;
  const [year, month, date] = day.split("-").map(Number);
  const localMidnightUtc = Date.UTC(year, month - 1, date);
  const overnight = endMinutes <= startMinutes;
  const shiftStartAt = new Date(localMidnightUtc + startMinutes * MINUTE_MS - RIYADH_OFFSET_MS);
  const shiftEndAt = new Date(localMidnightUtc + (endMinutes + (overnight ? 1440 : 0)) * MINUTE_MS - RIYADH_OFFSET_MS);

  const clockOffset = (clock?: string | null) => {
    const value = parseTimeMinutes(clock ?? "");
    return value === null ? undefined : (value - startMinutes + 1440) % 1440;
  };
  const expectedOffset = clockOffset(shift.expectedCheckoutTime);
  const expectedCheckoutAt = expectedOffset !== undefined && expectedOffset > 0
    ? new Date(+shiftStartAt + expectedOffset * MINUTE_MS)
    : shiftEndAt;

  const cutoffOffset = clockOffset(shift.cutoffTime);
  const cutoffAt = cutoffOffset !== undefined
    ? new Date(+shiftStartAt + (cutoffOffset === 0 ? 1440 : cutoffOffset) * MINUTE_MS)
    : new Date(+shiftEndAt + shift.lateCheckoutMinutes * MINUTE_MS);

  const durationMinutes = Math.round((+shiftEndAt - +shiftStartAt) / MINUTE_MS);
  return {
    shiftStartAt,
    shiftEndAt,
    expectedCheckoutAt,
    cutoffAt,
    durationMinutes,
  };
}

function resolveHistoricalShiftForDay(
  day: string,
  ownAssignments: DailyShiftAssignment[],
  shiftMap: Map<string, DailyShiftDefinition>,
  scheduledAttendance: boolean,
  sessionShiftId?: string | null,
): DailyShiftDefinition | null {
  if (sessionShiftId && sessionShiftId !== "daily-session") {
    const fromSession = shiftMap.get(sessionShiftId);
    if (fromSession) return fromSession;
  }
  const dayStart = new Date(`${day}T00:00:00+03:00`);
  const matching = ownAssignments
    .filter((assignment) => {
      const effectiveStart = assignment.effectiveDate || attendanceDay(assignment.assignedAt);
      if (effectiveStart > day) return false;
      if (assignment.unassignedAt && +assignment.unassignedAt <= +dayStart) return false;
      return true;
    })
    .sort((a, b) => {
      const aStart = a.effectiveDate || attendanceDay(a.assignedAt);
      const bStart = b.effectiveDate || attendanceDay(b.assignedAt);
      return bStart.localeCompare(aStart) || +b.assignedAt - +a.assignedAt || b.id - a.id;
    });

  const chosen = matching[0];
  if (chosen) {
    return shiftMap.get(chosen.shiftId) ?? {
      id: chosen.shiftId,
      nameAr: chosen.shiftId,
      nameEn: chosen.shiftId,
      startTime: "07:00",
      endTime: "15:00",
      expectedCheckoutTime: "15:00",
      cutoffTime: null,
      earlyCheckinMinutes: 60,
      lateCheckoutMinutes: 240,
      breakMinutes: 60,
    };
  }
  if (scheduledAttendance) {
    return shiftMap.get(factoryDayShift.id) ?? defaultFactoryDayShiftDef;
  }
  return null;
}

type DayGroup = {
  day: string;
  session?: DailySessionRecord;
  events: DailyEventRecord[];
  legacyExpected?: number;
};

function groupEmployeeDays(
  userId: number,
  sessions: DailySessionRecord[],
  events: DailyEventRecord[],
  ownAssignments: DailyShiftAssignment[],
  shiftMap: Map<string, DailyShiftDefinition>,
  effectiveDate?: string,
) {
  const bySession = new Map<number, DailyEventRecord[]>();
  for (const event of events) {
    if (event.sessionId == null) continue;
    const list = bySession.get(event.sessionId) ?? [];
    list.push(event);
    bySession.set(event.sessionId, list);
  }
  for (const list of bySession.values()) {
    list.sort((a, b) => +a.occurredAt - +b.occurredAt || a.id - b.id);
  }

  const groups: DayGroup[] = [];
  for (const session of sessions) {
    if (session.userId !== userId) continue;
    groups.push({
      day: session.shiftDate,
      session,
      events: bySession.get(session.id) ?? [],
    });
  }

  // Legacy events without session_id: group chronologically by check_in..check_out
  let legacy: DailyEventRecord[] = [];
  let legacyExpected: number | undefined;
  const finishLegacy = () => {
    if (!legacy.length) return;
    const day = attendanceDay(legacy[0].occurredAt);
    groups.push({ day, events: legacy, legacyExpected });
    legacy = [];
    legacyExpected = undefined;
  };
  for (const event of events
    .filter((row) => row.sessionId == null)
    .sort((a, b) => +a.occurredAt - +b.occurredAt || a.id - b.id)) {
    if (event.action === "check_in") {
      finishLegacy();
      const day = attendanceDay(event.occurredAt);
      if (effectiveDate && day < effectiveDate) {
        const assignment = ownAssignments.find((item) => item.id === event.assignmentId) ??
          ownAssignments.find((item) => +item.assignedAt <= +event.occurredAt &&
            (!item.unassignedAt || +item.unassignedAt > +event.occurredAt));
        const shift = assignment ? shiftMap.get(assignment.shiftId) : undefined;
        const occ = shift ? computeShiftOccurrenceForDay(shift, day) : null;
        legacyExpected = occ && shift ? Math.max(0, occ.durationMinutes - shift.breakMinutes) : 0;
      }
    }
    legacy.push(event);
    if (event.action === "check_out") finishLegacy();
  }
  finishLegacy();

  return groups;
}

/**
 * Single source of truth for both Daily Attendance Log and Period Attendance Summary.
 * Guarantees 100% numeric parity between daily rows and aggregated period totals.
 */
export function computeDailyAttendanceRange(input: DailyAttendanceInput): DailyAttendanceRow[] {
  const {
    from,
    to,
    employees,
    shifts,
    assignments,
    sessions,
    events,
    leaves,
    exceptions,
    correctionCounts = [],
    now = new Date(),
    effectiveDate,
    weeklyRestDay = 5,
    scheduledAttendance = false,
    officialHolidays = [],
  } = input;

  const days = enumerateCalendarDays(from, to);
  if (!days.length || !employees.length) return [];

  const today = attendanceDay(now);
  const shiftMap = new Map(shifts.map((shift) => [shift.id, shift]));
  const holidayMap = expandOfficialHolidayDates(officialHolidays);

  const assignmentsByUser = new Map<number, DailyShiftAssignment[]>();
  for (const assignment of assignments) {
    const list = assignmentsByUser.get(assignment.userId) ?? [];
    list.push(assignment);
    assignmentsByUser.set(assignment.userId, list);
  }

  const sessionsByUser = new Map<number, DailySessionRecord[]>();
  for (const session of sessions) {
    const list = sessionsByUser.get(session.userId) ?? [];
    list.push(session);
    sessionsByUser.set(session.userId, list);
  }

  const eventsByUser = new Map<number, DailyEventRecord[]>();
  for (const event of events) {
    const list = eventsByUser.get(event.userId) ?? [];
    list.push(event);
    eventsByUser.set(event.userId, list);
  }

  const leavesByUser = new Map<number, DailyLeaveRecord[]>();
  for (const leave of leaves) {
    const list = leavesByUser.get(leave.userId) ?? [];
    list.push(leave);
    leavesByUser.set(leave.userId, list);
  }

  const exceptionsByUser = new Map<number, Set<string>>();
  for (const exception of exceptions) {
    const set = exceptionsByUser.get(exception.userId) ?? new Set<string>();
    set.add(exception.accountingDate);
    exceptionsByUser.set(exception.userId, set);
  }

  const correctionCountMap = new Map<string, number>();
  for (const entry of correctionCounts) {
    correctionCountMap.set(`${entry.userId}:${entry.shiftDate}`, entry.count);
  }

  const allRows: DailyAttendanceRow[] = [];

  for (const employee of employees) {
    const ownAssignments = assignmentsByUser.get(employee.id) ?? [];
    const ownSessions = sessionsByUser.get(employee.id) ?? [];
    const ownEvents = eventsByUser.get(employee.id) ?? [];
    const ownLeaves = leavesByUser.get(employee.id) ?? [];
    const ownExceptions = exceptionsByUser.get(employee.id) ?? new Set<string>();

    const allGroups = groupEmployeeDays(
      employee.id,
      ownSessions,
      ownEvents,
      ownAssignments,
      shiftMap,
      effectiveDate,
    );

    const spans: { day: string; start: number; end: number }[] = [];
    const groupResults = allGroups.map((group) => {
      const session = group.session;
      const closed = session?.sessionStatus === "missing_checkout";
      const expected = session && !session.policy ? session.expectedMinutes : group.legacyExpected;
      const movements: SessionMovement[] = group.events.map((ev) => ({
        id: ev.id,
        action: ev.action,
        at: ev.occurredAt,
      }));
      const calculation = expected === undefined
        ? calculateAttendanceSession(movements, now, session?.policy ?? undefined, closed)
        : calculateLegacyAttendanceSession(movements, now, expected, closed);
      if (calculation.state === "completed") {
        const firstIn = group.events.find((ev) => ev.action === "check_in");
        const lastOut = group.events.find((ev) => ev.action === "check_out");
        if (firstIn && lastOut) {
          spans.push({ day: group.day, start: +firstIn.occurredAt, end: +lastOut.occurredAt });
        }
      }
      return { group, calculation };
    });

    const conflictingDays = overlappingAttendanceDays(spans);
    const groupsByDay = new Map<string, typeof groupResults>();
    for (const entry of groupResults) {
      const list = groupsByDay.get(entry.group.day) ?? [];
      list.push(entry);
      groupsByDay.set(entry.group.day, list);
    }

    const hiredDay = employee.serviceStart ?? (employee.createdAt ? attendanceDay(employee.createdAt) : null);
    const hasUndatedLeave = ownLeaves.some((leave) => !leave.start || !leave.end || leave.start > leave.end);

    for (const day of days) {
      const dayEntries = groupsByDay.get(day) ?? [];
      const primaryGroup = dayEntries[0]?.group;
      const primarySession = primaryGroup?.session;

      const resolvedShift = resolveHistoricalShiftForDay(
        day,
        ownAssignments,
        shiftMap,
        scheduledAttendance,
        primarySession?.shiftId,
      );
      const shiftOccurrence = resolvedShift ? computeShiftOccurrenceForDay(resolvedShift, day) : null;

      const historicalDay = Boolean(effectiveDate && day < effectiveDate);
      const weekday = new Date(`${day}T12:00:00+03:00`).getUTCDay();
      const restDay = historicalDay
        ? (weekday === 5 || weekday === 6)
        : isAttendanceRestDay(day, weeklyRestDay);
      const sessionFrozenHoliday = Boolean(primarySession?.policy?.officialHoliday);
      const calendarHoliday = !historicalDay ? (holidayMap.get(day) ?? null) : null;
      // Existing recorded sessions always trust their own frozen policy_snapshot (never retroactively rewritten).
      const isOfficialHoliday = primarySession
        ? sessionFrozenHoliday
        : (dayEntries.length > 0 ? false : calendarHoliday !== null);
      const officialHolidayNameAr = primarySession
        ? (sessionFrozenHoliday ? (primarySession.policy?.officialHolidayNameAr ?? null) : null)
        : (isOfficialHoliday ? (calendarHoliday?.nameAr ?? null) : null);
      const officialHolidayNameEn = primarySession
        ? (sessionFrozenHoliday ? (primarySession.policy?.officialHolidayNameEn ?? null) : null)
        : (isOfficialHoliday ? (calendarHoliday?.nameEn ?? null) : null);
      const officialHolidayType = primarySession
        ? (sessionFrozenHoliday ? (primarySession.policy?.officialHolidayType ?? null) : null)
        : (isOfficialHoliday ? (calendarHoliday?.type ?? null) : null);
      const beforeService = Boolean(hiredDay && day < hiredDay);
      const hasApprovedLeave = ownLeaves.some(
        (leave) => Boolean(leave.start && leave.end && leave.start <= leave.end && leave.start <= day && leave.end >= day),
      );
      const hasException = ownExceptions.has(day);
      const correctionCount = correctionCountMap.get(`${employee.id}:${day}`) ?? 0;

      const flags: DailyAttendanceFlag[] = [];
      if (correctionCount > 0) flags.push("corrected");

      const baseRow = {
        key: `${employee.id}:${day}`,
        date: day,
        userId: employee.id,
        username: employee.username,
        displayName: employee.displayName,
        displayNameAr: employee.displayNameAr,
        sectionId: employee.sectionId,
        sectionName: employee.sectionName,
        shiftId: resolvedShift?.id ?? (primarySession?.shiftId && primarySession.shiftId !== "daily-session" ? primarySession.shiftId : null),
        shiftNameAr: resolvedShift?.nameAr ?? null,
        shiftNameEn: resolvedShift?.nameEn ?? null,
        shiftStartTime: resolvedShift?.startTime ?? null,
        shiftEndTime: resolvedShift?.endTime ?? null,
        isScheduledWorkday: !beforeService && !restDay && !isOfficialHoliday && !hasException,
        isRestDay: restDay,
        isOfficialHoliday,
        officialHolidayNameAr,
        officialHolidayNameEn,
        officialHolidayType,
        correctionCount,
      };

      if (dayEntries.length > 0) {
        const allDayEvents = dayEntries
          .flatMap((entry) => entry.group.events)
          .sort((a, b) => +a.occurredAt - +b.occurredAt || a.id - b.id);

        const checkIns = allDayEvents.filter((ev) => ev.action === "check_in");
        const breakStarts = allDayEvents.filter((ev) => ev.action === "break_start");
        const breakEnds = allDayEvents.filter((ev) => ev.action === "break_end");
        const checkOuts = allDayEvents.filter((ev) => ev.action === "check_out");

        const firstCheckIn = checkIns[0] ?? null;
        const firstBreakStart = breakStarts[0] ?? null;
        const firstBreakEnd = breakEnds[0] ?? null;
        const lastCheckOut = checkOuts[checkOuts.length - 1] ?? null;

        const siteEvent = [firstCheckIn, ...allDayEvents].find((ev) => ev && (ev.siteId || ev.siteName)) ?? null;
        const duplicateActions =
          checkIns.length > 1 || checkOuts.length > 1 || breakStarts.length > 1 || breakEnds.length > 1;
        const conflicting = conflictingDays.has(day) || dayEntries.length > 1;
        if (duplicateActions) flags.push("duplicate_actions");
        if (conflicting) flags.push("conflicting");

        const primaryCalc = dayEntries[0].calculation;
        const stampsMatch = !primarySession || (
          primaryCalc.accountingDay === primarySession.shiftDate &&
          +new Date(firstCheckIn?.occurredAt ?? NaN) === +primarySession.checkInAt &&
          primarySession.checkOutAt !== null &&
          +new Date(lastCheckOut?.occurredAt ?? NaN) === +primarySession.checkOutAt
        );

        // Determine scheduled start & expected checkout for late / early-departure calculation
        const scheduledStartAt =
          (primarySession?.policy?.creditStartAt ? new Date(primarySession.policy.creditStartAt) : null) ??
          (resolvedShift && shiftOccurrence ? shiftOccurrence.shiftStartAt : null);
        const scheduledExpectedCheckoutAt =
          (primarySession?.policy?.checkoutStartAt ? new Date(primarySession.policy.checkoutStartAt) : null) ??
          (resolvedShift && shiftOccurrence ? shiftOccurrence.expectedCheckoutAt : null);

        const computeLateMinutes = () => {
          if (restDay || isOfficialHoliday || !firstCheckIn || !scheduledStartAt) return 0;
          return Math.max(0, Math.floor((+firstCheckIn.occurredAt - +scheduledStartAt) / MINUTE_MS));
        };
        const computeEarlyDepartureMinutes = () => {
          if (restDay || isOfficialHoliday || !lastCheckOut || !scheduledExpectedCheckoutAt) return 0;
          return Math.max(0, Math.floor((+scheduledExpectedCheckoutAt - +lastCheckOut.occurredAt) / MINUTE_MS));
        };

        let status: DailyAttendanceStatus;
        let regularMinutes = 0;
        let overtimeMinutes = 0;
        let actualMinutes = 0;
        let lateMinutes = 0;
        let earlyDepartureMinutes = 0;

        if (conflicting || duplicateActions || primaryCalc.state === "missing_checkout" || primaryCalc.state === "invalid") {
          status = "incomplete";
          if (primaryCalc.state === "missing_checkout" || primarySession?.sessionStatus === "missing_checkout") {
            flags.push("missing_checkout");
          }
          lateMinutes = computeLateMinutes();
          if (lateMinutes > 0) flags.push("late");
        } else if (primaryCalc.state === "open") {
          status = "on_duty";
          const lastEvent = allDayEvents[allDayEvents.length - 1];
          if (lastEvent?.action === "break_start") flags.push("on_break");
          lateMinutes = computeLateMinutes();
          if (lateMinutes > 0) flags.push("late");
        } else if (primaryCalc.state === "completed") {
          if (!stampsMatch) {
            status = "incomplete";
          } else {
            regularMinutes = Math.round(primaryCalc.basicMinutes ?? 0);
            overtimeMinutes = Math.round(primaryCalc.overtimeMinutes ?? 0);
            actualMinutes = regularMinutes + overtimeMinutes;
            lateMinutes = computeLateMinutes();
            earlyDepartureMinutes = computeEarlyDepartureMinutes();
            if (lateMinutes > 0) flags.push("late");
            if (earlyDepartureMinutes > 0) flags.push("early_departure");
            if (lateMinutes > 0) status = "late";
            else if (earlyDepartureMinutes > 0) status = "early_departure";
            else status = "present";
          }
        } else {
          status = "incomplete";
        }

        allRows.push({
          ...baseRow,
          sessionId: primarySession?.id ?? null,
          sessionStatus: primarySession?.sessionStatus ?? primaryCalc.state,
          checkInAt: firstCheckIn ? firstCheckIn.occurredAt.toISOString() : null,
          breakStartAt: firstBreakStart ? firstBreakStart.occurredAt.toISOString() : null,
          breakEndAt: firstBreakEnd ? firstBreakEnd.occurredAt.toISOString() : null,
          checkOutAt: lastCheckOut ? lastCheckOut.occurredAt.toISOString() : null,
          siteId: siteEvent?.siteId ?? null,
          siteName: siteEvent?.siteName ?? null,
          siteDistanceMeters: siteEvent?.siteDistanceMeters ?? null,
          regularMinutes,
          overtimeMinutes,
          actualMinutes,
          payrollShortfallMinutes: status === "present" || status === "late" || status === "early_departure"
            ? primaryCalc.shortfallMinutes ?? 0 : undefined,
          payrollTargetMinutes: primaryCalc.basicTargetMinutes,
          overtimeSource: overtimeMinutes > 0 ? primaryCalc.overtimeSource : null,
          lateMinutes,
          earlyDepartureMinutes,
          status,
          flags,
          expectedEvents: allDayEvents.map((ev) => ({
            id: ev.id,
            action: ev.action,
            occurredAt: ev.occurredAt.toISOString(),
            updatedAt: ev.updatedAt.toISOString(),
            source: ev.source,
            siteId: ev.siteId,
            siteName: ev.siteName,
          })),
        });
        continue;
      }

      // No punches recorded for this employee on this accounting day
      let status: DailyAttendanceStatus;
      if (beforeService) {
        status = "rest_day";
      } else if (hasApprovedLeave) {
        status = "leave";
      } else if (hasException) {
        status = "excused";
      } else if (isOfficialHoliday) {
        status = "official_holiday";
      } else if (restDay) {
        status = "rest_day";
      } else if (hasUndatedLeave) {
        flags.push("undated_leave");
        status = "scheduled";
      } else {
        let cutoffPassed = false;
        if (historicalDay) {
          if (shiftOccurrence) {
            cutoffPassed = +now > +shiftOccurrence.cutoffAt;
          } else {
            cutoffPassed = false;
          }
        } else if (scheduledAttendance && shiftOccurrence) {
          cutoffPassed = +now > +shiftOccurrence.cutoffAt;
        } else {
          cutoffPassed = day < today;
        }
        status = cutoffPassed ? "absent" : "scheduled";
      }

      allRows.push({
        ...baseRow,
        sessionId: null,
        sessionStatus: null,
        checkInAt: null,
        breakStartAt: null,
        breakEndAt: null,
        checkOutAt: null,
        siteId: null,
        siteName: null,
        siteDistanceMeters: null,
        regularMinutes: 0,
        overtimeMinutes: 0,
        actualMinutes: 0,
        overtimeSource: null,
        lateMinutes: 0,
        earlyDepartureMinutes: 0,
        status,
        flags,
        expectedEvents: [],
      });
    }
  }

  return allRows;
}

export function filterDailyAttendanceRows(
  rows: DailyAttendanceRow[],
  filter: DailyAttendanceFilter,
): DailyAttendanceRow[] {
  const search = (filter.search ?? "").trim().toLowerCase();
  const shiftId = (filter.shiftId ?? "").trim();
  const status = (filter.status ?? "").trim();
  const siteId = (filter.siteId ?? "").trim();

  return rows.filter((row) => {
    if (search) {
      const haystack = `${row.displayNameAr ?? ""} ${row.displayName ?? ""} ${row.username ?? ""} ${row.sectionName ?? ""}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    if (shiftId && row.shiftId !== shiftId) return false;
    if (siteId && row.siteId !== siteId) return false;
    if (status) {
      if (status === "early_departure") {
        if (row.status !== "early_departure" && !row.flags.includes("early_departure")) return false;
      } else if (status === "late") {
        if (row.status !== "late" && !row.flags.includes("late")) return false;
      } else if (row.status !== status) {
        return false;
      }
    }
    return true;
  });
}

export function summarizeDailyCounts(rows: DailyAttendanceRow[]) {
  const counts: Record<DailyAttendanceStatus | "total", number> = {
    total: rows.length,
    present: 0,
    late: 0,
    early_departure: 0,
    on_duty: 0,
    absent: 0,
    leave: 0,
    incomplete: 0,
    excused: 0,
    official_holiday: 0,
    rest_day: 0,
    scheduled: 0,
  };
  for (const row of rows) {
    counts[row.status] += 1;
  }
  return counts;
}

export function aggregatePeriodSummary(
  employees: DailyAttendanceEmployee[],
  dailyRows: DailyAttendanceRow[],
): PeriodAttendanceSummaryRow[] {
  const byUser = new Map<number, DailyAttendanceRow[]>();
  for (const row of dailyRows) {
    const list = byUser.get(row.userId) ?? [];
    list.push(row);
    byUser.set(row.userId, list);
  }

  return employees.map((employee) => {
    const rows = byUser.get(employee.id) ?? [];
    let scheduledDays = 0;
    let attendedDays = 0;
    let absentDays = 0;
    let leaveDays = 0;
    let excusedDays = 0;
    let officialHolidayDays = 0;
    let restDays = 0;
    let incompleteDays = 0;
    let onDutyDays = 0;
    let regularMinutes = 0;
    let overtimeMinutes = 0;
    let regularOvertimeMinutes = 0;
    let restDayOvertimeMinutes = 0;
    let holidayOvertimeMinutes = 0;
    let actualMinutes = 0;
    let lateMinutes = 0;
    let lateCount = 0;
    let earlyDepartureMinutes = 0;
    let earlyDepartureCount = 0;

    for (const row of rows) {
      if (row.isScheduledWorkday) scheduledDays += 1;
      if (row.status === "present" || row.status === "late" || row.status === "early_departure") {
        attendedDays += 1;
      } else if (row.status === "absent") {
        absentDays += 1;
      } else if (row.status === "leave") {
        leaveDays += 1;
      } else if (row.status === "excused") {
        excusedDays += 1;
      } else if (row.status === "official_holiday") {
        officialHolidayDays += 1;
      } else if (row.status === "rest_day") {
        restDays += 1;
      } else if (row.status === "incomplete") {
        incompleteDays += 1;
      } else if (row.status === "on_duty") {
        onDutyDays += 1;
      }
      regularMinutes += row.regularMinutes;
      overtimeMinutes += row.overtimeMinutes;
      if (row.overtimeMinutes > 0) {
        if (row.overtimeSource === "official_holiday" || row.overtimeSource === "weekly_rest_and_holiday") {
          holidayOvertimeMinutes += row.overtimeMinutes;
        } else if (row.overtimeSource === "weekly_rest") {
          restDayOvertimeMinutes += row.overtimeMinutes;
        } else {
          regularOvertimeMinutes += row.overtimeMinutes;
        }
      }
      actualMinutes += row.actualMinutes;
      lateMinutes += row.lateMinutes;
      if (row.lateMinutes > 0) lateCount += 1;
      earlyDepartureMinutes += row.earlyDepartureMinutes;
      if (row.earlyDepartureMinutes > 0) earlyDepartureCount += 1;
    }

    const evaluable = attendedDays + absentDays + incompleteDays;
    const adherenceRate = evaluable > 0
      ? Math.min(100, Math.round((attendedDays / evaluable) * 1000) / 10)
      : null;

    return {
      id: employee.id,
      username: employee.username,
      display_name: employee.displayName,
      display_name_ar: employee.displayNameAr,
      section_id: employee.sectionId,
      section_name: employee.sectionName,
      scheduledDays,
      attendedDays,
      daysWorked: attendedDays,
      absentDays,
      leaveDays,
      excusedDays,
      officialHolidayDays,
      restDays,
      incompleteDays,
      onDutyDays,
      actualMinutes,
      workedMinutes: actualMinutes,
      regularMinutes,
      overtimeMinutes,
      regularOvertimeMinutes,
      restDayOvertimeMinutes,
      holidayOvertimeMinutes,
      lateMinutes,
      lateCount,
      earlyDepartureMinutes,
      earlyDepartureCount,
      adherenceRate,
    };
  });
}
