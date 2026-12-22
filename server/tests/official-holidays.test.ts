import { test, expect } from "@jest/globals";
import {
  calculateAttendanceSession,
  DEFAULT_ATTENDANCE_POLICY,
  type AttendancePolicy,
} from "../../shared/attendance-calculation";
import {
  expandOfficialHolidayDates,
  officialHolidaysForMonth,
  validateOfficialHolidayEntries,
  type OfficialHolidayEntry,
} from "../../shared/official-holidays";
import type { PayrollEntry, PayrollRuleSnapshot } from "../../shared/payroll";
import {
  aggregatePeriodSummary,
  computeDailyAttendanceRange,
  summarizeDailyCounts,
  type DailyAttendanceInput,
} from "../hr-daily-attendance";
import { reconciledPayrollEntries } from "../payroll-attendance";
import { calculatePayroll, validateEntries } from "../payroll-engine";
import { factoryDayShift, scheduledShift } from "../scheduled-attendance";
import { monthlyAttendanceStatuses } from "../self-attendance-history";

const NATIONAL_DAY: OfficialHolidayEntry = {
  id: "sa-national-2026",
  type: "national_day",
  nameAr: "اليوم الوطني",
  nameEn: "National Day",
  startDate: "2026-09-23", // Wednesday
  endDate: "2026-09-23",
};

const EID_OVERLAPPING_FRIDAY: OfficialHolidayEntry = {
  id: "eid-fitr-2026",
  type: "eid_al_fitr",
  nameAr: "عيد الفطر",
  nameEn: "Eid Al-Fitr",
  startDate: "2026-09-24", // Thursday
  endDate: "2026-09-25",   // Friday (weekly rest day)
};

const rules: PayrollRuleSnapshot = {
  monthlyDays: 30,
  dailyBasicHours: 8,
  overtimeMultiplier: 1.5,
  weeklyRestDay: "friday",
  officialHolidayPolicy: {
    holidayScope: "official_only",
    workedRule: "all_hours_overtime",
    approvedRevision: 1,
    approvedAt: "2026-09-01T08:00:00.000Z",
    holidays: [NATIONAL_DAY, EID_OVERLAPPING_FRIDAY],
  },
};

const basePayrollEntry = (): PayrollEntry => ({
  userId: 1,
  salary: "3000.00",
  food: "400.00",
  other: "200.00",
  calculationVersion: 3,
  ruleSnapshot: rules,
  days: [],
});

test("validates official-only holidays, rejects overlaps and invalid ranges, and clips by month", () => {
  expect(validateOfficialHolidayEntries([NATIONAL_DAY, EID_OVERLAPPING_FRIDAY])).toEqual({
    ok: true,
    expandedCount: 3,
  });

  // Overlapping date between two entries is rejected
  const overlapping: OfficialHolidayEntry = {
    id: "overlap",
    type: "founding_day",
    nameAr: "يوم التأسيس",
    nameEn: "Founding Day",
    startDate: "2026-09-23",
    endDate: "2026-09-24",
  };
  expect(validateOfficialHolidayEntries([NATIONAL_DAY, overlapping]).ok).toBe(false);

  // End before start is rejected
  expect(validateOfficialHolidayEntries([{ ...NATIONAL_DAY, endDate: "2026-09-22" }]).ok).toBe(false);

  // Non-official / custom type is rejected
  expect(validateOfficialHolidayEntries([{ ...NATIONAL_DAY, type: "factory_custom" as any }]).ok).toBe(false);

  // Expansion and month filtering
  const expanded = expandOfficialHolidayDates([NATIONAL_DAY, EID_OVERLAPPING_FRIDAY]);
  expect([...expanded.keys()].sort()).toEqual(["2026-09-23", "2026-09-24", "2026-09-25"]);
  expect(officialHolidaysForMonth("2026-09", [NATIONAL_DAY, EID_OVERLAPPING_FRIDAY])).toHaveLength(2);
  expect(officialHolidaysForMonth("2026-10", [NATIONAL_DAY, EID_OVERLAPPING_FRIDAY])).toHaveLength(0);
});

