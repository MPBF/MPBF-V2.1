import type { PayrollAdjustment, PayrollEntry, PayrollTotals } from "./payroll";

export function sumAdjustmentMinutes(adjustments: PayrollAdjustment[] | undefined, dailyBasicHours = 8) {
  let rewardOvertimeMinutes = 0;
  let manualDeductionMinutes = 0;
  if (!Array.isArray(adjustments)) return { rewardOvertimeMinutes, manualDeductionMinutes };
  for (const adj of adjustments) {
    if (!adj || !Number.isFinite(adj.amount) || adj.amount <= 0) continue;
    if (adj.type === "reward_overtime") {
      rewardOvertimeMinutes += adj.amount * 60;
    } else if (adj.type === "deduction_absence") {
      manualDeductionMinutes += adj.unit === "days" ? adj.amount * dailyBasicHours * 60 : adj.amount * 60;
    }
  }
  return { rewardOvertimeMinutes, manualDeductionMinutes };
}

export function validRuleSnapshot(entry: PayrollEntry) {
  const rules = entry.ruleSnapshot;
  return !!rules && rules.monthlyDays === 30 && Number.isInteger(rules.dailyBasicHours) &&
    rules.dailyBasicHours >= 4 && rules.dailyBasicHours <= 12 && Number.isFinite(rules.overtimeMultiplier) &&
    rules.overtimeMultiplier >= 1.5 && rules.overtimeMultiplier <= 3 &&
    Math.abs(rules.overtimeMultiplier * 100 - Math.round(rules.overtimeMultiplier * 100)) < 1e-8;
}

/** Shared by inline drafts and the server. Null means incomplete/invalid input, never zero. */
export function calculateMonthlySummary(entry: PayrollEntry): PayrollTotals | null {
  const summary = entry.monthlySummary;
  const validQuantity = (value: number, max: number) => Number.isFinite(value) &&
    value >= 0 && value <= max && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
  const validMoney = (value: string) => /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(value);
  if (!summary || !validQuantity(summary.overtimeHours, 744) || !validQuantity(summary.absenceDays, 30) ||
      !validMoney(entry.salary) || !validMoney(entry.food) || !validMoney(entry.other ?? "0")) return null;
  return calculatePayrollQuantities(entry, summary.overtimeHours * 60,
    summary.absenceDays * (entry.ruleSnapshot?.dailyBasicHours ?? 8) * 60, 0);
}

/** Amounts use integer cents and micro-minutes; round each monthly component once. */
export function calculatePayrollQuantities(entry: PayrollEntry, baseOvertimeMinutes: number,
  baseDeductionMinutes: number, pending: number): PayrollTotals {
  const cents = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  };
  const format = (value: bigint) => {
    const absolute = value < 0n ? -value : value;
    return `${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
  };
  const round = (numerator: bigint, denominator: bigint) => (numerator + denominator / 2n) / denominator;
  const valid = entry.calculationVersion !== 3 || validRuleSnapshot(entry);
  const monthlyDays = valid ? entry.ruleSnapshot?.monthlyDays ?? 30 : 30;
  const dailyBasicHours = valid ? entry.ruleSnapshot?.dailyBasicHours ?? 8 : 8;
  const monthlyMinutes = BigInt(monthlyDays * dailyBasicHours * 60);
  const overtimeRatePercent = entry.calculationVersion === 3
    ? Math.round((valid ? entry.ruleSnapshot!.overtimeMultiplier : 1.5) * 100)
    : entry.overtimeRatePercent ?? 150;
  const { rewardOvertimeMinutes, manualDeductionMinutes } = sumAdjustmentMinutes(entry.adjustments, dailyBasicHours);
  const overtimeMinutes = baseOvertimeMinutes + rewardOvertimeMinutes;
  const deductionMinutes = baseDeductionMinutes + manualDeductionMinutes;
  const basic = cents(entry.salary);
  const gross = basic + cents(entry.food) + cents(entry.other ?? "0");
  const overtime = entry.calculationVersion === 3
    ? round(
      (gross * 100n + basic * BigInt(Math.max(0, overtimeRatePercent - 100))) * BigInt(Math.round(overtimeMinutes * 1_000_000)),
      monthlyMinutes * 100n * 1_000_000n,
    )
    : round(
      basic * BigInt(Math.round(overtimeMinutes * 1_000_000)) * BigInt(overtimeRatePercent),
      monthlyMinutes * 100n * 1_000_000n,
    );
  const deduction = round(
    gross * BigInt(Math.round(deductionMinutes * 1_000_000)),
    monthlyMinutes * 1_000_000n,
  );
  return {
    overtimeMinutes,
    deductionMinutes,
    ...(entry.calculationVersion === 3 ? { baseOvertimeMinutes, rewardOvertimeMinutes,
      baseDeductionMinutes, manualDeductionMinutes, dailyBasicHours, monthlyDays } : {}),
    overtime: format(overtime),
    deduction: format(deduction),
    net: format(gross + overtime - deduction),
    pending,
    ready: basic > 0n && pending === 0 && valid,
  };
}
