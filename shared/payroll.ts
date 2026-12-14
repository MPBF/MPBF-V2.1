import type { OfficialHolidayRuleSnapshot, OvertimeSource } from "./official-holidays";

/** Payroll snapshots never mutate attendance. Money crosses the API as decimal text. */
export type PayrollDayStatus = "worked" | "absent" | "paid_leave" | "unpaid_leave" | "rest" | "pending";
export type PayrollDay = {
  date: string;
  status: PayrollDayStatus;
  minutes: number | null;
  source: "attendance" | "manual" | "import";
  note: string;
  scheduled?: boolean;
  /** Server-derived session entitlement; absent on historical/manual inputs. */
  attendanceTotals?: {
    creditRule?: "eight_hours";
    basicMinutes: number;
    overtimeMinutes: number;
    shortfallMinutes: number;
    basicTargetMinutes: number;
    overtimeSource?: OvertimeSource;
    holidayNameAr?: string;
    holidayNameEn?: string;
  };
};
export type PayrollAdjustmentType = "reward_overtime" | "deduction_absence";
export type PayrollAdjustmentUnit = "hours" | "days";
export type PayrollAdjustment = {
  id: string;
  type: PayrollAdjustmentType;
  amount: number;
  unit: PayrollAdjustmentUnit;
  reason: string;
  actorId: number;
  actorName?: string | null;
  createdAt: string;
};
export type PayrollRuleSnapshot = {
  monthlyDays: number;
  dailyBasicHours: number;
  overtimeMultiplier: number;
  restDayOvertimeEnabled?: boolean;
  weeklyRestDay?: string;
  officialHolidayPolicy?: OfficialHolidayRuleSnapshot;
};
export type PayrollConfigIssue = {
  code: "missing_factory_policy" | "invalid_overtime_rule" | "invalid_daily_hours" | "missing_salary" | "pending_days";
  userId?: number;
  messageAr: string;
  messageEn: string;
};
export type PayrollEntry = {
  userId: number;
  salary: string;
  food: string;
  /** Older saved snapshots predate this allowance and mean zero, never a live default. */
  other?: string;
  /** Version 1 = legacy basic-only; 2 = gross deduction + basic overtime; 3 = Saudi Labor Law Art. 107. */
  calculationVersion?: 1 | 2 | 3;
  /** Explicit monthly input, independent of recorded daily attendance. */
  monthlySummary?: { overtimeHours: number; absenceDays: number };
  attendancePolicyReview?: true;
  /** Captured factory overtime multiplier in percent for attendance drafts. */
  overtimeRatePercent?: 125 | 150 | 175 | 200;
  /** Frozen Factory Settings constants captured at calculation time for v3 snapshots. */
  ruleSnapshot?: PayrollRuleSnapshot;
  /** Audited manual rewards (extra overtime hours) and deductions (extra absence days/hours). */
  adjustments?: PayrollAdjustment[];
  days: PayrollDay[];
};
export type PayrollOvertimeBySource = {
  regularMinutes: number;
  weeklyRestMinutes: number;
  officialHolidayMinutes: number;
  weeklyRestAndHolidayMinutes: number;
};
export type PayrollTotals = {
  overtimeMinutes: number;
  deductionMinutes: number;
  baseOvertimeMinutes?: number;
  rewardOvertimeMinutes?: number;
  baseDeductionMinutes?: number;
  manualDeductionMinutes?: number;
  overtimeBySource?: PayrollOvertimeBySource;
  dailyBasicHours?: number;
  monthlyDays?: number;
  overtime: string;
  deduction: string;
  net: string;
  pending: number;
  ready: boolean;
};
export type PayrollEmployee = {
  id: number;
  nameAr: string | null;
  nameEn: string | null;
  username: string | null;
};
export type SalaryProfile = {
  userId: number;
  salary: string;
  food: string;
  other: string;
  revision: number;
  updatedAt: string;
};
export type EmployeeSalary = PayrollEmployee & { active: boolean; profile: SalaryProfile | null };
export type SalaryRegister = { employees: EmployeeSalary[] };
export type PayrollSalaryField = "salary" | "food" | "other";
export type PayrollSalaryFieldDiff = {
  field: PayrollSalaryField;
  entryAmount: string;
  currentAmount: string;
};
export type PayrollSalaryMismatch = {
  userId: number;
  fields: PayrollSalaryFieldDiff[];
};
export const PAYROLL_REVIEWS_DEFAULT_LIMIT = 20;
export const PAYROLL_REVIEWS_MAX_LIMIT = 50;
export const PAYROLL_REVIEWS_MAX_OFFSET = 1_000_000;
export const PAYROLL_REVIEW_ACTIONS = ["save", "approve", "reopen"] as const;
export type PayrollReviewAction = (typeof PAYROLL_REVIEW_ACTIONS)[number];

