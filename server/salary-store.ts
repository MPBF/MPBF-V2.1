import { and, eq, or, sql } from "drizzle-orm";
import { employee_salaries, users } from "@shared/schema";
import type { SalaryProfile, SalaryRegister } from "@shared/payroll";
import { db } from "./db";

export function salaryProfile(row: typeof employee_salaries.$inferSelect): SalaryProfile {
  return { userId: row.user_id, salary: row.salary, food: row.food, other: row.other,
    revision: row.revision, updatedAt: row.updated_at.toISOString() };
}

export async function readSalaryRegister(): Promise<SalaryRegister> {
  // No financial values are added to ordinary user/HR endpoints.
  const rows = await db.select({
    id: users.id, nameAr: users.display_name_ar, nameEn: users.display_name,
    username: users.username, status: users.status, profile: employee_salaries,
  }).from(users).leftJoin(employee_salaries, eq(employee_salaries.user_id, users.id))
    .where(and(
      eq(users.is_system_user, false),
      eq(users.include_in_attendance, true),
      or(eq(users.status, "active"), sql`${employee_salaries.user_id} IS NOT NULL`),
    ))
    .orderBy(users.id);
  return { employees: rows.map(row => ({
    id: row.id, nameAr: row.nameAr, nameEn: row.nameEn, username: row.username,
    active: row.status === "active", profile: row.profile ? salaryProfile(row.profile) : null,
  })) };
}

export async function readSalaryDefaults(): Promise<Record<string, SalaryProfile>> {
  const rows = await db.select({ profile: employee_salaries }).from(employee_salaries)
    .innerJoin(users, eq(users.id, employee_salaries.user_id))
    .where(and(eq(users.status, "active"), eq(users.include_in_attendance, true), eq(users.is_system_user, false)));
  return Object.fromEntries(rows.map(({ profile }) => [profile.user_id, salaryProfile(profile)]));
}
