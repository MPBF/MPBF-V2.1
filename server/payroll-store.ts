import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import {
  payroll_months, payroll_reviews, users,
} from "@shared/schema";
import {
  findPayrollSalaryMismatches,
  type PayrollEntry,
  type PayrollMonth,
  type PayrollPayslip,
  type PayrollSavedReport,
  type SelfPayslipSummary,
} from "@shared/payroll";
import { db } from "./db";
import { reconciledPayrollEntries } from "./payroll-attendance";
import { loadReconciledAttendance } from "./hr-attendance-scope";
import { payrollConfigIssues, readPayrollRules, validPayrollRules } from "./payroll-rules";
import { calculatePayroll, monthDays, payrollError, payrollTotals } from "./payroll-engine";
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
    readPayrollRules(month),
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

function sanitizeSelfPayslipEntry(entry: PayrollEntry): PayrollEntry {
  const { adjustments: _internalAdjustments, ...employeeEntry } = entry;
  return employeeEntry;
}

/** List only approved months that contain a saved entry for the signed-in employee. */
export async function readOwnPayrollPayslips(userId: number): Promise<SelfPayslipSummary[]> {
  const [employee] = await db.select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.status, "active"), eq(users.include_in_attendance, true)))
    .limit(1);
  if (!employee) return [];
  const snapshots = await db.select({
    month: payroll_months.month,
    revision: payroll_months.revision,
    entries: payroll_months.entries,
  })
    .from(payroll_months)
    .where(and(eq(payroll_months.status, "approved"), gte(payroll_months.revision, 1)))
    .orderBy(desc(payroll_months.month));
  const summaries: SelfPayslipSummary[] = [];
  for (const snapshot of snapshots) {
    const ownEntry = snapshot.entries.find(item => item.userId === userId);
    if (!ownEntry) continue;
    const totals = calculatePayroll(ownEntry, snapshot.month);
    summaries.push({
      month: snapshot.month,
      revision: snapshot.revision,
      status: "approved",
      net: totals.net,
    });
  }
  return summaries;
}

/** Return one approved payslip strictly for the signed-in employee, never colleagues or drafts. */
export async function readOwnPayrollPayslip(userId: number, month: string): Promise<PayrollPayslip | null> {
  monthDays(month);
  const [[employee], [snapshot]] = await Promise.all([
    db.select({
      id: users.id,
      nameAr: users.display_name_ar,
      nameEn: users.display_name,
      username: users.username,
    })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.status, "active"), eq(users.include_in_attendance, true)))
      .limit(1),
    db.select({
      month: payroll_months.month,
      revision: payroll_months.revision,
      status: payroll_months.status,
      entries: payroll_months.entries,
    })
      .from(payroll_months)
      .where(and(
        eq(payroll_months.month, month),
        eq(payroll_months.status, "approved"),
        gte(payroll_months.revision, 1),
      ))
      .limit(1),
  ]);
  if (!employee || !snapshot) return null;
  const ownEntry = snapshot.entries.find(item => item.userId === userId);
  if (!ownEntry) return null;
  const totals = calculatePayroll(ownEntry, snapshot.month);
  return {
    month: snapshot.month,
    revision: snapshot.revision,
    status: "approved",
    employee,
    entry: sanitizeSelfPayslipEntry(ownEntry),
    totals,
  };
}
