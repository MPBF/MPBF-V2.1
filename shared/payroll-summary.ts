import type { PayrollEntry, PayrollTotals } from "./payroll";

/** Shared by inline drafts and the server. Null means incomplete/invalid input, never zero. */
export function calculateMonthlySummary(entry: PayrollEntry): PayrollTotals | null {
  const summary = entry.monthlySummary;
  const validQuantity = (value: number, max: number) => Number.isFinite(value) &&
    value >= 0 && value <= max && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
  const validMoney = (value: string) => /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(value);
  if (!summary || !validQuantity(summary.overtimeHours, 744) || !validQuantity(summary.absenceDays, 30) ||
      !validMoney(entry.salary) || !validMoney(entry.food) || !validMoney(entry.other ?? "0")) return null;
  const cents = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  };
  const format = (value: bigint) => {
    const absolute = value < 0n ? -value : value;
    return `${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
  };
  const round = (numerator: bigint, denominator: bigint) => (numerator + denominator / 2n) / denominator;
  const basic = cents(entry.salary);
  const gross = basic + cents(entry.food) + cents(entry.other ?? "0");
  const overtime = round(basic * BigInt(Math.round(summary.overtimeHours * 100)) *
    BigInt(entry.overtimeRatePercent ?? 150), 2_400_000n);
  const deduction = round(gross * BigInt(Math.round(summary.absenceDays * 100)), 3000n);
  return {
    overtimeMinutes: summary.overtimeHours * 60, deductionMinutes: summary.absenceDays * 480,
    overtime: format(overtime), deduction: format(deduction), net: format(gross + overtime - deduction),
    pending: 0, ready: basic > 0n,
  };
}
