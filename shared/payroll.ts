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
export type PayrollTotals = {
  overtimeMinutes: number;
  deductionMinutes: number;
  baseOvertimeMinutes?: number;
  rewardOvertimeMinutes?: number;
  baseDeductionMinutes?: number;
  manualDeductionMinutes?: number;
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
export type PayrollMonth = {
  month: string;
  revision: number;
  status: "draft" | "approved";
  canApprove?: boolean;
  canReopen: boolean;
  ruleDefaults?: PayrollRuleSnapshot & { configured: boolean };
  configIssues?: PayrollConfigIssue[];
  reviews: PayrollReview[];
  employees: PayrollEmployee[];
  /** Suggestions for new entries only. Saved entries always own their amounts. */
  salaryDefaults?: Record<string, SalaryProfile>;
  entries: PayrollEntry[];
  totals: Record<string, PayrollTotals>;
};
/** Committed report data only; excludes previews, salary defaults and review history. */
export type PayrollSavedReport = Pick<PayrollMonth, "month" | "revision" | "status" | "employees" | "entries" | "totals">;
export type PayrollReview = {
  id: number;
  revision: number;
  action: "save" | "approve" | "reopen";
  actorId: number;
  reason: string;
  createdAt: string;
  entries: PayrollEntry[];
  totals: Record<string, PayrollTotals>;
};
/** Individual document payload; no roster, colleague totals or financial history. */
export type PayrollPayslip = Pick<PayrollMonth, "month" | "revision" | "status"> & {
  employee: PayrollEmployee;
  entry: PayrollEntry;
  totals: PayrollTotals;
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
