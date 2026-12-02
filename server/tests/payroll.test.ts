import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { jest, describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import type { Server } from "node:http";
import express from "express";
import ExcelJS from "exceljs";
import type { PayrollEntry } from "../../shared/payroll";
import { calculatePayroll, markManualChanges, mergeAttendance, monthDays, validateEntries } from "../payroll-engine";
import { attendancePayroll, verifiedMinutes, type PayEvent, type PaySession } from "../payroll-attendance";
import { createPayrollTemplate, parsePayrollWorkbook, validateWorkbookArchive } from "../payroll-excel";

jest.mock("../db", () => {
  const { Pool } = require("pg");
  const { drizzle } = require("drizzle-orm/node-postgres");
  // This suite must never connect to an application database.
  const url = process.env.PAYROLL_TEST_DATABASE_URL;
  if (url && !/^postgresql:\/\/[^/]*127\.0\.0\.1:55439\/payroll_test$/.test(url)) throw Error("Use the disposable payroll_test database.");
  const pool = url ? new Pool({ connectionString: url }) : null;
  return { pool, db: pool ? drizzle(pool) : null };
});
import { pool } from "../db";
import router from "../payroll";
import salariesRouter from "../salaries";

const month = "2026-11";
const day = (date: string, minutes: number, status: PayrollEntry["days"][number]["status"] = "worked"): PayrollEntry["days"][number] => ({
  date, minutes, status, source: "manual" as const, note: "Synthetic verified input",
});
const entry = (days: PayrollEntry["days"] = [day(`${month}-01`, 600), day(`${month}-02`, 360)]): PayrollEntry => ({
  userId: 1, salary: "2400.00", food: "200.00", days,
});
const fullEntry = (): PayrollEntry => entry(monthDays(month).map(date => day(date, 0, "rest")));
const at = (day: string, time: string) => new Date(`${day}T${time}:00+03:00`);
const timeline = (id: number, date: string, start: string, endDate: string, end: string): PayEvent[] => [
  { id: id * 10, userId: 1, sessionId: id, action: "check_in", at: at(date, start) },
  { id: id * 10 + 1, userId: 1, sessionId: id, action: "check_out", at: at(endDate, end) },
];

describe("daily payroll rules", () => {
  test("other monthly allowance increases net without changing overtime or deductions; old entries mean zero", () => {
    const old = calculatePayroll(entry(), month);
    const next = calculatePayroll({ ...entry(), other: "125.25" }, month);
    expect(next).toEqual({ ...old, net: "2735.25" });
    expect(calculatePayroll({ ...entry(), other: "0.00" }, month)).toEqual(old);
    expect(() => validateEntries(month, [{ ...entry(), other: "-1.00" }], new Set([1]))).toThrow();
    expect(() => validateEntries(month, [{ ...entry(), other: "12.345" }], new Set([1]))).toThrow();
  });
  test("10h and 6h give overtime30 and deduction20, never monthly netting", () => {
    const result = calculatePayroll(entry(), month);
    expect(result).toMatchObject({ overtime: "30.00", deduction: "20.00", net: "2610.00", pending: 28, ready: false });
  });
  test("whole-day absence costs80, food stays200, pending never becomes absence", () => {
    const value = fullEntry(); value.days[0] = day(`${month}-01`, 0, "absent");
    expect(calculatePayroll(value, month)).toMatchObject({ deduction: "80.00", net: "2520.00", ready: true });
    value.days[1] = { ...day(`${month}-02`, 0, "pending"), minutes: null };
    expect(calculatePayroll(value, month)).toMatchObject({ deduction: "80.00", ready: false, pending: 1 });
  });
  test("exact rational cents and full precision money", () => {
    const value = fullEntry(); value.salary = "2400.01"; value.days[0] = day(`${month}-01`, 481);
    expect(calculatePayroll(value, month).overtime).toBe("0.25");
  });
  test("paid leave/rest do not deduct, unpaid leave does", () => {
    const value = entry([day(`${month}-01`, 0, "paid_leave"), day(`${month}-02`, 0, "rest"), day(`${month}-03`, 0, "unpaid_leave")]);
    expect(calculatePayroll(value, month).deduction).toBe("80.00");
  });
  test("reject duplicate employees, dates, invalid money and hours/status mismatches", () => {
    const allowed = new Set([1]);
    expect(() => validateEntries(month, [entry(), entry()], allowed)).toThrow(/Duplicate employee/);
    expect(() => validateEntries(month, [entry([day(`${month}-01`, 480), day(`${month}-01`, 480)])], allowed)).toThrow(/Duplicate employee\/date/);
    expect(() => validateEntries(month, [entry([day("2026-12-01", 480)])], allowed)).toThrow(/out-of-month/);
    expect(() => validateEntries(month, [{ ...entry(), salary: "1e9" }], allowed)).toThrow();
    expect(() => validateEntries(month, [entry([day(`${month}-01`, 12, "rest")])], allowed)).toThrow();
    expect(() => validateEntries(month, [{ ...entry(), userId: 99 }], allowed)).toThrow(/Unknown employee/);
  });
  test("attendance cannot overwrite manual values without explicit replacement", () => {
    const before = entry();
    const actual = entry([{ ...day(`${month}-01`, 480), source: "attendance" }]);
    expect(mergeAttendance([before], [actual], false)[0].days[0].minutes).toBe(600);
    expect(mergeAttendance([before], [actual], true)[0].days[0].minutes).toBe(480);
  });
  test("manual overrides require a note and cannot forge source or unscheduled status", () => {
    const edited = entry([{ ...day(`${month}-01`, 480), note: "", source: "attendance" }]);
    expect(() => markManualChanges([], [edited])).toThrow(/note/);
    edited.days[0].note = "Reviewed"; edited.days[0].scheduled = false;
    markManualChanges([], [edited]);
    expect(edited.days[0]).toMatchObject({ source: "manual", scheduled: true });
  });
  test("editing unscheduled attendance notes preserves trusted shortfall exemption", () => {
    const before = fullEntry();
    before.days[0] = { ...day(`${month}-01`, 120), source: "attendance", scheduled: false };
    const after = structuredClone(before);
    after.days[0].note = "Reviewed note only";
    after.days[0].source = "manual";
    markManualChanges([before], [after]);
    expect(after.days[0].scheduled).toBe(false);
    expect(calculatePayroll(after, month)).toEqual(calculatePayroll(before, month));
  });
});

describe("actual attendance extraction", () => {
  const employee = [{ id: 1, serviceStart: "2026-01-01", createdAt: null }];
  const assignment = [{ userId: 1, start: "08:00", end: "16:00", assignedAt: at("2026-01-01", "00:00"), unassignedAt: null, grace: 0 }];
  const now = at("2026-12-02", "12:00");
  const build = (sessions: PaySession[], events: PayEvent[]) => attendancePayroll(month, employee, assignment, sessions, events, [], [], now)[0];
  test("overnight shift is wholly in its start month", () => {
    const events = timeline(1, "2026-11-30", "19:00", "2026-12-01", "03:00");
    const result = build([{ id: 1, userId: 1, date: "2026-11-30", checkIn: events[0].at, checkOut: events[1].at, windowEnd: events[1].at }], events);
    expect(result.days[29]).toMatchObject({ date: "2026-11-30", minutes: 480, status: "worked" });
  });
  test("two sessions in one day share one8-hour threshold", () => {
    const first = timeline(1, "2026-11-01", "07:00", "2026-11-01", "12:00");
    const second = timeline(2, "2026-11-01", "13:00", "2026-11-01", "18:00");
    const sessions = [first, second].map((events, i) => ({ id: i + 1, userId: 1, date: "2026-11-01", checkIn: events[0].at, checkOut: events[1].at, windowEnd: events[1].at }));
    const result = build(sessions, [...first, ...second]);
    expect(result.days[0].minutes).toBe(600);
    expect(calculatePayroll({ ...result, salary: "2400.00" }, month).overtime).toBe("30.00");
  });
  test("breaks subtract verified intervals; duplicate actions remain unknown", () => {
    const events = timeline(1, "2026-11-01", "08:00", "2026-11-01", "17:00");
    events.push({ id: 12, userId: 1, sessionId: 1, action: "break_start", at: at("2026-11-01", "12:00") },
      { id: 13, userId: 1, sessionId: 1, action: "break_end", at: at("2026-11-01", "13:00") });
    expect(verifiedMinutes(events, now)?.minutes).toBe(480);
    expect(verifiedMinutes([...events, { ...events[0], id: 90 }], now)).toBeNull();
  });
  test("open, overlapping and inconsistent sessions stay pending, not zero", () => {
    const events = timeline(1, "2026-11-01", "08:00", "2026-11-01", "16:00");
    const session = { id: 1, userId: 1, date: "2026-11-01", checkIn: events[0].at, checkOut: null, windowEnd: events[1].at };
    expect(build([session], events).days[0]).toMatchObject({ status: "pending", minutes: null });
    expect(build([{ ...session, checkOut: at("2026-11-01", "18:00") }], events).days[0].status).toBe("pending");
    const other = timeline(2, "2026-11-01", "15:00", "2026-11-01", "19:00");
    expect(build([{ ...session, checkOut: events[1].at }, { ...session, id: 2, checkIn: other[0].at, checkOut: other[1].at }], [...events, ...other]).days[0].status).toBe("pending");
  });
  test("leave, no assignment, pre-employment and future dates are not absence", () => {
    const rows = attendancePayroll(month, [{ ...employee[0], serviceStart: "2026-11-05" }],
      [{ ...assignment[0], assignedAt: at("2026-11-06", "00:00") }], [], [],
      [{ userId: 1, start: "2026-11-07", end: "2026-11-07" }], [], at("2026-11-10", "10:00"))[0].days;
    expect(rows[0].status).toBe("rest");
    expect(rows[4].status).toBe("rest");
    expect(rows[5].status).toBe("absent");
    expect(rows[6].status).toBe("pending");
    expect(rows[9].status).toBe("pending");
    expect(rows[10].status).toBe("pending");
  });
  test("legacy overnight check-in anchors cross-month checkout correctly", () => {
    const events = timeline(1, "2026-11-30", "19:00", "2026-12-01", "03:00").map(event => ({ ...event, sessionId: null }));
    expect(build([], events).days[29].minutes).toBe(480);
  });
});

describe("Excel template and parser", () => {
  const people = [{ id: 1, nameAr: "اختبار", nameEn: "Synthetic", username: "synthetic" }];
  test("other allowances round-trip and legacy four-column files preserve existing allowances", async () => {
    const value = { ...fullEntry(), other: "125.25" };
    value.days[0] = { ...day(`${month}-01`, 120), scheduled: false };
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await createPayrollTemplate(month, people, [value]) as never);
    expect(book.getWorksheet("Employees")!.getCell("E1").value).toBe("OtherAllowance");
    let imported = await parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1]), [value]);
    expect(imported[0].other).toBe("125.25");
    expect(calculatePayroll(imported[0], month)).toEqual(calculatePayroll(value, month));
    book.getWorksheet("Employees")!.spliceColumns(5, 1);
    book.getWorksheet("Employees")!.getCell("D2").value = "300.00";
    imported = await parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1]), [value]);
    expect(imported[0].other).toBe("125.25");
    expect(calculatePayroll(imported[0], month)).toMatchObject({ deduction: "0.00", net: "2825.25" });
    const legacy = fullEntry();
    imported = await parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1]), [legacy], {
      "1": { userId: 1, salary: "9999.00", food: "999.00", other: "500.00", revision: 1, updatedAt: new Date().toISOString() },
    });
    expect(imported[0].other).toBe("0.00"); // Old saved payroll never borrows live defaults.
  });
  test("generated template round-trips exact financial text and daily minutes", async () => {
    const value = fullEntry(); value.days[0] = day(`${month}-01`, 600);
    const buffer = await createPayrollTemplate(month, people, [value]);
    const imported = await parsePayrollWorkbook(buffer, month, new Set([1]), []);
    expect(imported[0]).toMatchObject({ salary: "2400.00", food: "200.00" });
    expect(imported[0].days[0]).toMatchObject({ minutes: 600, source: "import" });
  });
  test("unchanged unscheduled work round-trips without inventing deductions", async () => {
    const original = fullEntry();
    original.days[0] = { ...day(`${month}-01`, 120), source: "attendance", scheduled: false };
    const buffer = await createPayrollTemplate(month, people, [original]);
    const imported = await parsePayrollWorkbook(buffer, month, new Set([1]), [original]);
    expect(imported[0].days[0].scheduled).toBe(false);
    expect(calculatePayroll(imported[0], month)).toEqual(calculatePayroll(original, month));
    expect(calculatePayroll(imported[0], month).deduction).toBe("0.00");
  });
  test("allowance-only and salary-only Excel changes preserve unscheduled-day semantics", async () => {
    const original = fullEntry();
    original.days[0] = { ...day(`${month}-01`, 120), source: "attendance", scheduled: false };
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await createPayrollTemplate(month, people, [original]) as never);
    book.getWorksheet("Employees")!.getCell("D2").value = "300.00";
    let imported = await parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1]), [original]);
    expect(calculatePayroll(imported[0], month)).toMatchObject({ net: "2700.00", deduction: "0.00" });
    book.getWorksheet("Employees")!.getCell("C2").value = "3000.00";
    imported = await parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1]), [original]);
    expect(calculatePayroll(imported[0], month)).toMatchObject({ net: "3300.00", deduction: "0.00" });
    expect(imported[0].days[0].scheduled).toBe(false);
  });
  test("duplicate rows and formula cells fail before persistence", async () => {
    const buffer = await createPayrollTemplate(month, people, [fullEntry()]);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(buffer as never);
    book.getWorksheet("Days")!.addRow([1, `${month}-01`, "08:00", "worked", "Duplicate"]);
    await expect(parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1]), [])).rejects.toThrow(/Duplicate/);
    book.getWorksheet("Employees")!.getCell("C2").value = { formula: "1+1", result: 2 };
    await expect(parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1]), [])).rejects.toThrow(/Formulas/);
  });
  test("invalid small archives and expanded size are bounded", () => {
    expect(() => validateWorkbookArchive(Buffer.alloc(2))).toThrow(/XLSX/);
  });
});