test("working on an approved official holiday counts all worked hours as standard overtime without double-counting on weekly rest day", () => {
  // 1. Open daily session on official holiday (Wednesday 2026-09-23), 7h worked (07:00-14:00)
  const holidayPolicy: AttendancePolicy = {
    ...DEFAULT_ATTENDANCE_POLICY,
    officialHoliday: true,
    officialHolidayNameAr: "اليوم الوطني",
    officialHolidayNameEn: "National Day",
    officialHolidayType: "national_day",
    officialHolidayWorkedRule: "all_hours_overtime",
  };
  const wedCalc = calculateAttendanceSession(
    [
      { id: 1, action: "check_in", at: "2026-09-23T07:00:00+03:00" },
      { id: 2, action: "check_out", at: "2026-09-23T14:00:00+03:00" },
    ],
    new Date("2026-09-24T00:00:00+03:00"),
    holidayPolicy,
  );
  expect(wedCalc).toMatchObject({
    state: "completed",
    friday: false,
    officialHoliday: true,
    basicTargetMinutes: 0,
    basicMinutes: 0,
    overtimeMinutes: 420,
    payableMinutes: 420,
    shortfallMinutes: 0,
    overtimeSource: "official_holiday",
  });

  // 2. Official holiday coinciding with Friday (weekly rest day) — counted ONCE, never 2x!
  const friHolidayCalc = calculateAttendanceSession(
    [
      { id: 3, action: "check_in", at: "2026-09-25T07:00:00+03:00" },
      { id: 4, action: "check_out", at: "2026-09-25T14:00:00+03:00" },
    ],
    new Date("2026-09-26T00:00:00+03:00"),
    holidayPolicy,
  );
  expect(friHolidayCalc).toMatchObject({
    state: "completed",
    friday: true,
    officialHoliday: true,
    basicTargetMinutes: 0,
    basicMinutes: 0,
    overtimeMinutes: 420,
    payableMinutes: 420,
    shortfallMinutes: 0,
    overtimeSource: "weekly_rest_and_holiday",
  });

  // 3. Scheduled shift on an official holiday (8h worked, even when regular maxDailyOvertimeHours = 4h)
  const scheduled = scheduledShift(
    factoryDayShift,
    new Date("2026-09-23T07:05:00+03:00"),
    5,
    { dailyBasicHours: 8, maxDailyOvertimeHours: 4, overtimeMultiplier: 1.5 },
    { date: "2026-09-23", id: NATIONAL_DAY.id, type: "national_day", nameAr: "اليوم الوطني", nameEn: "National Day" },
  );
  expect(scheduled?.policy.officialHoliday).toBe(true);
  const schedCalc = calculateAttendanceSession(
    [
      { id: 5, action: "check_in", at: "2026-09-23T07:00:00+03:00" },
      { id: 6, action: "check_out", at: "2026-09-23T15:00:00+03:00" },
    ],
    new Date("2026-09-24T00:00:00+03:00"),
    scheduled!.policy,
  );
  expect(schedCalc).toMatchObject({
    state: "completed",
    officialHoliday: true,
    basicMinutes: 0,
    overtimeMinutes: 480,
    overtimeSource: "official_holiday",
  });
});

