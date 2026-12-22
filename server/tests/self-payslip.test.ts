import { readFileSync } from "node:fs";
import { jest, describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import type { Server } from "node:http";
import express from "express";
import type { PayrollEntry } from "../../shared/payroll";
import { monthDays } from "../payroll-engine";

jest.mock("../db", () => {
  const { Pool } = require("pg");
  const { drizzle } = require("drizzle-orm/node-postgres");
  const url = process.env.PAYROLL_TEST_DATABASE_URL;
  if (url && !/^postgresql:\/\/[^/]*127\.0\.0\.1:55439\/payroll_test$/.test(url)) {
    throw Error("Use the disposable payroll_test database.");
  }
  const pool = url ? new Pool({ connectionString: url }) : null;
  return { pool, db: pool ? drizzle(pool) : null };
});

import { pool } from "../db";
import { enforcePasswordChange, withRolePreview, type AuthenticatedUser } from "../auth";
import selfServiceRouter from "../self-service";
import payrollRouter from "../payroll";

const describeDb = process.env.PAYROLL_TEST_DATABASE_URL ? describe : describe.skip;

describeDb("self-service employee payslips security and isolation", () => {
  let server: Server;
  let origin = "";

  const makeEntry = (userId: number, month: string, salary: string, food: string, other = "0.00"): PayrollEntry => ({
    userId,
    salary,
    food,
    other,
    calculationVersion: 3,
    ruleSnapshot: { monthlyDays: 30, dailyBasicHours: 8, overtimeMultiplier: 1.5 },
    monthlySummary: { overtimeHours: 4, absenceDays: 1 },
    adjustments: [{
      id: `adj-${userId}`,
      type: "reward_overtime",
      amount: 2,
      unit: "hours",
      reason: "Internal HR audit note for colleague isolation check",
      actorId: 99,
      actorName: "HR Secret Reviewer",
      createdAt: "2026-11-30T10:00:00.000Z",
    }],
    days: monthDays(month).map((date) => ({
      date,
      minutes: 0,
      status: "rest" as const,
      source: "manual" as const,
      note: "",
    })),
  });

  const call = async (
    path: string,
    options: {
      actor?: number;
      permissions?: string;
      lang?: "ar" | "en";
      mustChangePassword?: boolean;
      previewRole?: boolean;
    } = {},
  ) => {
    const headers: Record<string, string> = {
      "Accept-Language": options.lang ?? "ar",
      "X-Actor": String(options.actor ?? 1),
      "X-Permissions": options.permissions ?? "",
    };
    if (options.mustChangePassword) headers["X-Must-Change-Password"] = "1";
    if (options.previewRole) headers["X-Preview-Role"] = "1";
    const response = await fetch(`${origin}${path}`, { headers });
    const text = await response.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, cache: response.headers.get("Cache-Control") };
  };

  beforeAll(async () => {
    await pool.query(`
      DROP TABLE IF EXISTS payroll_reviews, payroll_previews, payroll_months, employee_salaries, users CASCADE;
      CREATE TABLE users (
        id integer PRIMARY KEY,
        username text,
        display_name text,
        display_name_ar text,
        status text DEFAULT 'active',
        include_in_attendance boolean DEFAULT true,
        is_system_user boolean DEFAULT false,
        service_start_date date,
        created_at timestamp DEFAULT now()
      );
      INSERT INTO users (id, username, display_name, display_name_ar, status, include_in_attendance) VALUES
        (1, 'emp_one', 'Employee One', 'الموظف الأول', 'active', true),
        (2, 'emp_two', 'Colleague Two', 'الزميل الثاني', 'active', true),
        (3, 'emp_hidden', 'Hidden Employee', 'الموظف المخفي', 'active', false);
      ${readFileSync("migrations/0029_monthly_payroll.sql", "utf8")}
      ${readFileSync("migrations/0030_payroll_approval.sql", "utf8")}
      ${readFileSync("migrations/0031_employee_salaries.sql", "utf8")}
    `);

    const approvedEntries = [
      makeEntry(1, "2026-11", "4800.00", "300.00", "100.00"),
      makeEntry(2, "2026-11", "9600.00", "500.00", "250.00"),
      makeEntry(3, "2026-11", "3600.00", "200.00", "0.00"),
    ];
    const draftEntries = [
      makeEntry(1, "2026-12", "5000.00", "300.00", "0.00"),
    ];
    const singleEmployeeApproved = [
      makeEntry(1, "2026-10", "4500.00", "300.00", "0.00"),
    ];

    await pool.query(
      `INSERT INTO payroll_months (month, revision, status, entries, updated_by) VALUES
        ('2026-11', 2, 'approved', $1::jsonb, 1),
        ('2026-12', 1, 'draft', $2::jsonb, 1),
        ('2026-10', 3, 'approved', $3::jsonb, 1)`,
      [JSON.stringify(approvedEntries), JSON.stringify(draftEntries), JSON.stringify(singleEmployeeApproved)],
    );
    await pool.query(
      `INSERT INTO payroll_reviews (month, revision, action, actor_id, entries, totals, reason) VALUES
        ('2026-11', 1, 'save', 1, $1::jsonb, '{}'::jsonb, 'Initial save'),
        ('2026-11', 2, 'approve', 1, $1::jsonb, '{}'::jsonb, 'Approved')`,
      [JSON.stringify(approvedEntries)],
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const actor = Number(req.get("X-Actor") ?? "1");
      if (actor === 0) { next(); return; }
      const permissions = (req.get("X-Permissions") ?? "").split(",").filter(Boolean);
      const baseUser: AuthenticatedUser = {
        id: actor,
        username: `emp_${actor}`,
        display_name: `Employee ${actor}`,
        display_name_ar: `موظف ${actor}`,
        role_id: 2,
        role_name: "Employee",
        role_name_ar: "موظف",
        section_id: null,
        preferred_language: null,
        permissions,
        must_change_password: req.get("X-Must-Change-Password") === "1",
      };
      req.user = req.get("X-Preview-Role") === "1"
        ? withRolePreview(
          { ...baseUser, permissions: ["admin"] },
          2,
          { id: 2, name: "Employee", name_ar: "موظف", permissions: [] },
        )
        : baseUser;
      next();
    });
    app.use(enforcePasswordChange);
    app.use("/api/self", selfServiceRouter);
    app.use("/api/hr/payroll", payrollRouter);
    app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ message: err.message });
    });

    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });

  test("unauthenticated callers are rejected with 401", async () => {
    expect((await call("/api/self/payslips", { actor: 0 })).status).toBe(401);
    expect((await call("/api/self/payslips/2026-11", { actor: 0 })).status).toBe(401);
  });

  test("accounts requiring password change cannot access self payslips", async () => {
    const list = await call("/api/self/payslips", { actor: 1, mustChangePassword: true });
    expect(list.status).toBe(403);
    expect(list.data.code).toBe("PASSWORD_CHANGE_REQUIRED");
    const slip = await call("/api/self/payslips/2026-11", { actor: 1, mustChangePassword: true });
    expect(slip.status).toBe(403);
    expect(slip.data.code).toBe("PASSWORD_CHANGE_REQUIRED");
  });

  test("ordinary employee views only their own approved payslips without view_payroll or colleague leakage", async () => {
    const list = await call("/api/self/payslips", { actor: 1, permissions: "" });
    expect(list.status).toBe(200);
    expect(list.cache).toBe("private, no-store");
    expect(list.data.payslips.map((item: { month: string }) => item.month)).toEqual(["2026-11", "2026-10"]);
    expect(list.data.payslips[0]).toMatchObject({ month: "2026-11", revision: 2, status: "approved" });
    expect(JSON.stringify(list.data)).not.toContain("2026-12");
    expect(JSON.stringify(list.data)).not.toContain("Colleague Two");
    expect(JSON.stringify(list.data)).not.toContain("9600");

    const slip = await call("/api/self/payslips/2026-11", { actor: 1, permissions: "" });
    expect(slip.status).toBe(200);
    expect(slip.cache).toBe("private, no-store");
    expect(Object.keys(slip.data).sort()).toEqual(["employee", "entry", "month", "revision", "status", "totals"]);
    expect(slip.data.employee).toEqual({
      id: 1,
      nameAr: "الموظف الأول",
      nameEn: "Employee One",
      username: "emp_one",
    });
    expect(slip.data.entry.userId).toBe(1);
    expect(slip.data.entry.salary).toBe("4800.00");
    // Internal HR adjustment metadata is omitted while totals preserve approved reward calculation.
    expect(slip.data.entry.adjustments).toBeUndefined();
    expect(slip.data.totals.rewardOvertimeMinutes).toBe(120);
    expect(slip.data.totals.overtimeMinutes).toBe(360);
    const serialized = JSON.stringify(slip.data);
    expect(serialized).not.toContain("Colleague Two");
    expect(serialized).not.toContain("الزميل الثاني");
    expect(serialized).not.toContain("emp_two");
    expect(serialized).not.toContain("9600.00");
    expect(serialized).not.toContain("HR Secret Reviewer");
    expect(serialized).not.toContain("reviews");

    // Ordinary employee still has zero access to full payroll or HR payslip routes.
    for (const hrPath of [
      "/api/hr/payroll/2026-11",
      "/api/hr/payroll/2026-11/report",
      "/api/hr/payroll/2026-11/payslips/1",
      "/api/hr/payroll/2026-11/payslips/2",
      "/api/hr/payroll/2026-11/reviews/1/excel",
      "/api/hr/payroll/2026-11/excel",
    ]) {
      expect((await call(hrPath, { actor: 1, permissions: "manage_attendance" })).status).toBe(403);
    }
  });

  test("rejects employee ID substitution, revision selection, and unexpected subpaths in both languages", async () => {
    for (const lang of ["ar", "en"] as const) {
      for (const query of ["userId=2", "user_id=2", "employeeId=2", "revision=1", "reviewId=1", "previewId=abc"]) {
        const listRes = await call(`/api/self/payslips?${query}`, { actor: 1, lang });
        expect(listRes.status).toBe(400);
        expect(listRes.cache).toBe("private, no-store");
        if (lang === "en") expect(listRes.data.message).not.toMatch(/[\u0600-\u06ff]/);

        const slipRes = await call(`/api/self/payslips/2026-11?${query}`, { actor: 1, lang });
        expect(slipRes.status).toBe(400);
        expect(slipRes.cache).toBe("private, no-store");
        if (lang === "en") expect(slipRes.data.message).not.toMatch(/[\u0600-\u06ff]/);
      }

      for (const subpath of ["/api/self/payslips/2026-11/2", "/api/self/payslips/2026-11/reviews/1", "/api/self/payslips/2026-11/revisions/1"]) {
        const res = await call(subpath, { actor: 1, lang });
        expect(res.status).toBe(404);
        expect(res.cache).toBe("private, no-store");
        if (lang === "en") expect(res.data.message).not.toMatch(/[\u0600-\u06ff]/);
      }

      for (const badMonth of ["invalid", "2026-13", "2026-00"]) {
        const res = await call(`/api/self/payslips/${badMonth}`, { actor: 1, lang });
        expect(res.status).toBe(400);
        expect(res.cache).toBe("private, no-store");
        if (lang === "en") expect(res.data.message).not.toMatch(/[\u0600-\u06ff]/);
      }
    }
  });

  test("draft, unsaved, reopened, missing-entry, and hidden employees are rejected with 404", async () => {
    // Draft month is hidden from self-service.
    expect((await call("/api/self/payslips/2026-12", { actor: 1, lang: "en" })).status).toBe(404);
    // Unsaved month is 404.
    expect((await call("/api/self/payslips/2026-09", { actor: 1, lang: "en" })).status).toBe(404);
    // Employee 2 has no entry in approved 2026-10.
    expect((await call("/api/self/payslips/2026-10", { actor: 2, lang: "en" })).status).toBe(404);
    const emp2List = await call("/api/self/payslips", { actor: 2 });
    expect(emp2List.data.payslips.map((item: { month: string }) => item.month)).toEqual(["2026-11"]);

    // Hidden employee (include_in_attendance = false) sees nothing even in approved month.
    const hiddenList = await call("/api/self/payslips", { actor: 3 });
    expect(hiddenList.status).toBe(200);
    expect(hiddenList.data.payslips).toEqual([]);
    expect((await call("/api/self/payslips/2026-11", { actor: 3, lang: "en" })).status).toBe(404);

    // Reopening an approved month removes it from self-service immediately.
    await pool.query("UPDATE payroll_months SET status = 'draft', revision = 4 WHERE month = '2026-10'");
    try {
      expect((await call("/api/self/payslips/2026-10", { actor: 1 })).status).toBe(404);
      const afterReopen = await call("/api/self/payslips", { actor: 1 });
      expect(afterReopen.data.payslips.map((item: { month: string }) => item.month)).toEqual(["2026-11"]);
    } finally {
      await pool.query("UPDATE payroll_months SET status = 'approved', revision = 3 WHERE month = '2026-10'");
    }
  });

  test("admin previewing an ordinary role sees only own payslip and cannot access HR payroll", async () => {
    const own = await call("/api/self/payslips/2026-11", { actor: 1, previewRole: true });
    expect(own.status).toBe(200);
    expect(own.data.employee.id).toBe(1);
    expect((await call("/api/hr/payroll/2026-11", { actor: 1, previewRole: true })).status).toBe(403);
    expect((await call("/api/hr/payroll/2026-11/payslips/2", { actor: 1, previewRole: true })).status).toBe(403);
  });
});