export type PayrollMonth = {
  month: string;
  revision: number;
  status: "draft" | "approved";
  canApprove?: boolean;
  canReopen: boolean;
  ruleDefaults?: PayrollRuleSnapshot & { configured: boolean };
  configIssues?: PayrollConfigIssue[];
  /** Total immutable financial reviews recorded for this month; summaries and details load on demand. */
  reviewCount: number;
  employees: PayrollEmployee[];
  /** Suggestions for new entries only. Saved entries always own their amounts. */
  salaryDefaults?: Record<string, SalaryProfile>;
  /** Informational comparison between month entries and current salary register; never auto-mutates. */
  salaryMismatches?: PayrollSalaryMismatch[];
  entries: PayrollEntry[];
  totals: Record<string, PayrollTotals>;
};
/** Committed report data only; excludes previews, salary defaults and review history. */
export type PayrollSavedReport = Pick<PayrollMonth, "month" | "revision" | "status" | "employees" | "entries" | "totals">;
/** Lightweight metadata row for paginated review listings; omits full entries and totals payloads. */
export type PayrollReviewSummary = {
  id: number;
  revision: number;
  action: PayrollReviewAction;
  actorId: number;
  actorNameAr: string | null;
  actorNameEn: string | null;
  actorUsername: string | null;
  reason: string;
  createdAt: string;
};
export type PayrollReviewPage = {
  month: string;
  action: PayrollReviewAction | null;
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  reviews: PayrollReviewSummary[];
};
export type PayrollReview = PayrollReviewSummary & {
  entries: PayrollEntry[];
  totals: Record<string, PayrollTotals>;
};
/** Individual document payload; no roster, colleague totals or financial history. */
export type PayrollPayslip = Pick<PayrollMonth, "month" | "revision" | "status"> & {
  employee: PayrollEmployee;
  entry: PayrollEntry;
  totals: PayrollTotals;
};
/** Committed employee-scoped payslips for bulk ZIP export; excludes previews, salary defaults, and review history. */
export type PayrollPayslipsBatch = Pick<PayrollMonth, "month" | "revision" | "status"> & {
  count: number;
  payslips: PayrollPayslip[];
};
/** Summary of one approved payroll month available to the signed-in employee only. */
export type SelfPayslipSummary = {
  month: string;
  revision: number;
  status: "approved";
  net: string;
};
export type PayrollChange = { userId: number; date: string | null; before: string; after: string };
export type PayrollPreview = {
  id: string;
  month: string;
  revision: number;
  entries: PayrollEntry[];
  totals: Record<string, PayrollTotals>;
  changes: PayrollChange[];
  configIssues?: PayrollConfigIssue[];
  expiresAt: string;
};

function parsePayrollMoneyCents(value: string | undefined, defaultWhenMissing: boolean): bigint | null {
  if (value === undefined) return defaultWhenMissing ? 0n : null;
  const trimmed = value.trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) return null;
  const whole = match[1];
  const fraction = (match[2] ?? "").padEnd(2, "0");
  return BigInt(whole) * 100n + BigInt(fraction);
}

function formatPayrollMoneyCents(cents: bigint): string {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

/**
 * Compares saved/draft payroll entry salary components against current salary register profiles.
 * Missing `other` in legacy snapshots means 0.00 (never the current profile value).
 * Purely informational: never mutates entries or triggers recalculation.
 */
export function findPayrollSalaryMismatches(
  entries: PayrollEntry[],
  salaryDefaults?: Record<string, SalaryProfile>,
): PayrollSalaryMismatch[] {
  if (!salaryDefaults || !entries.length) return [];
  const mismatches: PayrollSalaryMismatch[] = [];
  const fieldsToCheck: Array<{ field: PayrollSalaryField; defaultWhenMissing: boolean }> = [
    { field: "salary", defaultWhenMissing: false },
    { field: "food", defaultWhenMissing: false },
    { field: "other", defaultWhenMissing: true },
  ];
  for (const entry of entries) {
    const profile = salaryDefaults[String(entry.userId)];
    if (!profile) continue;
    const diffs: PayrollSalaryFieldDiff[] = [];
    for (const { field, defaultWhenMissing } of fieldsToCheck) {
      const entryCents = parsePayrollMoneyCents(entry[field], defaultWhenMissing);
      const currentCents = parsePayrollMoneyCents(profile[field], defaultWhenMissing);
      if (entryCents === null || currentCents === null || entryCents === currentCents) continue;
      diffs.push({
        field,
        entryAmount: formatPayrollMoneyCents(entryCents),
        currentAmount: formatPayrollMoneyCents(currentCents),
      });
    }
    if (diffs.length > 0) {
      mismatches.push({ userId: entry.userId, fields: diffs });
    }
  }
  return mismatches;
}