test("Daily Attendance → Period Summary → Payroll parity for official holidays, rest overlap, and prospective-only frozen snapshots", () => {
  const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+03:00`);
  const employee = {
    id: 1,
    username: "worker1",
    displayName: "Worker One",
    displayNameAr: "عامل 1",
    sectionId: null,
    sectionName: null,
    serviceStart: "2026-01-01",
    createdAt: null,
  };

  // Day 1 (2026-09-22 Tue): Normal workday, 7h worked (regular)
  // Day 2 (2026-09-23 Wed): Official holiday (National Day), worked 7h (frozen officialHoliday=true)
  // Day 3 (2026-09-24 Thu): Official holiday (Eid), did NOT work → official_holiday, NOT absent
  // Day 4 (2026-09-25 Fri): Official holiday (Eid) + Weekly Rest Day, worked 6h → counted ONCE (360m), source=weekly_rest_and_holiday
  const holidayPolicy: AttendancePolicy = {
    ...DEFAULT_ATTENDANCE_POLICY,
    officialHoliday: true,
    officialHolidayNameAr: "اليوم الوطني",
    officialHolidayNameEn: "National Day",
    officialHolidayType: "national_day",
    officialHolidayWorkedRule: "all_hours_overtime",
  };
  const eidPolicy: AttendancePolicy = {
    ...DEFAULT_ATTENDANCE_POLICY,
    officialHoliday: true,
    officialHolidayNameAr: "عيد الفطر",
    officialHolidayNameEn: "Eid Al-Fitr",
    officialHolidayType: "eid_al_fitr",
    officialHolidayWorkedRule: "all_hours_overtime",
  };

  const input: DailyAttendanceInput = {
    from: "2026-09-22",
    to: "2026-09-25",
    employees: [employee],
    now: new Date("2026-10-01T12:00:00Z"),
    effectiveDate: "2026-01-01",
    weeklyRestDay: 5,
    officialHolidays: [NATIONAL_DAY, EID_OVERLAPPING_FRIDAY],
    assignments: [],
    shifts: [],
    leaves: [],
    exceptions: [],
    sessions: [
      {
        id: 101, userId: 1, shiftId: "daily-session", shiftDate: "2026-09-22",
        shiftStartAt: at("2026-09-22", 7), shiftEndAt: at("2026-09-22", 15), windowEndAt: at("2026-09-22", 22),
        expectedMinutes: 420, checkInAt: at("2026-09-22", 7), checkOutAt: at("2026-09-22", 14),
        sessionStatus: "completed", policy: { ...DEFAULT_ATTENDANCE_POLICY },
      },
      {
        id: 102, userId: 1, shiftId: "daily-session", shiftDate: "2026-09-23",
        shiftStartAt: at("2026-09-23", 7), shiftEndAt: at("2026-09-23", 15), windowEndAt: at("2026-09-23", 22),
        expectedMinutes: 0, checkInAt: at("2026-09-23", 7), checkOutAt: at("2026-09-23", 14),
        sessionStatus: "completed", policy: holidayPolicy,
      },
      {
        id: 103, userId: 1, shiftId: "daily-session", shiftDate: "2026-09-25",
        shiftStartAt: at("2026-09-25", 7), shiftEndAt: at("2026-09-25", 15), windowEndAt: at("2026-09-25", 22),
        expectedMinutes: 0, checkInAt: at("2026-09-25", 7), checkOutAt: at("2026-09-25", 13),
        sessionStatus: "completed", policy: eidPolicy,
      },
    ],
    events: [
      { id: 1, userId: 1, sessionId: 101, assignmentId: null, action: "check_in", occurredAt: at("2026-09-22", 7), updatedAt: at("2026-09-22", 7), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
      { id: 2, userId: 1, sessionId: 101, assignmentId: null, action: "check_out", occurredAt: at("2026-09-22", 14), updatedAt: at("2026-09-22", 14), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
      { id: 3, userId: 1, sessionId: 102, assignmentId: null, action: "check_in", occurredAt: at("2026-09-23", 7), updatedAt: at("2026-09-23", 7), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
      { id: 4, userId: 1, sessionId: 102, assignmentId: null, action: "check_out", occurredAt: at("2026-09-23", 14), updatedAt: at("2026-09-23", 14), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
      { id: 5, userId: 1, sessionId: 103, assignmentId: null, action: "check_in", occurredAt: at("2026-09-25", 7), updatedAt: at("2026-09-25", 7), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
      { id: 6, userId: 1, sessionId: 103, assignmentId: null, action: "check_out", occurredAt: at("2026-09-25", 13), updatedAt: at("2026-09-25", 13), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
    ],
  };

  const daily = computeDailyAttendanceRange(input);
  expect(daily).toHaveLength(4);
  expect(daily[0]).toMatchObject({ date: "2026-09-22", status: "present", regularMinutes: 420, overtimeMinutes: 0, isOfficialHoliday: false });
  expect(daily[1]).toMatchObject({ date: "2026-09-23", status: "present", regularMinutes: 0, overtimeMinutes: 420, isOfficialHoliday: true, overtimeSource: "official_holiday", isScheduledWorkday: false });
  expect(daily[2]).toMatchObject({ date: "2026-09-24", status: "official_holiday", regularMinutes: 0, overtimeMinutes: 0, isOfficialHoliday: true, isScheduledWorkday: false });
  expect(daily[3]).toMatchObject({ date: "2026-09-25", status: "present", regularMinutes: 0, overtimeMinutes: 360, isOfficialHoliday: true, isRestDay: true, overtimeSource: "weekly_rest_and_holiday", isScheduledWorkday: false });

  const counts = summarizeDailyCounts(daily);
  expect(counts.official_holiday).toBe(1);
  expect(counts.absent).toBe(0);

  const summary = aggregatePeriodSummary([employee], daily)[0];
  expect(summary).toMatchObject({
    attendedDays: 3,
    absentDays: 0,
    officialHolidayDays: 1,
    regularMinutes: 420,
    overtimeMinutes: 780, // 420 + 360 (no double-counting!)
    holidayOvertimeMinutes: 780,
    restDayOvertimeMinutes: 0,
    regularOvertimeMinutes: 0,
  });

  // Payroll reconciliation parity
  const entry = reconciledPayrollEntries("2026-09", [employee], daily, [basePayrollEntry()], {}, rules)[0];
  expect(validateEntries("2026-09", [entry], new Set([1]))).toHaveLength(1);
  expect(entry.ruleSnapshot?.officialHolidayPolicy?.approvedRevision).toBe(1);
  expect(entry.ruleSnapshot?.officialHolidayPolicy?.holidays).toHaveLength(2);

  const totals = calculatePayroll(entry, "2026-09");
  expect(totals.overtimeMinutes).toBe(summary.overtimeMinutes);
  expect(totals.deductionMinutes).toBe(0);
  expect(totals.overtimeBySource).toEqual({
    regularMinutes: 0,
    weeklyRestMinutes: 0,
    officialHolidayMinutes: 420,
    weeklyRestAndHolidayMinutes: 360,
  });
  expect(totals.ready).toBe(true);

  // Self-attendance history must also never mark 2026-09-24 as absent
  const selfHistory = monthlyAttendanceStatuses({
    month: "2026-09",
    now: new Date("2026-09-26T12:00:00Z"),
    assignments: [],
    recordedDays: ["2026-09-22", "2026-09-23", "2026-09-25"],
    approvedLeaves: [],
    serviceStartDate: "2026-09-22",
    included: true,
    effectiveDate: "2026-01-01",
    weeklyRestDay: 5,
    officialHolidays: [NATIONAL_DAY, EID_OVERLAPPING_FRIDAY],
  });
  expect(selfHistory.dayStatuses.some((d) => d.day === "2026-09-24")).toBe(false);

  // Prospective-only guarantee: an existing recorded session on 2026-09-23 whose policy_snapshot
  // did NOT have officialHoliday=true at check-in time is NOT retroactively turned into holiday overtime
  const retroactiveCheck = computeDailyAttendanceRange({
    ...input,
    from: "2026-09-23",
    to: "2026-09-23",
    sessions: [{ ...input.sessions[1], expectedMinutes: 420, policy: { ...DEFAULT_ATTENDANCE_POLICY } }],
    events: input.events.slice(2, 4),
  });
  expect(retroactiveCheck[0]).toMatchObject({
    isOfficialHoliday: false,
    regularMinutes: 420,
    overtimeMinutes: 0,
    overtimeSource: null,
  });
});
