import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import {
  payroll_months, payroll_reviews, users,
} from "@shared/schema";
import {
  findPayrollSalaryMismatches,
  PAYROLL_REVIEW_ACTIONS,
  PAYROLL_REVIEWS_DEFAULT_LIMIT,
  PAYROLL_REVIEWS_MAX_LIMIT,
  PAYROLL_REVIEWS_MAX_OFFSET,
  type PayrollEntry,
  type PayrollMonth,
  type PayrollPayslip,
  type PayrollReview,
  type PayrollReviewAction,
  type PayrollReviewPage,
  type PayrollRuleSnapshot,
  type PayrollSavedReport,
  type SalaryProfile,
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

/** Paginated lightweight metadata for a month's immutable financial reviews; never loads entries/totals blobs. */
export async function readPayrollReviewsPage(
  month: string,
  options?: { limit?: number; offset?: number; action?: PayrollReviewAction },
): Promise<PayrollReviewPage> {
  monthDays(month);
  const limit = options?.limit ?? PAYROLL_REVIEWS_DEFAULT_LIMIT;
  const offset = options?.offset ?? 0;
  const action = options?.action;
  if (
    !Number.isInteger(limit) || limit < 1 || limit > PAYROLL_REVIEWS_MAX_LIMIT ||
    !Number.isInteger(offset) || offset < 0 || offset > PAYROLL_REVIEWS_MAX_OFFSET
  ) {
    payrollError("Invalid payroll review pagination.", 400);
  }
  if (action !== undefined && !PAYROLL_REVIEW_ACTIONS.includes(action)) {
    payrollError("Invalid payroll review action filter.", 400);
  }
  const whereClause = action
    ? and(eq(payroll_reviews.month, month), eq(payroll_reviews.action, action))
    : eq(payroll_reviews.month, month);
  const [[countRow], rows] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(payroll_reviews).where(whereClause),
    db.select({
      id: payroll_reviews.id,
      revision: payroll_reviews.revision,
      action: payroll_reviews.action,
      actor_id: payroll_reviews.actor_id,
      actor_name_ar: users.display_name_ar,
      actor_name_en: users.display_name,
      actor_username: users.username,
      reason: payroll_reviews.reason,
      created_at: payroll_reviews.created_at,
    })
      .from(payroll_reviews)
      .leftJoin(users, eq(payroll_reviews.actor_id, users.id))
      .where(whereClause)
      .orderBy(desc(payroll_reviews.revision))
      .limit(limit)
      .offset(offset),
  ]);
  const total = countRow?.count ?? 0;
  return {
    month,
    action: action ?? null,
    total,
    limit,
    offset,
    hasMore: offset + rows.length < total,
    reviews: rows.map(row => ({
      id: row.id,
      revision: row.revision,
      action: row.action,
      actorId: row.actor_id,
      actorNameAr: row.actor_name_ar ?? null,
      actorNameEn: row.actor_name_en ?? null,
      actorUsername: row.actor_username ?? null,
      reason: row.reason,
      createdAt: row.created_at.toISOString(),
    })),
  };
}

