import { eq } from "drizzle-orm";
import type { PayrollConfigIssue, PayrollEntry, PayrollRuleSnapshot } from "../shared/payroll";
import { officialHolidaysForMonth } from "../shared/official-holidays";
import { system_settings } from "../shared/schema";
import { db } from "./db";
import { readAttendancePolicy } from "./attendance-policy";
import { readApprovedOfficialHolidays } from "./official-holidays";
import { validRuleSnapshot } from "../shared/payroll-summary";

export async function readPayrollRules(month?: string): Promise<PayrollRuleSnapshot & { configured: boolean }> {
  const [policy, [factor], approvedHolidays] = await Promise.all([
    readAttendancePolicy(),
    db.select({ value: system_settings.setting_value }).from(system_settings).where(eq(system_settings.setting_key, "overtime_factor")),
    readApprovedOfficialHolidays(),
  ]);
  const overtimeMultiplier = Number(factor?.value ?? "");
  const frozenHolidays = month
    ? officialHolidaysForMonth(month, approvedHolidays.holidays)
    : approvedHolidays.holidays.map((item) => ({ ...item }));
  return {
    monthlyDays: 30,
    dailyBasicHours: policy.dailyBasicHours,
    overtimeMultiplier,
    weeklyRestDay: policy.weeklyRestDay,
    restDayOvertimeEnabled: policy.restDayOvertimeEnabled,
    officialHolidayPolicy: {
      holidayScope: approvedHolidays.holidayScope,
      workedRule: approvedHolidays.workedRule,
      approvedRevision: approvedHolidays.approvedRevision,
      approvedAt: approvedHolidays.approvedAt,
      holidays: frozenHolidays,
    },
    configured: policy.configured && Number.isFinite(overtimeMultiplier) && overtimeMultiplier >= 1.5 && overtimeMultiplier <= 3,
  };
}

export function validPayrollRules(rules: PayrollRuleSnapshot | undefined) {
  return validRuleSnapshot({ ruleSnapshot: rules } as PayrollEntry);
}

export function payrollConfigIssues(entries: PayrollEntry[], configured = true): PayrollConfigIssue[] {
  const issues: PayrollConfigIssue[] = [];
  if (!configured) issues.push({ code: "missing_factory_policy",
    messageAr: "أكمل واعتمد ثوابت الحضور والإضافي في إعدادات المصنع قبل الاعتماد (علاوة الأساسي لا تقل عن 50%).",
    messageEn: "Configure factory attendance and overtime rules before approval (basic wage premium must be at least 50%)." });
  for (const entry of entries) {
    if (Number(entry.salary) <= 0) issues.push({ code: "missing_salary", userId: entry.userId,
      messageAr: "الراتب الأساسي الموجب مفقود.", messageEn: "A positive basic salary is missing." });
    if (entry.calculationVersion === 3 && !validPayrollRules(entry.ruleSnapshot)) issues.push({
      code: "invalid_overtime_rule", userId: entry.userId, messageAr: "لقطة ثوابت حساب المادة 107 غير مكتملة.",
      messageEn: "The Article 107 calculation rules snapshot is incomplete." });
  }
  return issues;
}
