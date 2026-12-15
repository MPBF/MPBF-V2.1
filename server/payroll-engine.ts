import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import type { PayrollChange, PayrollDay, PayrollEntry, PayrollOvertimeBySource, PayrollTotals } from "@shared/payroll";
import { OFFICIAL_HOLIDAY_TYPES } from "../shared/official-holidays";
import { calculateMonthlySummary, calculatePayrollQuantities } from "../shared/payroll-summary";

export function payrollError(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}
export function monthDays(month: string): string[] {
  if (!/^(20\d{2})-(0[1-9]|1[0-2])$/.test(month)) payrollError("Invalid payroll month (2000–2099).");
  const [year, part] = month.split("-").map(Number);
  return Array.from({ length: new Date(Date.UTC(year, part, 0)).getUTCDate() },
    (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}
export const payrollMoneySchema = z.string().regex(/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/);
const money = payrollMoneySchema;
const monthlyNumber = (max: number) => z.number().finite().min(0).max(max)
  .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001, "Use at most two decimal places.");
const daySchema = z.object({
  date: z.string(),
  status: z.enum(["worked", "absent", "paid_leave", "unpaid_leave", "rest", "pending"]),
  minutes: z.number().int().min(0).max(1440).nullable(),
  source: z.enum(["attendance", "manual", "import"]),
  note: z.string().trim().max(1000),
  scheduled: z.boolean().optional(),
  attendanceTotals: z.object({
    creditRule: z.literal("eight_hours").optional(),
    basicMinutes: z.number().finite().min(0).max(1440),
    overtimeMinutes: z.number().finite().min(0).max(1440),
    shortfallMinutes: z.number().finite().min(0).max(1440),
    basicTargetMinutes: z.number().finite().min(0).max(1440),
    overtimeSource: z.enum(["regular", "weekly_rest", "official_holiday", "weekly_rest_and_holiday"]).optional(),
    holidayNameAr: z.string().max(120).optional(),
    holidayNameEn: z.string().max(120).optional(),
  }).strict().optional(),
}).strict().superRefine((day, ctx) => {
  if ((day.status === "pending" && day.minutes !== null) ||
      (day.status !== "pending" && day.minutes === null) ||
      (day.status !== "worked" && day.status !== "pending" && day.minutes !== 0)) {
    ctx.addIssue({ code: "custom", message: "Minutes do not match the day status." });
  }
});
const officialHolidaySnapshotSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.enum(OFFICIAL_HOLIDAY_TYPES),
  nameAr: z.string().min(1).max(120),
  nameEn: z.string().min(1).max(120),
  startDate: z.string().regex(/^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
  endDate: z.string().regex(/^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
  note: z.string().max(300).optional(),
}).strict();
export const entriesSchema = z.array(z.object({
  userId: z.number().int().positive(),
  salary: money,
  food: money,
  other: money.optional(),
  attendancePolicyReview: z.literal(true).optional(),
  overtimeRatePercent: z.union([z.literal(125), z.literal(150), z.literal(175), z.literal(200)]).optional(),
   calculationVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
   ruleSnapshot: z.object({
     monthlyDays: z.literal(30), dailyBasicHours: z.number().int().min(4).max(12),
     overtimeMultiplier: z.number().finite().min(1).max(3),
     weeklyRestDay: z.string().optional(), restDayOvertimeEnabled: z.boolean().optional(),
     officialHolidayPolicy: z.object({
       holidayScope: z.literal("official_only"),
       workedRule: z.literal("all_hours_overtime"),
       approvedRevision: z.number().int().min(0),
       approvedAt: z.string().nullable(),
       holidays: z.array(officialHolidaySnapshotSchema).max(100),
     }).strict().optional(),
     configured: z.boolean().optional(),
   }).strict().optional(),
   adjustments: z.array(z.object({
     id: z.string().uuid(), type: z.enum(["reward_overtime", "deduction_absence"]),
     amount: monthlyNumber(744).refine(value => value > 0), unit: z.enum(["hours", "days"]),
     reason: z.string().trim().min(1).max(1000), actorId: z.number().int().positive(),
     actorName: z.string().max(200).nullable().optional(), createdAt: z.string().datetime(),
   }).strict().superRefine((adjustment, ctx) => {
     if ((adjustment.type === "reward_overtime" && adjustment.unit !== "hours") ||
         (adjustment.unit === "days" && adjustment.amount > 30))
       ctx.addIssue({ code: "custom", message: "Invalid adjustment unit or quantity." });
   })).max(100).optional(),
  monthlySummary: z.object({
    overtimeHours: monthlyNumber(744),
    absenceDays: monthlyNumber(30),
  }).strict().optional(),
  days: z.array(daySchema).max(31),
}).strict()).max(1000);

export function validateEntries(month: string, value: unknown, allowed: Set<number>): PayrollEntry[] {
  const validDays = new Set(monthDays(month));
  const parsed = entriesSchema.safeParse(value);
  if (!parsed.success) payrollError(`Invalid payroll data: ${parsed.error.issues[0]?.message}`);
  const seen = new Set<number>();
  for (const entry of parsed.data) {
    if (!allowed.has(entry.userId)) payrollError(`Unknown employee ID: ${entry.userId}`);
    if (seen.has(entry.userId)) payrollError(`Duplicate employee ID: ${entry.userId}`);
    seen.add(entry.userId);
    const dates = new Set<string>();
    for (const day of entry.days) {
      if (!validDays.has(day.date)) payrollError(`Invalid or out-of-month date: ${day.date}`);
      if (dates.has(day.date)) payrollError(`Duplicate employee/date: ${entry.userId} / ${day.date}`);
      dates.add(day.date);
    }
    entry.days.sort((a, b) => a.date.localeCompare(b.date));
    entry.salary = formatCents(cents(entry.salary));
    entry.food = formatCents(cents(entry.food));
    entry.other = formatCents(cents(entry.other ?? "0"));
  }
  return parsed.data.sort((a, b) => a.userId - b.userId);
}
export const cents = (value: string) => {
  const [whole, frac = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
};
export function formatCents(value: bigint) {
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}
const roundWholeRatio = (numerator: bigint, denominator: bigint) => {
  const unitDenom = denominator * 100n;
  return ((numerator + unitDenom / 2n) / unitDenom) * 100n;
};
const roundCentsWhole = (value: bigint) =>
  value >= 0n ? ((value + 50n) / 100n) * 100n : -(((-value + 50n) / 100n) * 100n);
export function calculatePayroll(entry: PayrollEntry, month: string): PayrollTotals {
  if (entry.monthlySummary) {
    monthDays(month);
    const totals = calculateMonthlySummary(entry);
    if (!totals) payrollError("Invalid monthly payroll summary.");
    return totals;
  }
   let overtimeMinutes = 0, deductionMinutes = 0;
   const overtimeBySource: PayrollOvertimeBySource = {
     regularMinutes: 0,
     weeklyRestMinutes: 0,
     officialHolidayMinutes: 0,
     weeklyRestAndHolidayMinutes: 0,
   };
   let hasSourcedOvertime = false;
   const dayMinutes = entry.calculationVersion === 3 ? (entry.ruleSnapshot?.dailyBasicHours ?? 8) * 60 : 480;
  const days = new Map(entry.days.map(day => [day.date, day]));
  let pending = 0;
  for (const date of monthDays(month)) {
    const day = days.get(date);
    if (!day || day.status === "pending") { pending++; continue; }
    if (day.status === "worked") {
      if (day.attendanceTotals) {
        const dayOt = day.attendanceTotals.overtimeMinutes;
        overtimeMinutes += dayOt;
        if (dayOt > 0 && day.attendanceTotals.overtimeSource) {
          hasSourcedOvertime = true;
          if (day.attendanceTotals.overtimeSource === "official_holiday") overtimeBySource.officialHolidayMinutes += dayOt;
          else if (day.attendanceTotals.overtimeSource === "weekly_rest_and_holiday") overtimeBySource.weeklyRestAndHolidayMinutes += dayOt;
          else if (day.attendanceTotals.overtimeSource === "weekly_rest") overtimeBySource.weeklyRestMinutes += dayOt;
          else overtimeBySource.regularMinutes += dayOt;
        }
        if (day.scheduled !== false && day.attendanceTotals.basicTargetMinutes > 0)
           deductionMinutes += dayMinutes * day.attendanceTotals.shortfallMinutes / day.attendanceTotals.basicTargetMinutes;
      } else {
         overtimeMinutes += Math.max(0, day.minutes! - dayMinutes);
         if (day.scheduled !== false) deductionMinutes += Math.max(0, dayMinutes - day.minutes!);
      }
    }
     if (day.status === "absent" || day.status === "unpaid_leave") deductionMinutes += dayMinutes;
  }
   if (entry.calculationVersion === 3) {
     const computed = calculatePayrollQuantities(entry, overtimeMinutes, deductionMinutes, pending);
     return hasSourcedOvertime ? { ...computed, overtimeBySource } : computed;
   }
   // Exact integer cents × rational rate; round monthly quantities and money to nearest whole unit.
  const roundedOvertimeMinutes = Math.round(overtimeMinutes / 60) * 60;
  const roundedDeductionMinutes = Math.round(deductionMinutes / 480) * 480;
  const basic = cents(entry.salary), food = cents(entry.food), other = cents(entry.other ?? "0");
  const deductionBase = entry.calculationVersion === 2 ? basic + food + other : basic;
  const overtime = roundWholeRatio(basic * BigInt(Math.round(roundedOvertimeMinutes * 1_000_000)) *
    BigInt(entry.overtimeRatePercent ?? 150), 1_440_000n * 1_000_000n);
  const deduction = roundWholeRatio(deductionBase * BigInt(Math.round(roundedDeductionMinutes * 1_000_000)), 14400n * 1_000_000n);
  return {
    overtimeMinutes: roundedOvertimeMinutes, deductionMinutes: roundedDeductionMinutes, pending, ready: pending === 0 && basic > 0n,
    overtime: formatCents(overtime), deduction: formatCents(deduction),
    net: formatCents(roundCentsWhole(basic + food + other + overtime - deduction)),
  };
}
export const payrollTotals = (entries: PayrollEntry[], month: string) =>
  Object.fromEntries(entries.map(entry => [entry.userId, calculatePayroll(entry, month)]));

export function assertPayrollEditable(status: string = "draft") {
  if (status !== "draft") payrollError("Payroll is locked. An authorized reopening is required.", 409);
}

export function assertPayrollReady(entries: PayrollEntry[], month: string) {
  // A deliberately selected payroll roster is valid; do not add employees or alter money.
  if (!entries.length || entries.some(entry => !calculatePayroll(entry, month).ready)) {
    payrollError("Payroll is incomplete. Resolve pending days and enter a positive basic salary for every entry.", 409);
  }
}

export function payrollChanges(before: PayrollEntry[], after: PayrollEntry[]): PayrollChange[] {
  const changes: PayrollChange[] = [];
  const old = new Map(before.map(entry => [entry.userId, entry]));
  for (const entry of after) {
    const previous = old.get(entry.userId);
     if (!isDeepStrictEqual(previous?.adjustments ?? [], entry.adjustments ?? []) ||
         !isDeepStrictEqual(previous?.ruleSnapshot, entry.ruleSnapshot)) changes.push({
       userId: entry.userId, date: null,
       before: JSON.stringify({ adjustments: previous?.adjustments ?? [], ruleSnapshot: previous?.ruleSnapshot }),
       after: JSON.stringify({ adjustments: entry.adjustments ?? [], ruleSnapshot: entry.ruleSnapshot }),
     });
     if (!isDeepStrictEqual(previous?.monthlySummary ?? null, entry.monthlySummary ?? null) ||
        (previous?.calculationVersion ?? 1) !== (entry.calculationVersion ?? 1) ||
        (previous?.overtimeRatePercent ?? 150) !== (entry.overtimeRatePercent ?? 150)) changes.push({
      userId: entry.userId, date: null,
      before: JSON.stringify({ monthlySummary: previous?.monthlySummary ?? null, calculationVersion: previous?.calculationVersion ?? 1, overtimeRatePercent: previous?.overtimeRatePercent ?? 150 }),
      after: JSON.stringify({ monthlySummary: entry.monthlySummary ?? null, calculationVersion: entry.calculationVersion ?? 1, overtimeRatePercent: entry.overtimeRatePercent ?? 150 }),
    });
    if (previous?.salary !== entry.salary || previous?.food !== entry.food ||
        (previous?.other ?? "0.00") !== (entry.other ?? "0.00")) changes.push({
      userId: entry.userId, date: null,
      before: JSON.stringify(previous ? { salary: previous.salary, food: previous.food, other: previous.other ?? "0.00" } : null),
      after: JSON.stringify({ salary: entry.salary, food: entry.food, other: entry.other ?? "0.00" }),
    });
    const oldDays = new Map(previous?.days.map(day => [day.date, day]) ?? []);
    const newDays = new Map(entry.days.map(day => [day.date, day]));
    for (const date of new Set([...oldDays.keys(), ...newDays.keys()])) {
      const a = oldDays.get(date), b = newDays.get(date);
      if (!isDeepStrictEqual(a, b)) changes.push({
        userId: entry.userId, date, before: JSON.stringify(a ?? null), after: JSON.stringify(b ?? null),
      });
    }
  }
  for (const entry of before) if (!after.some(next => next.userId === entry.userId)) {
    changes.push({ userId: entry.userId, date: null, before: JSON.stringify(entry), after: "null" });
  }
  return changes;
}

/** Browser edits cannot forge an attendance source or silently resolve unknown hours. */
export function markManualChanges(before: PayrollEntry[], after: PayrollEntry[]) {
  const original = new Map(before.flatMap(entry => entry.days.map(day => [`${entry.userId}:${day.date}`, day] as const)));
  for (const entry of after) for (const day of entry.days) {
    const prev = original.get(`${entry.userId}:${day.date}`);
    if (isDeepStrictEqual(prev, day)) continue;
    if (!day.note && day.status !== "pending") payrollError(`A review note is required: ${entry.userId} / ${day.date}`);
    // A note does not change the trusted payroll inputs on an attendance day.
    day.source = "manual";
    const sameAttendance = prev && prev.status === day.status && prev.minutes === day.minutes;
    if (sameAttendance && prev.attendanceTotals) {
      // Keep the previously verified totals and preserve the note on a refresh.
      day.attendanceTotals = prev.attendanceTotals;
    } else {
      delete day.attendanceTotals;
    }
    if (sameAttendance) {
      day.scheduled = prev.scheduled;
      continue;
    }
    // Editing hours/notes does not change the stored assignment designation.
    // A newly entered worked/absent day explicitly designates a workday.
    day.scheduled = day.status === "worked" && prev?.status === "worked" && typeof prev.scheduled === "boolean"
      ? prev.scheduled : day.status === "worked" || day.status === "absent" || day.status === "unpaid_leave";
  }
}

export function mergeAttendance(before: PayrollEntry[], actual: PayrollEntry[], replaceManual: boolean) {
  const old = new Map(before.map(entry => [entry.userId, entry]));
  return actual.map(entry => {
    const previous = old.get(entry.userId);
    // Monthly imported totals are manual financial input, not inferred daily records.
    if (previous?.monthlySummary && !replaceManual) return previous;
    const oldDays = new Map(previous?.days.map(day => [day.date, day]) ?? []);
    return { ...entry, adjustments: previous?.adjustments ?? entry.adjustments, monthlySummary: undefined,
      calculationVersion: entry.calculationVersion ?? 2 as const, days: entry.days.map(day => {
      const prev = oldDays.get(day.date);
      return !replaceManual && prev && prev.source !== "attendance" ? prev : day;
    }) };
  }).concat(before.filter(entry => !actual.some(next => next.userId === entry.userId)));
}
export const emptyDay = (date: string, status: PayrollDay["status"], note: string): PayrollDay => ({
  date, status, minutes: status === "pending" ? null : 0, source: "attendance", note,
});
