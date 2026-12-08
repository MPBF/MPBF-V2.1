import { and, eq, or, sql } from "drizzle-orm";
import {
  company_profile, payroll_months, payroll_reviews, system_settings, users,
} from "@shared/schema";
import type { PayrollMonth, PayrollSavedReport } from "@shared/payroll";
import { db } from "./db";
import { monthDays, payrollError, payrollTotals } from "./payroll-engine";
import { readSalaryDefaults } from "./salary-store";

export async function payrollWorkbookBranding() {
  const [profiles, settings] = await Promise.all([
    db.select().from(company_profile).limit(1),
    db.select({ value: system_settings.setting_value }).from(system_settings)
      .where(eq(system_settings.setting_key, "company_logo_data_url")).limit(1),
  ]);
  const profile = profiles[0], setting = settings[0]?.value;
  return {
    nameAr: profile?.name_ar || profile?.name || "MPBF",
    nameEn: profile?.name || "Modern Plastic Bag Factory",
    logo: typeof setting === "string" && setting.trim() ? setting.trim() : profile?.logo_url || "",
  };
}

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
  const [[snapshot], salaryDefaults] = await Promise.all([
    db.select().from(payroll_months).where(eq(payroll_months.month, month)),
    readSalaryDefaults(),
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
  const reviews = await db.select().from(payroll_reviews).where(eq(payroll_reviews.month, month)).orderBy(payroll_reviews.revision);
  return { month, revision: snapshot?.revision ?? 0, status: snapshot?.status === "approved" ? "approved" : "draft",
    canReopen: false,
    reviews: reviews.map(review => ({ id: review.id, revision: review.revision, action: review.action,
      totals: Object.fromEntries(Object.entries(review.totals).filter(([id]) => allowed.has(Number(id)))),
      actorId: review.actor_id, reason: review.reason, createdAt: review.created_at.toISOString(),
      entries: review.entries.filter(entry => allowed.has(entry.userId)) })),
    employees: roster, salaryDefaults: Object.fromEntries(Object.entries(salaryDefaults).filter(([id]) => allowed.has(Number(id)))),
    entries, totals: payrollTotals(entries, month) };
}
