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
export type PayrollEntry = {
  userId: number;
  salary: string;
  food: string;
  /** Older saved snapshots predate this allowance and mean zero, never a live default. */
  other?: string;
  /** Version 1 / missing retains historical basic-only deductions. */
  calculationVersion?: 1 | 2;
  /** Explicit monthly input, independent of recorded daily attendance. */
  monthlySummary?: { overtimeHours: number; absenceDays: number };
  attendancePolicyReview?: true;
  /** Captured factory overtime multiplier in percent for attendance drafts. */
  overtimeRatePercent?: 125 | 150 | 175 | 200;
  days: PayrollDay[];
};
export type PayrollTotals = {
  overtimeMinutes: number;
  deductionMinutes: number;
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
  canReopen: boolean;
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
  expiresAt: string;
};