/** Load one immutable saved financial review on demand, respecting attendance visibility. */
export async function readPayrollReviewDetail(month: string, revision: number): Promise<PayrollReview> {
  monthDays(month);
  const [review] = await db.select({
    id: payroll_reviews.id,
    revision: payroll_reviews.revision,
    action: payroll_reviews.action,
    actor_id: payroll_reviews.actor_id,
    actor_name_ar: users.display_name_ar,
    actor_name_en: users.display_name,
    actor_username: users.username,
    reason: payroll_reviews.reason,
    entries: payroll_reviews.entries,
    totals: payroll_reviews.totals,
    created_at: payroll_reviews.created_at,
  })
    .from(payroll_reviews)
    .leftJoin(users, eq(payroll_reviews.actor_id, users.id))
    .where(and(eq(payroll_reviews.month, month), eq(payroll_reviews.revision, revision)));
  if (!review) payrollError("Saved payroll revision was not found for this month.", 404);
  const referencedIds = Array.from(new Set([
    ...review.entries.map(entry => entry.userId),
    ...Object.keys(review.totals).map(Number).filter(id => Number.isInteger(id) && id > 0),
  ]));
  const visibleUsers = referencedIds.length
    ? await db.select({ id: users.id }).from(users).where(and(
        eq(users.include_in_attendance, true),
        sql`${users.id} IN (${sql.join(referencedIds.map(id => sql`${id}`), sql`, `)})`,
      ))
    : [];
  const allowed = new Set(visibleUsers.map(user => user.id));
  return {
    id: review.id,
    revision: review.revision,
    action: review.action,
    actorId: review.actor_id,
    actorNameAr: review.actor_name_ar ?? null,
    actorNameEn: review.actor_name_en ?? null,
    actorUsername: review.actor_username ?? null,
    reason: review.reason,
    createdAt: review.created_at.toISOString(),
    entries: review.entries.filter(entry => allowed.has(entry.userId)),
    totals: Object.fromEntries(Object.entries(review.totals).filter(([id]) => allowed.has(Number(id)))),
  };
}

export async function readPayrollMonth(
  month: string,
  options?: { includeReviewCount?: boolean },
): Promise<PayrollMonth> {
  monthDays(month);
  const includeReviewCount = options?.includeReviewCount ?? true;
  const [[snapshot], salaryDefaults, ruleDefaults, reviewCountRows] = await Promise.all([
    db.select().from(payroll_months).where(eq(payroll_months.month, month)),
    readSalaryDefaults(),
    readPayrollRules(month),
    includeReviewCount
      ? db.select({ count: sql<number>`count(*)::int` }).from(payroll_reviews).where(eq(payroll_reviews.month, month))
      : Promise.resolve([{ count: 0 }]),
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
  return {
    month,
    revision: snapshot?.revision ?? 0,
    status: snapshot?.status === "approved" ? "approved" : "draft",
    canReopen: false,
    reviewCount: reviewCountRows[0]?.count ?? 0,
    employees: roster,
    ruleDefaults,
    configIssues: payrollConfigIssues(entries, snapshot?.status === "approved" || ruleDefaults.configured),
    salaryDefaults: visibleSalaryDefaults,
    salaryMismatches: findPayrollSalaryMismatches(entries, visibleSalaryDefaults),
    entries,
    totals: payrollTotals(entries, month),
  };
}

export async function actualPayrollMonth(
  month: string,
  previous: PayrollEntry[],
  context?: {
    salaryDefaults?: Record<string, SalaryProfile>;
    ruleDefaults?: PayrollRuleSnapshot & { configured: boolean };
  },
) {
  const dates = monthDays(month);
  const [salaryDefaults, ruleDefaults, attendance] = await Promise.all([
    context?.salaryDefaults
      ? Promise.resolve(context.salaryDefaults)
      : (async () => {
          const [allDefaults, visibleUsers] = await Promise.all([
            readSalaryDefaults(),
            db.select({ id: users.id }).from(users).where(eq(users.include_in_attendance, true)),
          ]);
          const allowed = new Set(visibleUsers.map(user => user.id));
          return Object.fromEntries(
            Object.entries(allDefaults).filter(([id]) => allowed.has(Number(id))),
          );
        })(),
    context?.ruleDefaults ? Promise.resolve(context.ruleDefaults) : readPayrollRules(month),
    loadReconciledAttendance({ from: dates[0], to: dates[dates.length - 1] }),
  ]);
  return reconciledPayrollEntries(month, attendance.employees, attendance.dailyRows, previous, salaryDefaults, ruleDefaults)
    .map(entry => ({ ...entry, ruleSnapshot: validPayrollRules(entry.ruleSnapshot) ? entry.ruleSnapshot : undefined }));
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
