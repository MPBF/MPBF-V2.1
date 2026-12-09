import { and, eq, or, sql } from "drizzle-orm";
import {
  payroll_months, payroll_reviews, users,
} from "@shared/schema";
import { findPayrollSalaryMismatches, type PayrollEntry, type PayrollMonth, type PayrollSavedReport } from "@shared/payroll";
import { db } from "./db";
import { reconciledPayrollEntries } from "./payroll-attendance";
import { loadReconciledAttendance } from "./hr-attendance-scope";
import { payrollConfigIssues, readPayrollRules, validPayrollRules } from "./payroll-rules";
import { monthDays, payrollError, payrollTotals } from "./payroll-engine";
import { readSalaryDefaults } from "./salary-store";

/** Historical money belongs to the review, never today's month or salary register. */
export async function readPayrollReview(month: string, revision: number): Promise<PayrollSavedReport> {
  monthDays(month);
  const [review] = await db.select().from(payroll_reviews).where(and(
    eq(payroll_reviews.month, month), eq(payroll_reviews.revision, revision),
  ));
  if (!review) payrollError("Saved payroll revision was not found for this month.", 404);
  const employees = review.entries.length ? await db.select({
    id: users.id, nameAr: users.display_name_ar, nameEn: users.display_name, username: users.username,
  }).from(users).where(and(eq(users.include_in_attendance, true),
    sql`${users.id} IN (${sql.join(review.entries.map(entry => sql`${entry.userId}`), sql`, `)})`)) : [];
  const allowed = new Set(employees.map(employee => employee.id));
  return { month: review.month, revision: review.revision,
    status: review.action === "approve" ? "approved" : "draft",
    entries: review.entries.filter(entry => allowed.has(entry.userId)),
    totals: Object.fromEntries(Object.entries(review.totals).filter(([id]) => allowed.has(Number(id)))), employees };
}

export async function readPayrollMonth(month: string): Promise<PayrollMonth> {
  monthDays(month);
  const [[snapshot], salaryDefaults, ruleDefaults] = await Promise.all([
    db.select().from(payroll_months).where(eq(payroll_months.month, month)),
    readSalaryDefaults(),
    readPayrollRules(),
  ]);
  const storedEntries = snapshot?.entries ?? [];
  const roster = await db.select({
    id: users.id, nameAr: users.display_name_ar, nameEn: users.display_name, username: users.username,
  }).from(users).where(and(eq(users.include_in_attendance, true), or(
    eq(users.status, "active"),
    // Saved historic employees remain visible even if they are now inactive.
    storedEntries.length ? sql`${users.id} IN (${sql.join(storedEntries.map(entry => sql`${entry.userId}`), sql`, `)})` : sql`false`,
  ))).orderBy(users.id);
  const visibleUsers = await db.select({ id: users.id }).from(users).where(eq(users.include_in_attendance, true));
  const allowed = new Set(visibleUsers.map(user => user.id));
  const entries = storedEntries.filter(entry => allowed.has(entry.userId));
  const visibleSalaryDefaults = Object.fromEntries(
    Object.entries(salaryDefaults).filter(([id]) => allowed.has(Number(id))),
  );
  const reviews = await db.select().from(payroll_reviews).where(eq(payroll_reviews.month, month)).orderBy(payroll_reviews.revision);
  return { month, revision: snapshot?.revision ?? 0, status: snapshot?.status === "approved" ? "approved" : "draft",
    canReopen: false,
    reviews: reviews.map(review => ({ id: review.id, revision: review.revision, action: review.action,
      totals: Object.fromEntries(Object.entries(review.totals).filter(([id]) => allowed.has(Number(id)))),
      actorId: review.actor_id, reason: review.reason, createdAt: review.created_at.toISOString(),
      entries: review.entries.filter(entry => allowed.has(entry.userId)) })),
    employees: roster, ruleDefaults, configIssues: payrollConfigIssues(entries, snapshot?.status === "approved" || ruleDefaults.configured),
    salaryDefaults: visibleSalaryDefaults,
    salaryMismatches: findPayrollSalaryMismatches(entries, visibleSalaryDefaults),
    entries, totals: payrollTotals(entries, month) };
}

export async function actualPayrollMonth(month: string, previous: PayrollEntry[]) {
  const dates = monthDays(month);
  const [roster, attendance] = await Promise.all([readPayrollMonth(month),
    loadReconciledAttendance({ from: dates[0], to: dates[dates.length - 1] })]);
  return reconciledPayrollEntries(month, attendance.employees, attendance.dailyRows, previous, roster.salaryDefaults ?? {},
    roster.ruleDefaults!).map(entry => ({ ...entry, ruleSnapshot: validPayrollRules(entry.ruleSnapshot) ? entry.ruleSnapshot : undefined }));
}