const describeDatabase = process.env.PAYROLL_TEST_DATABASE_URL ? describe : describe.skip;
describeDatabase("real routes with disposable PostgreSQL", () => {
  let server: Server, origin: string;
  const request = async (path: string, method = "GET", body?: unknown, permissions = "manage_payroll", actor = 1) => {
    const response = await fetch(`${origin}/2026-11${path}`, {
      method, headers: { "Content-Type": "application/json", "Accept-Language": "en", "X-Permissions": permissions, "X-Actor": String(actor) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  };
  const salaryRequest = async (path = "", body?: unknown, permissions = "manage_payroll", actor = 1) => {
    const response = await fetch(`${origin}/salaries${path}`, {
      method: body === undefined ? "GET" : "PUT",
      headers: { "Content-Type": "application/json", "Accept-Language": "en", "X-Permissions": permissions, "X-Actor": String(actor) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json(), cache: response.headers.get("Cache-Control") };
  };
  beforeAll(async () => {
    await pool.query(`CREATE TABLE users (id integer PRIMARY KEY, username text, display_name text, display_name_ar text,
      status text DEFAULT 'active', include_in_attendance boolean DEFAULT true, is_system_user boolean DEFAULT false, service_start_date date, created_at timestamp DEFAULT now());
      INSERT INTO users (id,username,service_start_date) VALUES (1,'synthetic1','2026-01-01'),(2,'synthetic2','2026-01-01');
      CREATE TABLE shift_definitions (id text PRIMARY KEY,start_time text,end_time text,late_checkout_minutes integer);
      CREATE TABLE user_shift_assignments (id serial,user_id integer,shift_id text,assigned_at timestamptz,unassigned_at timestamptz);
      CREATE TABLE attendance_sessions (id integer,user_id integer,shift_date date,check_in_at timestamptz,check_out_at timestamptz,window_end_at timestamptz);
      CREATE TABLE attendance_events (id integer,user_id integer,session_id integer,action text,occurred_at timestamptz);
      CREATE TABLE administrative_requests (user_id integer,type text,status text,leave_start_date date,leave_end_date date);
      ${readFileSync("migrations/0029_monthly_payroll.sql", "utf8")}
      ${readFileSync("migrations/0030_payroll_approval.sql", "utf8")}
      ${readFileSync("migrations/0031_employee_salaries.sql", "utf8")}`);
    const app = express(); app.use(express.json({ limit: "10mb" }));
    app.use((req, _res, next) => {
      if (req.get("X-Actor") === "0") { next(); return; }
      req.user = { id: Number(req.get("X-Actor") || 1), permissions: (req.get("X-Permissions") || "").split(",") } as typeof req.user;
      next();
    });
    app.use("/salaries", salariesRouter);
    app.use(router);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { if (server) await new Promise<void>(resolve => server.close(() => resolve())); await pool.end(); });
  test("attendance-only is denied; view-only cannot write or upload", async () => {
    expect((await request("", "GET", undefined, "manage_attendance")).status).toBe(403);
    expect((await request("", "GET", undefined, "view_payroll")).status).toBe(200);
    expect((await request("/preview", "POST", { revision: 0, kind: "manual", entries: [] }, "view_payroll")).status).toBe(403);
    expect((await request("/import-preview", "POST", {}, "view_payroll")).status).toBe(403);
    expect((await request("/commit", "POST", {}, "manage_hr")).status).toBe(403);
  });
  test("report rejects an unsaved month and enforces financial permissions", async () => {
    for (const grant of ["manage_attendance", "manage_hr", "", "reopen_payroll"]) {
      expect((await request("/payslips/1", "GET", undefined, grant)).status).toBe(403);
    }
    expect((await request("/report", "GET", undefined, "manage_attendance")).status).toBe(403);
    expect((await request("/report", "GET", undefined, "manage_hr")).status).toBe(403);
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      expect((await request("/report", "GET", undefined, grant)).status).toBe(409);
      expect((await request("/payslips/1", "GET", undefined, grant)).status).toBe(409);
    }
  });
  test("preview does not save; explicit commit persists and reloads server totals", async () => {
    const value = fullEntry(); value.days[0] = day(`${month}-01`, 600); value.days[1] = day(`${month}-02`, 360);
    const preview = await request("/preview", "POST", { revision: 0, kind: "manual", entries: [value] });
    expect(preview.status).toBe(200);
    expect(preview.data.totals["1"].net).toBe("2610.00");
    expect((await request("")).data.entries).toHaveLength(0);
    expect((await request("/commit", "POST", { previewId: preview.data.id }, "manage_payroll", 2)).status).toBe(404);
    const committed = await request("/commit", "POST", { previewId: preview.data.id });
    expect(committed.data.revision).toBe(1);
    const reloaded = await request("");
    expect(reloaded.data.entries[0].days[0].minutes).toBe(600);
    expect(reloaded.data.totals["1"].net).toBe("2610.00");
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      const report = await request("/report", "GET", undefined, grant);
      expect(report.status).toBe(200);
      expect(report.data).toEqual({ ...reloaded.data, canReopen: grant === "admin" });
    }
    const unsaved = await request("/preview", "POST", { revision: 1, kind: "manual", entries: [{ ...value, salary: "9000.00" }] });
    expect(unsaved.status).toBe(200);
    expect((await request("/report")).data.entries[0].salary).toBe("2400.00");
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      const slip = await request("/payslips/1", "GET", undefined, grant);
      expect(slip.status).toBe(200);
      expect(Object.keys(slip.data).sort()).toEqual(["month", "revision", "status", "employee", "entry", "totals"].sort());
      expect(slip.data).toMatchObject({ month, revision: 1, status: "draft", employee: { id: 1 },
        entry: { userId: 1, salary: "2400.00" }, totals: { net: "2610.00" } });
      expect(JSON.stringify(slip.data)).not.toContain("synthetic2");
    }
    expect((await request("/payslips/2")).status).toBe(404);
    expect((await request("/payslips/999")).status).toBe(404);
    for (const userId of ["0", "-1", "1.5", "abc"]) {
      expect((await request(`/payslips/${userId}`)).status).toBe(400);
    }
    const otherMonth = await fetch(`${origin}/invalid/payslips/1`, { headers: { "X-Permissions": "view_payroll" } });
    expect(otherMonth.status).toBe(400);
    // Recover lost response even after expiry; one commit only.
    await pool.query("UPDATE payroll_previews SET expires_at=now()-interval '1 hour' WHERE id=$1", [preview.data.id]);
    expect((await request("/commit", "POST", { previewId: preview.data.id })).data.revision).toBe(1);
  });
  test("stale concurrent previews cannot overwrite; retries do not roll back newer edits", async () => {
    const first = await request("/preview", "POST", { revision: 1, kind: "manual", entries: [{ ...fullEntry(), food: "300.00" }] });
    const second = await request("/preview", "POST", { revision: 1, kind: "manual", entries: [{ ...fullEntry(), food: "400.00" }] });
    expect((await request("/commit", "POST", { previewId: first.data.id })).status).toBe(200);
    expect((await request("/commit", "POST", { previewId: second.data.id })).status).toBe(409);
    const third = await request("/preview", "POST", { revision: 2, kind: "manual", entries: [{ ...fullEntry(), food: "500.00" }] });
    await request("/commit", "POST", { previewId: third.data.id });
    const retried = await request("/commit", "POST", { previewId: first.data.id });
    expect(retried.data.revision).toBe(3);
    expect(retried.data.entries[0].food).toBe("500.00");
    expect((await request("/preview", "POST", { revision: 1, kind: "manual", entries: [] })).status).toBe(409);
  });
  test("malformed import leaves current snapshot unchanged", async () => {
    const form = new FormData(); form.append("file", new Blob(["not an Excel archive"]), "monthly.xlsx"); form.append("revision", "3");
    const response = await fetch(`${origin}/2026-11/import-preview`, { method: "POST", headers: { "X-Permissions": "manage_payroll", "X-Actor": "1", "Accept-Language": "en" }, body: form });
    expect(response.status).toBe(400);
    expect((await request("")).data.revision).toBe(3);
  });
  test("real attendance retrieval, template download and Excel commit preserve original attendance", async () => {
    await pool.query(`INSERT INTO shift_definitions VALUES ('synthetic','08:00','16:00',0);
      INSERT INTO user_shift_assignments(user_id,shift_id,assigned_at) VALUES (1,'synthetic','2026-01-01T00:00:00+03:00');
      INSERT INTO attendance_sessions VALUES(1,1,'2026-11-01','2026-11-01T08:00:00+03:00','2026-11-01T18:00:00+03:00','2026-11-01T16:00:00+03:00');
      INSERT INTO attendance_events VALUES(1,1,1,'check_in','2026-11-01T08:00:00+03:00'),(2,1,1,'check_out','2026-11-01T18:00:00+03:00');`);
    const before = await pool.query("SELECT * FROM attendance_events ORDER BY id");
    const preview = await request("/preview", "POST", { revision: 3, kind: "attendance", replaceManual: true });
    expect(preview.status).toBe(200);
    expect(preview.data.entries.find((e: PayrollEntry) => e.userId === 1).days[0]).toMatchObject({ minutes: 600, source: "attendance" });
    expect(preview.data.entries.find((e: PayrollEntry) => e.userId === 2).days[0].status).toBe("rest");
    const fileResponse = await fetch(`${origin}/2026-11/template`, { headers: { "X-Permissions": "view_payroll" } });
    expect(fileResponse.status).toBe(200);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(await fileResponse.arrayBuffer()) as never);
    book.getWorksheet("Employees")!.getCell("D2").value = "600.00";
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(await book.xlsx.writeBuffer())]), "payroll.xlsx");
    form.append("revision", "3");
    const imported = await fetch(`${origin}/2026-11/import-preview`, {
      method: "POST", headers: { "X-Permissions": "manage_payroll", "X-Actor": "1", "Accept-Language": "en" }, body: form,
    });
    expect(imported.status).toBe(200);
    const candidate = await imported.json() as { id: string };
    expect((await request("")).data.entries[0].food).toBe("500.00");
    expect((await request("/commit", "POST", { previewId: candidate.id })).data.entries[0].food).toBe("600.00");
    expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(before.rows);
  });
  const saveEntries = async (entries: PayrollEntry[]) => {
    const current = (await request("")).data;
    const preview = await request("/preview", "POST", { revision: current.revision, kind: "manual", entries });
    expect(preview.status).toBe(200);
    const saved = await request("/commit", "POST", { previewId: preview.data.id });
    expect(saved.status).toBe(200);
    return { saved: saved.data, preview: preview.data };
  };
  test("approval rejects an empty, pending, missing-day or missing-salary payroll without changing amounts", async () => {
    for (const entries of [[], [entry()], [{ ...fullEntry(), salary: "0" }],
      [entry([{ ...day(`${month}-01`, 0, "pending"), minutes: null }])]]) {
      const { saved } = await saveEntries(entries);
      const approval = await request("/approve", "POST", { revision: saved.revision });
      expect(approval.status).toBe(409);
      expect(approval.data.message).toMatch(/incomplete/);
      const current = (await request("")).data;
      expect(current.entries).toEqual(saved.entries);
      expect(current.revision).toBe(saved.revision);
      expect(current.status).toBe("draft");
    }
  });
  test("simultaneous approvals lock once; every write path is blocked, but lost-save recovery still works", async () => {
    const attendance = (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows;
    const sessions = (await pool.query("SELECT * FROM attendance_sessions ORDER BY id")).rows;
    const { saved, preview } = await saveEntries([fullEntry()]);
    expect((await request("/approve", "POST", { revision: saved.revision }, "view_payroll")).status).toBe(403);
    expect((await request("/approve", "POST", { revision: saved.revision }, "manage_attendance")).status).toBe(403);
    const stalePreview = await request("/preview", "POST", { revision: saved.revision, kind: "manual", entries: [{ ...fullEntry(), food: "999" }] });
    const results = await Promise.all([1, 2].map(actor => request("/approve", "POST", { revision: saved.revision }, "manage_payroll", actor)));
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const locked = (await request("")).data;
    expect(locked.status).toBe("approved");
    expect((await request("/payslips/1", "GET", undefined, "view_payroll")).data).toMatchObject({
      status: "approved", revision: locked.revision, entry: saved.entries[0], totals: saved.totals["1"],
    });
    expect(locked.revision).toBe(saved.revision + 1);
    expect(locked.entries).toEqual(saved.entries);
    expect(locked.totals).toEqual(saved.totals);
    expect(locked.reviews.filter((review: { action: string }) => review.action === "approve")).toHaveLength(1);
    expect(locked.reviews.at(-1)).toMatchObject({ entries: saved.entries, totals: saved.totals, action: "approve", revision: locked.revision });
    for (const kind of ["manual", "attendance"]) {
      expect((await request("/preview", "POST", { revision: locked.revision, kind, entries: [fullEntry()], replaceManual: true })).status).toBe(409);
    }
    const workbook = await createPayrollTemplate(month, [], [fullEntry()]);
    const form = new FormData(); form.append("file", new Blob([new Uint8Array(workbook)]), "locked.xlsx"); form.append("revision", String(locked.revision));
    const imported = await fetch(`${origin}/2026-11/import-preview`, {
      method: "POST", headers: { "X-Permissions": "manage_payroll", "Accept-Language": "en" }, body: form,
    });
    expect(imported.status).toBe(409);
    expect((await request("/commit", "POST", { previewId: stalePreview.data.id })).status).toBe(409);
    await pool.query("UPDATE payroll_previews SET expires_at=now()-interval '1 hour' WHERE id=$1", [preview.id]);
    const recovered = await request("/commit", "POST", { previewId: preview.id });
    expect(recovered.status).toBe(200);
    expect(recovered.data).toMatchObject({ recovered: true, committedRevision: saved.revision, revision: locked.revision, status: "approved" });
    expect(recovered.data.entries).toEqual(locked.entries);
    expect(recovered.data.reviews).toHaveLength(locked.reviews.length);
    expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(attendance);
    expect((await pool.query("SELECT * FROM attendance_sessions ORDER BY id")).rows).toEqual(sessions);
  });
  test("reopening requires its own permission, a reason and a current revision; old previews remain stale", async () => {
    const locked = (await request("")).data;
    expect(locked.canReopen).toBe(false);
    expect((await request("", "GET", undefined, "view_payroll,reopen_payroll")).data.canReopen).toBe(true);
    const input = { revision: locked.revision, reason: "Correct approved allowance" };
    expect((await request("/reopen", "POST", input)).status).toBe(403);
    for (const reason of [undefined, "", "   ", "x".repeat(1001)]) {
      expect((await request("/reopen", "POST", { ...input, reason }, "view_payroll,reopen_payroll")).status).toBe(400);
    }
    expect((await request("/reopen", "POST", { ...input, revision: locked.revision - 1 }, "admin")).status).toBe(409);
    const results = await Promise.all([1, 2].map(actor => request("/reopen", "POST", input, "view_payroll,reopen_payroll", actor)));
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const reopened = (await request("")).data;
    expect(reopened).toMatchObject({ status: "draft", revision: locked.revision + 1, entries: locked.entries, totals: locked.totals });
    expect(reopened.reviews.at(-1)).toMatchObject({ action: "reopen", reason: input.reason, entries: locked.entries });
    const old = (await pool.query("SELECT id FROM payroll_previews WHERE committed_revision IS NULL ORDER BY expires_at DESC LIMIT 1")).rows[0];
    expect((await request("/commit", "POST", { previewId: old.id })).status).toBe(409);
    const { saved } = await saveEntries([{ ...fullEntry(), food: "777" }]);
    expect(saved.status).toBe("draft");
    expect(saved.reviews.at(-1)).toMatchObject({ action: "save", entries: saved.entries });
    expect(saved.reviews.find((review: { action: string }) => review.action === "approve").entries).toEqual(locked.entries);
  });
  test("approval racing a save cannot approve unseen amounts or write through a lock", async () => {
    const before = (await request("")).data;
    const preview = await request("/preview", "POST", { revision: before.revision, kind: "manual", entries: [{ ...fullEntry(), food: "888" }] });
    const [approval, commit] = await Promise.all([
      request("/approve", "POST", { revision: before.revision }),
      request("/commit", "POST", { previewId: preview.data.id }),
    ]);
    expect([approval.status, commit.status].sort()).toEqual([200, 409]);
    const after = (await request("")).data;
    expect(after.revision).toBe(before.revision + 1);
    expect(after.reviews).toHaveLength(before.reviews.length + 1);
    if (approval.status === 200) {
      expect(after.status).toBe("approved");
      expect(after.entries).toEqual(before.entries);
      expect(after.reviews.at(-1)).toMatchObject({ action: "approve", entries: before.entries, totals: before.totals });
    } else {
      expect(after.status).toBe("draft");
      expect(after.entries[0].food).toBe("888.00");
      expect(after.reviews.at(-1).action).toBe("save");
    }
  });
  test("salary register protects financial reads/writes and rejects invalid money or system accounts", async () => {
    const input = { revision: 0, requestId: randomUUID(), salary: "2400.00", food: "200.00", other: "125.25" };
    expect((await salaryRequest("", undefined, "manage_payroll", 0)).status).toBe(401);
    for (const permission of ["", "manage_hr", "manage_attendance", "reopen_payroll"]) {
      expect((await salaryRequest("", undefined, permission)).status).toBe(403);
      expect((await salaryRequest("/1", input, permission)).status).toBe(403);
    }
    for (const permission of ["view_payroll", "manage_payroll", "admin"]) {
      const response = await salaryRequest("", undefined, permission);
      expect(response.status).toBe(200);
      expect(response.cache).toBe("private, no-store");
    }
    expect((await salaryRequest("/1", input, "view_payroll")).status).toBe(403);
    for (const values of [
      { salary: "0.00" }, { salary: "abc" }, { salary: "-1" }, { food: "-1" },
      { other: "3.141" }, { other: "1e3" }, { other: "1000000000" }, { revision: -1 }, { total: "99999" },
    ]) expect((await salaryRequest("/1", { ...input, ...values })).status).toBe(400);
    await pool.query("INSERT INTO users(id,username,is_system_user,status,include_in_attendance) VALUES(3,'synthetic-system',true,'active',false),(4,'synthetic-old',false,'inactive',false),(5,'synthetic-exempt',false,'active',false)");
    expect((await salaryRequest("/3", input)).status).toBe(404);
    expect((await salaryRequest("/4", input)).status).toBe(404);
    expect((await salaryRequest("/9999", input)).status).toBe(404);
    expect((await salaryRequest("")).data.employees.map((e: { id: number }) => e.id)).toEqual([1, 2, 5]);
    expect((await pool.query("SELECT count(*)::int AS count FROM employee_salaries")).rows[0].count).toBe(0);
  });
  test("salary saves persist exactly, recover lost replies once, and reject stale concurrent edits", async () => {
    const before = (await request("")).data;
    const originalAttendance = (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows;
    const input = { revision: 0, requestId: randomUUID(), salary: "2400", food: "200.0", other: "125.25" };
    const first = await salaryRequest("/1", input);
    expect(first.status).toBe(200);
    expect(first.data.profile).toMatchObject({ userId: 1, revision: 1, salary: "2400.00", food: "200.00", other: "125.25" });
    expect((await salaryRequest("/1", input)).data).toEqual(first.data);
    expect((await salaryRequest("/1", input, "manage_payroll", 2)).status).toBe(409);
    expect((await salaryRequest("/1", { ...input, other: "0.00" })).status).toBe(409);
    const results = await Promise.all(["150.00", "175.00"].map(other =>
      salaryRequest("/1", { ...input, revision: 1, requestId: randomUUID(), salary: "3000.00", other })));
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect((await salaryRequest("/1", input)).status).toBe(409);
    const row = (await salaryRequest("", undefined, "view_payroll")).data.employees.find((e: { id: number }) => e.id === 1);
    expect(row.profile).toMatchObject({ salary: "3000.00", revision: 2 });
    const after = (await request("")).data;
    expect(after.entries).toEqual(before.entries);
    expect(after.totals).toEqual(before.totals);
    expect(after.revision).toBe(before.revision);
    expect(after.reviews).toEqual(before.reviews);
    expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(originalAttendance);
  });
  test("defaults initialize new attendance/manual/template entries, never overwrite saved or locked amounts", async () => {
    const headers = { "Content-Type": "application/json", "X-Permissions": "manage_payroll", "X-Actor": "1", "Accept-Language": "en" };
    const readFuture = async (month: string) => (await fetch(`${origin}/${month}`, { headers })).json();
    const previewFuture = async (month: string, revision: number) => {
      const response = await fetch(`${origin}/${month}/preview`, { method: "POST", headers, body: JSON.stringify({ revision, kind: "attendance" }) });
      expect(response.status).toBe(200); return response.json();
    };
    const getTemplate = async (month: string) => {
      const response = await fetch(`${origin}/${month}/template`, { headers });
      expect(response.status).toBe(200);
      const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(await response.arrayBuffer()) as never);
      return book.getWorksheet("Employees")!;
    };
    const profile = (await salaryRequest("")).data.employees.find((e: { id: number }) => e.id === 1).profile;
    expect((await readFuture("2026-12")).entries).toEqual([]);
    expect((await readFuture("2026-12")).salaryDefaults["1"]).toEqual(profile);
    const template = await getTemplate("2026-12");
    expect(template.getCell("C2").value).toBe("3000.00");
    expect(template.getCell("E2").value).toBe(profile.other);
    const candidate = await previewFuture("2026-12", 0);
    expect(candidate.entries.find((e: PayrollEntry) => e.userId === 1)).toMatchObject({ salary: "3000.00", food: "200.00", other: profile.other });
    const response = await fetch(`${origin}/2026-12/commit`, { method: "POST", headers, body: JSON.stringify({ previewId: candidate.id }) });
    expect(response.status).toBe(200);
    const saved = await response.json();
    expect((await salaryRequest("/1", { revision: 2, requestId: randomUUID(), salary: "4000.00", food: "300.00", other: "250.00" })).status).toBe(200);
    expect((await readFuture("2026-12")).entries).toEqual(saved.entries);
    const refreshed = await previewFuture("2026-12", saved.revision);
    expect(refreshed.entries.find((e: PayrollEntry) => e.userId === 1)).toMatchObject({ salary: "3000.00", food: "200.00", other: profile.other });
    expect((await getTemplate("2026-12")).getCell("C2").value).toBe("3000.00");
    expect((await getTemplate("2026-12")).getCell("E2").value).toBe(profile.other);
    expect((await previewFuture("2027-01", 0)).entries.find((e: PayrollEntry) => e.userId === 1)).toMatchObject({ salary: "4000.00", food: "300.00", other: "250.00" });
    const before = (await request("")).data;
    if (before.status === "draft") expect((await request("/approve", "POST", { revision: before.revision })).status).toBe(200);
    const locked = (await request("")).data;
    expect((await salaryRequest("/1", { revision: 3, requestId: randomUUID(), salary: "5000.00", food: "300.00", other: "350.00" })).status).toBe(200);
    expect((await request("")).data).toMatchObject({ status: "approved", revision: locked.revision, entries: locked.entries, totals: locked.totals });
    expect((await salaryRequest("/5", { revision: 0, requestId: randomUUID(), salary: "1000.00", food: "0.00", other: "0.00" })).status).toBe(200);
    expect((await readFuture("2027-01")).employees.some((e: { id: number }) => e.id === 5)).toBe(true);
  });
});
