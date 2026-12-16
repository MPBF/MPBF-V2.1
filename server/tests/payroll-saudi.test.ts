import { test, expect } from "@jest/globals";
import { calculatePayroll, mergeAttendance, monthDays, payrollChanges, validateEntries } from "../payroll-engine";
import { reconciledPayrollEntries } from "../payroll-attendance";
import { aggregatePeriodSummary, computeDailyAttendanceRange, type DailyAttendanceInput } from "../hr-daily-attendance";
import type { PayrollEntry, PayrollRuleSnapshot } from "../../shared/payroll";
import { calculateMonthlySummary } from "../../shared/payroll-summary";

const month = "2026-11";
const rules: PayrollRuleSnapshot = { monthlyDays: 30, dailyBasicHours: 8, overtimeMultiplier: 1.5 };
const base = (): PayrollEntry => ({ userId: 1, salary: "3000.00", food: "400.00", other: "200.00",
  calculationVersion: 3, ruleSnapshot: rules, days: [], monthlySummary: { overtimeHours: 10, absenceDays: 2 } });
const adjustment = { id: "08fe0fc0-6b3a-41dd-bb52-c7c00aa83b4f", type: "reward_overtime" as const,
  amount: 2, unit: "hours" as const, reason: "Approved performance reward", actorId: 7, createdAt: "2026-12-01T10:00:00.000Z" };

test("overtime is computed on basic salary only and absence deducts basic plus allowances, rounded to nearest whole SAR", () => {
  const entry = base();
  expect(calculatePayroll(entry, month)).toMatchObject({ overtime: "188.00", deduction: "240.00", net: "3548.00", ready: true });
  expect(calculatePayroll({ ...entry, calculationVersion: 2 }, month).overtime).toBe("188.00");
  expect(calculatePayroll({ ...entry, monthlySummary: { overtimeHours: 0, absenceDays: 0 } }, month).net).toBe("3600.00");
  expect(calculateMonthlySummary(entry)).toEqual(calculatePayroll(entry, month));
});

test("factory daily divisor and configured basic overtime multiplier are frozen per entry", () => {
  const entry = { ...base(), ruleSnapshot: { ...rules, dailyBasicHours: 6, overtimeMultiplier: 1.75 } };
  expect(calculatePayroll(entry, month)).toMatchObject({ overtime: "292.00", deduction: "240.00", net: "3652.00" });
  for (const ruleSnapshot of [undefined, { ...rules, overtimeMultiplier: 1.25 }, { ...rules, dailyBasicHours: 0 }])
    expect(calculatePayroll({ ...base(), ruleSnapshot }, month).ready).toBe(false);
  expect(calculatePayroll({ ...base(), salary: "0" }, month).ready).toBe(false);
});

test("rewards and absence deductions add once to base quantities, rounded to nearest whole unit", () => {
  const entry = { ...base(), monthlySummary: { overtimeHours: 10, absenceDays: 1.5 },
    adjustments: [adjustment, { ...adjustment, id: "18fe0fc0-6b3a-41dd-bb52-c7c00aa83b4f",
      type: "deduction_absence" as const, amount: 2 }] };
  expect(calculatePayroll(entry, month)).toMatchObject({ baseOvertimeMinutes: 600, rewardOvertimeMinutes: 120,
    baseDeductionMinutes: 960, manualDeductionMinutes: 120, overtime: "225.00", deduction: "240.00", net: "3585.00" });
  const days = { ...entry, adjustments: [{ ...adjustment, type: "deduction_absence" as const, amount: 0.25, unit: "days" as const }] };
  expect(calculatePayroll(days, month).manualDeductionMinutes).toBe(120);
  expect(validateEntries(month, [entry], new Set([1]))[0].adjustments).toEqual(entry.adjustments);
  expect(() => validateEntries(month, [{ ...entry, adjustments: [{ ...adjustment, reason: " " }] }], new Set([1]))).toThrow();
  expect(() => validateEntries(month, [{ ...entry, adjustments: [{ ...adjustment, actorId: 0 }] }], new Set([1]))).toThrow();
  expect(() => validateEntries(month, [{ ...entry, adjustments: [{ ...adjustment, unit: "days" }] }], new Set([1]))).toThrow();
  expect(payrollChanges([base()], [entry]).some(change => change.after.includes("Approved performance reward"))).toBe(true);
});

