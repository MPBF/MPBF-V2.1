import { readFileSync } from "node:fs";
import { jest, describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import type { Server } from "node:http";
import express from "express";
import type { PayrollEntry } from "../../shared/payroll";
import { safeNotificationLink } from "../../shared/internal-notifications";
import { monthDays } from "../payroll-engine";
import { buildPayrollApprovedNotification, formatArabicPayrollMonth } from "../payroll-notifications";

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
import payrollRouter from "../payroll";
import { createInternalNotificationsRouter } from "../notifications/internal";

describe("payroll approval notification formatting", () => {
  test("builds a safe Arabic notification pointing to /my-dashboard with no financial figures", () => {
    const label = formatArabicPayrollMonth("2026-11");
    expect(label).toContain("2026");

    const notice = buildPayrollApprovedNotification("2026-11");
    expect(notice.title).toContain(label);
    expect(notice.title.length).toBeLessThanOrEqual(160);
    expect(notice.body).toContain("2026-11");
    expect(notice.body).toContain("لوحة المستخدم");
    expect(notice.deepLink).toBe("/my-dashboard");
    expect(safeNotificationLink(notice.deepLink, ["view_notifications"])).toBe("/my-dashboard");
    expect(notice.title).not.toMatch(/SAR|ريال|صافي|بدل/i);
    expect(notice.body).not.toMatch(/SAR|ريال|صافي|بدل/i);
  });
});

const describeDb = process.env.PAYROLL_TEST_DATABASE_URL ? describe : describe.skip;

describeDb("payroll approval internal notifications", () => {
  let server: Server;
  let origin = "";

  const makeEntry = (userId: number, month: string, salary: string, food: string, other: string): PayrollEntry => ({
    userId,
    salary,
    food,
    other,
    calculationVersion: 3,
    ruleSnapshot: { monthlyDays: 30, dailyBasicHours: 8, overtimeMultiplier: 1.5 },
    monthlySummary: { overtimeHours: 6, absenceDays: 1 },
    days: monthDays(month).map((date) => ({
      date,
      minutes: 0,
      status: "rest" as const,
      source: "manual" as const,
      note: "Synthetic verified input",
    })),
  });

  const call = async (
    path: string,
    options: { method?: string; body?: unknown; actor?: number; permissions?: string } = {},
  ) => {
    const response = await fetch(`${origin}${path}`, {
      method: options.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        "Accept-Language": "ar",
        "X-Actor": String(options.actor ?? 100),
        "X-Permissions": options.permissions ?? "manage_payroll,approve_payroll,reopen_payroll,view_notifications",
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    const text = await response.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data };
  };

  beforeAll(async () => {
    await pool.query(`
      DROP TABLE IF EXISTS internal_notifications, internal_notification_batches,
        payroll_reviews, payroll_previews, payroll_months, employee_salaries,
        system_settings, users, roles CASCADE;
      CREATE TABLE roles (
        id integer PRIMARY KEY,
        name text NOT NULL,
        name_ar text,
        permissions jsonb NOT NULL DEFAULT '[]'::jsonb
      );
      INSERT INTO roles (id, name, name_ar, permissions) VALUES
        (1, 'Admin', 'مدير', '["admin","view_notifications"]'::jsonb),
        (2, 'Employee', 'موظف', '["view_user_dashboard","view_notifications"]'::jsonb),
        (3, 'WarehouseOnly', 'أمين مستودع', '["view_user_dashboard","view_notifications","view_finished_inventory"]'::jsonb),
        (4, 'NoNotif', 'بدون إشعارات', '["view_user_dashboard"]'::jsonb);

      CREATE TABLE users (
        id integer PRIMARY KEY,
        username text,
        display_name text,
        display_name_ar text,
        role_id integer REFERENCES roles(id),
        status text DEFAULT 'active',
        include_in_attendance boolean DEFAULT true,
        is_system_user boolean DEFAULT false,
        service_start_date date,
        created_at timestamp DEFAULT now()
      );
      INSERT INTO users (id, username, display_name, display_name_ar, role_id, status, include_in_attendance, is_system_user) VALUES
        (100, 'approver', 'Approver', 'معتمد المسير', 1, 'active', false, false),
        (1, 'emp_visible', 'Visible Employee', 'موظف مشمول ظاهر', 2, 'active', true, false),
        (2, 'emp_visible_2', 'Second Visible', 'موظف مشمول ثانٍ', 2, 'active', true, false),
        (3, 'emp_hidden', 'Hidden Employee', 'موظف مخفي', 2, 'active', false, false),
        (4, 'emp_not_in_payroll', 'Excluded Employee', 'موظف غير مشمول', 2, 'active', true, false),
        (5, 'emp_inactive', 'Inactive Employee', 'موظف غير نشط', 2, 'inactive', true, false),
        (6, 'emp_system', 'System Account', 'حساب نظام', 2, 'active', true, true),
        (7, 'emp_warehouse', 'Warehouse Keeper', 'أمين مستودع', 3, 'active', true, false),
        (8, 'emp_no_notif', 'No Notif Employee', 'موظف بلا إشعارات', 4, 'active', true, false);

      CREATE TABLE system_settings (setting_key text PRIMARY KEY, setting_value text);
      INSERT INTO system_settings VALUES
        ('overtime_factor', '1.50'),
        ('attendance_session_policy', '{"maxSessionMinutes":900,"basicWindowMinutes":480,"basicBreakMinutes":60,"dailyBasicHours":8,"geofenceEnabled":false,"centerLat":null,"centerLng":null,"radiusMeters":300}');

      ${readFileSync("migrations/0025_internal_notifications.sql", "utf8")}
      ${readFileSync("migrations/0029_monthly_payroll.sql", "utf8")}
      ${readFileSync("migrations/0030_payroll_approval.sql", "utf8")}
      ${readFileSync("migrations/0031_employee_salaries.sql", "utf8")}
    `);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const actor = Number(req.get("X-Actor") ?? "100");
      req.user = {
        id: actor,
        username: `user_${actor}`,
        display_name: `User ${actor}`,
        display_name_ar: `مستخدم ${actor}`,
        role_id: actor === 100 ? 1 : 2,
        role_name: actor === 100 ? "Admin" : "Employee",
        role_name_ar: actor === 100 ? "مدير" : "موظف",
        section_id: null,
        preferred_language: null,
        permissions: (req.get("X-Permissions") ?? "").split(",").filter(Boolean),
        must_change_password: false,
      };
      next();
    });
    app.use("/api/hr/payroll", payrollRouter);
    app.use("/api/notifications/internal", createInternalNotificationsRouter(pool as any));

    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });

  test("sends non-financial notifications only on approval to included attendance-visible eligible employees, never on draft save or reopen", async () => {
    const month = "2026-11";
    const sensitiveEntries: PayrollEntry[] = [
      makeEntry(1, month, "4789.25", "345.50", "123.75"),
      makeEntry(2, month, "6123.40", "411.10", "222.20"),
      makeEntry(3, month, "5555.55", "333.33", "111.11"), // hidden (include_in_attendance=false)
      makeEntry(5, month, "4444.44", "222.22", "101.01"), // inactive
      makeEntry(6, month, "3333.33", "111.11", "99.99"),  // system user
      makeEntry(7, month, "7777.77", "555.55", "88.88"),  // warehouse-only
      makeEntry(8, month, "8888.88", "666.66", "77.77"),  // no notification permission
    ];

    // Commit a saved draft via the real route for active visible employees.
    const visibleDraftEntries = sensitiveEntries.filter((e) => e.userId !== 3 && e.userId !== 5);
    const previewRes = await call(`/api/hr/payroll/${month}/preview`, {
      method: "POST",
      body: { revision: 0, kind: "manual", entries: visibleDraftEntries },
    });
    expect(previewRes.status).toBe(200);

    const commitRes = await call(`/api/hr/payroll/${month}/commit`, {
      method: "POST",
      body: { previewId: previewRes.data.id },
    });
    expect(commitRes.status).toBe(200);
    expect(commitRes.data.status).toBe("draft");

    // Inject hidden (#3) and later-inactive (#5) employees into stored entries
    // to verify approval never notifies hidden or inactive accounts.
    await pool.query(
      `UPDATE payroll_months SET entries = $1::jsonb WHERE month = $2`,
      [JSON.stringify(sensitiveEntries), month],
    );

    // Draft commit must NOT create any notifications.
    const afterDraft = await pool.query("SELECT * FROM internal_notifications");
    expect(afterDraft.rows).toHaveLength(0);

    // Unauthorized or stale-revision approval must NOT create any notifications.
    const forbiddenApprove = await call(`/api/hr/payroll/${month}/approve`, {
      method: "POST",
      body: { revision: 1 },
      permissions: "manage_payroll",
    });
    expect(forbiddenApprove.status).toBe(403);
    const staleApprove = await call(`/api/hr/payroll/${month}/approve`, {
      method: "POST",
      body: { revision: 0 },
    });
    expect(staleApprove.status).toBe(409);
    expect((await pool.query("SELECT * FROM internal_notifications")).rows).toHaveLength(0);

    // Concurrent approval race: only one succeeds, and only one notification batch is created.
    const [firstApprove, secondApprove] = await Promise.all([
      call(`/api/hr/payroll/${month}/approve`, { method: "POST", body: { revision: 1 } }),
      call(`/api/hr/payroll/${month}/approve`, { method: "POST", body: { revision: 1 } }),
    ]);
    expect([firstApprove.status, secondApprove.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const batches = await pool.query("SELECT * FROM internal_notification_batches");
    expect(batches.rows).toHaveLength(1);
    expect(batches.rows[0].created_by).toBe(100);
    expect(batches.rows[0].recipient_count).toBe(2);

    const notices = await pool.query("SELECT * FROM internal_notifications ORDER BY user_id ASC");
    // Only employees 1 and 2 are included, active, visible in attendance, non-system, non-warehouse-only, and notification-eligible.
    expect(notices.rows.map((r: { user_id: number }) => r.user_id)).toEqual([1, 2]);

    // Verify notification content and strict absence of any financial data across both tables.
    const allStoredText = JSON.stringify({ batches: batches.rows, notices: notices.rows });
    for (const forbiddenMoney of [
      "4789", "345.50", "123.75",
      "6123", "411.10", "222.20",
      "5555", "333.33", "111.11",
      "4444", "7777", "8888",
      "SAR", "ريال", "صافي",
    ]) {
      expect(allStoredText).not.toContain(forbiddenMoney);
    }

    for (const notice of notices.rows) {
      expect(notice.body).toContain(month);
      expect(notice.body).toContain("لوحة المستخدم");
      expect(notice.deep_link).toBe("/my-dashboard");
    }

    // Verify notified employee can read the notification via the internal notifications API.
    const inbox = await call("/api/notifications/internal", {
      actor: 1,
      permissions: "view_user_dashboard,view_notifications",
    });
    expect(inbox.status).toBe(200);
    expect(inbox.data.total).toBe(1);
    expect(inbox.data.rows[0].deep_link).toBe("/my-dashboard");
    expect(inbox.data.rows[0].body).toContain(month);

    // Reopening the approved month must NOT send any notification.
    const reopenRes = await call(`/api/hr/payroll/${month}/reopen`, {
      method: "POST",
      body: { revision: 2, reason: "مراجعة بدلات إضافية" },
    });
    expect(reopenRes.status).toBe(200);
    expect((await pool.query("SELECT * FROM internal_notification_batches")).rows).toHaveLength(1);
    expect((await pool.query("SELECT * FROM internal_notifications")).rows).toHaveLength(2);
  });
});