test("recalculation preserves adjustments without applying them twice", () => {
  const before = { ...base(), adjustments: [adjustment] };
  const actual = { ...base(), monthlySummary: undefined, days: monthDays(month).map(date => ({
    date, status: "rest" as const, minutes: 0, source: "attendance" as const, note: "Rest" })) };
  const first = mergeAttendance([before], [actual], true);
  const second = mergeAttendance(first, [actual], true);
  expect(first[0].adjustments).toEqual([adjustment]);
  expect(second).toEqual(first);
  expect(calculatePayroll(first[0], month)).toMatchObject({ overtime: "38.00", deduction: "0.00", net: "3638.00" });
});

test("Daily → Period → Payroll reconcile completed sessions, seven-hour entitlement, overtime, shortfall and absence", () => {
  const at = (day: number, hour: number) => new Date(`2026-11-0${day}T${String(hour).padStart(2, "0")}:00:00+03:00`);
  const employee = { id: 1, username: "synthetic", displayName: "Test", displayNameAr: "اختبار",
    sectionId: null, sectionName: null, serviceStart: "2026-01-01", createdAt: null };
  const input: DailyAttendanceInput = { from: "2026-11-01", to: "2026-11-04", employees: [employee],
    now: new Date("2026-12-01T20:00:00Z"), effectiveDate: "2026-01-01", weeklyRestDay: 5,
    assignments: [], shifts: [], leaves: [], exceptions: [],
    sessions: [1, 2, 3].map((day, i) => ({ id: day, userId: 1, shiftId: "daily-session", shiftDate: `2026-11-0${day}`,
      shiftStartAt: at(day, 7), shiftEndAt: at(day, 15), windowEndAt: at(day, 22), expectedMinutes: 420,
      checkInAt: at(day, 7), checkOutAt: at(day, [14, 17, 12][i]), sessionStatus: "completed",
      policy: { maxSessionMinutes: 900, basicWindowMinutes: 480, basicBreakMinutes: 60 } })),
    events: [1, 2, 3].flatMap((day, i) => [
      { id: day * 10, userId: 1, sessionId: day, assignmentId: null, action: "check_in", occurredAt: at(day, 7),
        updatedAt: at(day, 7), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
      { id: day * 10 + 1, userId: 1, sessionId: day, assignmentId: null, action: "check_out", occurredAt: at(day, [14, 17, 12][i]),
        updatedAt: at(day, 17), source: "self", siteId: null, siteName: null, siteDistanceMeters: null },
    ]) };
  const daily = computeDailyAttendanceRange(input);
  const summary = aggregatePeriodSummary([employee], daily)[0];
  const entry = reconciledPayrollEntries(month, [employee], daily, [base()], {}, rules)[0];
  const totals = calculatePayroll(entry, month);
  expect(daily[0]).toMatchObject({ regularMinutes: 420, payrollShortfallMinutes: 0 });
  expect(summary.overtimeMinutes).toBe(totals.overtimeMinutes);
  expect(summary.absentDays).toBe(1);
  expect(totals.overtimeMinutes).toBe(120);
  expect(totals.deductionMinutes).toBe(480);
  expect(totals.overtime).toBe("38.00");
  expect(totals.deduction).toBe("120.00");
  expect(totals.net).toBe("3518.00");
  expect(Number(totals.net)).toBe(3600 + 38 - 120);
  const fridayAt = (hour: number) => new Date(`2026-11-06T${String(hour).padStart(2, "0")}:00:00+03:00`);
  const fridayRows = computeDailyAttendanceRange({ ...input, from: "2026-11-06", to: "2026-11-06",
    sessions: [{ ...input.sessions[0], id: 6, shiftDate: "2026-11-06",
      shiftStartAt: fridayAt(7), shiftEndAt: fridayAt(15), windowEndAt: fridayAt(22),
      checkInAt: fridayAt(7), checkOutAt: fridayAt(14) }],
    events: input.events.slice(0, 2).map((event, index) => ({ ...event, id: 60 + index, sessionId: 6,
      occurredAt: fridayAt(index ? 14 : 7), updatedAt: fridayAt(index ? 14 : 7) })) });
  const fridayEntry = reconciledPayrollEntries(month, [employee], fridayRows, [base()], {}, rules)[0];
  expect(fridayEntry.days[5].attendanceTotals?.basicTargetMinutes).toBe(0);
  expect(validateEntries(month, [fridayEntry], new Set([1]))).toHaveLength(1);
  expect(calculatePayroll(fridayEntry, month)).toMatchObject({ overtime: "131.00", deduction: "0.00", ready: true });
});
