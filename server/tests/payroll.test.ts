import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { jest, describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import type { Server } from "node:http";
import express from "express";
import ExcelJS from "exceljs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { findPayrollSalaryMismatches, type PayrollEntry, type SalaryProfile } from "../../shared/payroll";
import { calculateMonthlySummary } from "../../shared/payroll-summary";
import { PayrollSalaryMismatchAlert } from "../../client/src/components/payroll/PayrollSalaryMismatchAlert";
import { calculatePayroll, markManualChanges, mergeAttendance, monthDays, payrollChanges, payrollTotals, validateEntries } from "../payroll-engine";
import { attendancePayroll, verifiedMinutes, type PayEvent, type PaySession } from "../payroll-attendance";
import { createPayrollTemplate as createMonthlyPayrollTemplate, parsePayrollWorkbook, validateWorkbookArchive } from "../payroll-excel";

jest.mock("../attendance-workbook-store", () => ({
  attendanceWorkbookBranding: async () => ({ nameAr: "مصنع الاختبار", nameEn: "Test Factory", logo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGpsAAAAASUVORK5CYII=" }),
}));

// Deliberately retain old-format fixtures to exercise backwards compatibility,
// independently of the new three-column template generator.
async function createPayrollTemplate(month: string, employees: { id: number; nameAr: string | null }[], entries: PayrollEntry[]) {
  const book = new ExcelJS.Workbook();
  const people = book.addWorksheet("Employees"), days = book.addWorksheet("Days");
  people.addRow(["UserId", "Name", "BasicSalary", "FoodAllowance", "OtherAllowance"]);
  days.addRow(["UserId", "Date", "NetHours", "Status", "Note"]);
  for (const person of employees) {
    const entry = entries.find(entry => entry.userId === person.id);
    people.addRow([person.id, person.nameAr, entry?.salary ?? "0.00", entry?.food ?? "0.00", entry?.other ?? "0.00"]);
    for (const date of monthDays(month)) {
      const day = entry?.days.find(day => day.date === date), minutes = day?.minutes;
      days.addRow([person.id, date, minutes == null ? "" : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`, day?.status ?? "pending", day?.note ?? ""]);
    }
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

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
    expect(next).toEqual({ ...old, net: "2755.00" });
    expect(calculatePayroll({ ...entry(), other: "0.00" }, month)).toEqual(old);
    expect(() => validateEntries(month, [{ ...entry(), other: "-1.00" }], new Set([1]))).toThrow();
    expect(() => validateEntries(month, [{ ...entry(), other: "12.345" }], new Set([1]))).toThrow();
  });
  test("10h and 6h round monthly quantities to whole hours and days, never monthly netting", () => {
    const result = calculatePayroll(entry(), month);
    expect(result).toMatchObject({ overtime: "30.00", deduction: "0.00", net: "2630.00", pending: 28, ready: false });
  });
  test("whole-day absence costs80, food stays200, pending never becomes absence", () => {
    const value = fullEntry(); value.days[0] = day(`${month}-01`, 0, "absent");
    expect(calculatePayroll(value, month)).toMatchObject({ deduction: "80.00", net: "2520.00", ready: true });
    value.days[1] = { ...day(`${month}-02`, 0, "pending"), minutes: null };
    expect(calculatePayroll(value, month)).toMatchObject({ deduction: "80.00", ready: false, pending: 1 });
  });
  test("fractional minutes below half an hour round to zero whole hours", () => {
    const value = fullEntry(); value.salary = "2400.01"; value.days[0] = day(`${month}-01`, 481);
    expect(calculatePayroll(value, month).overtime).toBe("0.00");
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
  test("a note preserves verified standard-day pay and rejects altered derived figures", () => {
    const before = fullEntry();
    before.days[0] = { ...day(before.days[0].date, 420), source: "attendance", scheduled: true,
      attendanceTotals: { basicMinutes: 420, overtimeMinutes: 0, shortfallMinutes: 0, basicTargetMinutes: 420 } };
    const after = structuredClone(before);
    after.days[0].note = "Reviewed note only";
    after.days[0].attendanceTotals!.overtimeMinutes = 120;
    markManualChanges([before], [after]);
    expect(after.days[0]).toMatchObject({ source: "manual", attendanceTotals: before.days[0].attendanceTotals });
    expect(calculatePayroll(after, month)).toEqual(calculatePayroll(before, month));
    const changedTime = structuredClone(after);
    changedTime.days[0].minutes = 300;
    markManualChanges([after], [changedTime]);
    expect(changedTime.days[0].attendanceTotals).toBeUndefined();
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
  test("multiple historical sessions in one accounting day require review", () => {
    const first = timeline(1, "2026-11-01", "07:00", "2026-11-01", "12:00");
    const second = timeline(2, "2026-11-01", "13:00", "2026-11-01", "18:00");
    const sessions = [first, second].map((events, i) => ({ id: i + 1, userId: 1, date: "2026-11-01", checkIn: events[0].at, checkOut: events[1].at, windowEnd: events[1].at }));
    const result = build(sessions, [...first, ...second]);
    expect(result.days[0]).toMatchObject({ minutes: null, status: "pending" });
    expect(calculatePayroll({ ...result, salary: "2400.00" }, month).overtime).toBe("0.00");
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
  test("weekdays no longer require assignment; Friday, leave and future dates are not absence", () => {
    const rows = attendancePayroll(month, [{ ...employee[0], serviceStart: "2026-11-05" }],
      [{ ...assignment[0], assignedAt: at("2026-11-06", "00:00") }], [], [],
      [{ userId: 1, start: "2026-11-07", end: "2026-11-07" }], [], at("2026-11-10", "10:00"))[0].days;
    expect(rows[0].status).toBe("rest");
    expect(rows[4].status).toBe("absent");
    expect(rows[5].status).toBe("rest");
    expect(rows[6].status).toBe("pending");
    expect(rows[9].status).toBe("pending");
    expect(rows[10].status).toBe("pending");
  });
  test("refresh keeps historical hours and does not invent a historical absence without an assignment", () => {
    const events = timeline(1, "2026-11-06", "08:00", "2026-11-06", "16:00");
    const session = { id: 1, userId: 1, date: "2026-11-06", checkIn: events[0].at,
      checkOut: events[1].at, windowEnd: events[1].at, policy: null };
    const [entry] = attendancePayroll(month, employee, [], [session], events, [], [], now, "2026-11-08");
    expect(entry.days[5]).toMatchObject({ status: "worked", minutes: 480 });
    expect(entry.days[5].attendanceTotals).toBeUndefined();
    expect(entry.days[6].status).toBe("rest");
    expect(entry.days[7].status).toBe("absent");
    expect(calculatePayroll({ ...entry, salary: "3000.00" }, month).overtimeMinutes).toBe(0);
  });
  test("legacy overnight check-in anchors cross-month checkout correctly", () => {
    const events = timeline(1, "2026-11-30", "19:00", "2026-12-01", "03:00").map(event => ({ ...event, sessionId: null }));
    expect(attendancePayroll(month, employee, assignment, [], events, [], [], now, "2026-12-01")[0].days[29].minutes).toBe(480);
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
    expect(calculatePayroll(imported[0], month)).toMatchObject({ deduction: "0.00", net: "2825.00" });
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

describe("three-column monthly payroll import", () => {
  const people = [1, 2].map(id => ({ id, nameAr: `موظف ${id}`, nameEn: `Employee ${id}`, username: `user${id}` }));
  const profile = { userId: 1, salary: "3000.00", food: "400.00", other: "200.00", revision: 1, updatedAt: "2026-11-01T00:00:00Z" };
  const workbook = async (hours: unknown = 10, absence: unknown = 2) => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await createMonthlyPayrollTemplate(month, people, []) as never);
    const sheet = book.getWorksheet("Payroll")!;
    sheet.getCell("B2").value = hours as never; sheet.getCell("C2").value = absence as never;
    return book;
  };
  const parse = async (book: ExcelJS.Workbook, before: PayrollEntry[] = [], profiles: Record<string, typeof profile> = { "1": profile }) =>
    parsePayrollWorkbook(Buffer.from(await book.xlsx.writeBuffer()), month, new Set([1, 2]), before, profiles);
  test("exactly three columns, monthly totals, identity and independent absence/overtime formulas", async () => {
    const book = await workbook();
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(["Instructions", "Payroll"]);
    expect(book.getWorksheet("Payroll")!.columnCount).toBe(3);
    const entries = await parse(book);
    expect(entries).toEqual([{ userId: 1, salary: "3000.00", food: "400.00", other: "200.00",
      calculationVersion: 2, days: [], monthlySummary: { overtimeHours: 10, absenceDays: 2 } }]);
    expect(calculatePayroll(entries[0], month)).toEqual({ overtimeMinutes: 600, deductionMinutes: 960,
      overtime: "188.00", deduction: "240.00", net: "3548.00", pending: 0, ready: true });
  });
  test("fractional days/hours round to nearest whole numbers on import and round-trip cleanly", async () => {
    const entries = await parse(await workbook(10.25, 1.5));
    expect(entries[0].monthlySummary).toEqual({ overtimeHours: 10, absenceDays: 2 });
    expect(calculatePayroll(entries[0], month)).toMatchObject({ overtime: "188.00", deduction: "240.00", net: "3548.00", ready: true });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await createMonthlyPayrollTemplate(month, people, entries) as never);
    expect(await parse(book, entries)).toEqual(entries);
    const fraction = await parse(await workbook(0.01, 0.01));
    expect(fraction[0].monthlySummary).toEqual({ overtimeHours: 0, absenceDays: 0 });
    expect(calculatePayroll(fraction[0], month)).toMatchObject({ overtime: "0.00", deduction: "0.00", net: "3600.00" });
  });
  test("saved salary and all historical daily records are retained, but monthly totals take precedence", async () => {
    const old = { ...entry(), salary: "2400.00", other: "100.00" };
    const entries = await parse(await workbook(), [old, { ...fullEntry(), userId: 2 }]);
    const imported = entries.find(entry => entry.userId === 1)!;
    expect(imported).toMatchObject({ salary: "2400.00", food: "200.00", other: "100.00", days: old.days });
    expect(calculatePayroll(imported, month)).toMatchObject({ overtime: "150.00", deduction: "180.00", net: "2670.00", pending: 0 });
    expect(entries.find(entry => entry.userId === 2)).toBeUndefined();
    expect(mergeAttendance([imported], [fullEntry()], false)[0]).toEqual(imported);
    expect(mergeAttendance([imported], [fullEntry()], true)[0].monthlySummary).toBeUndefined();
  });
  test("blank and omitted employees leave the replacement roster; zero includes employees", async () => {
    const old = { ...fullEntry(), userId: 2 };
    expect((await parse(await workbook(0, 0), [old])).find(entry => entry.userId === 2)).toBeUndefined();
    expect(calculatePayroll((await parse(await workbook(0, 0)))[0], month).net).toBe("3600.00");
    await expect(parse(await workbook("", ""))).rejects.toThrow(/empty/);
    await expect(parse(await workbook("", 0))).rejects.toThrow(/monthly totals/);
    const book = await workbook(); book.getWorksheet("Payroll")!.spliceRows(3, 1);
    expect((await parse(book, [old])).find(entry => entry.userId === 2)).toBeUndefined();
  });
  test("replacement preview explicitly reports removal without mutating its input", async () => {
    const before = [{ ...fullEntry(), userId: 2 }];
    const original = structuredClone(before);
    const after = await parse(await workbook(), before);
    expect(before).toEqual(original);
    expect(after.map(entry => entry.userId)).toEqual([1]);
    expect(payrollChanges(before, after)).toContainEqual({
      userId: 2, date: null, before: JSON.stringify(before[0]), after: "null",
    });
    const empty = await workbook("", "");
    await expect(parse(empty, before)).rejects.toThrow(/empty/);
    expect(before).toEqual(original);
  });
  test("shared inline calculations exactly match server cents across fractions and money limits", () => {
    for (const salary of ["0.01", "2400.00", "3000.01", "999999999.99"]) {
      for (const [overtimeHours, absenceDays] of [[0, 0], [0.01, 0.01], [10.25, 1.5], [744, 30]]) {
        const value: PayrollEntry = { userId: 1, salary, food: "400.00", other: "200.00", days: [],
          monthlySummary: { overtimeHours, absenceDays } };
        expect(calculateMonthlySummary(value)).toEqual(calculatePayroll(value, month));
      }
    }
    for (const [overtimeHours, absenceDays] of [[NaN, 0], [0, NaN], [Infinity, 0], [-1, 0], [0, 30.01], [0.001, 0]]) {
      expect(calculateMonthlySummary({ ...entry(), monthlySummary: { overtimeHours, absenceDays } })).toBeNull();
    }
    expect(calculateMonthlySummary({ ...entry(), salary: "", monthlySummary: { overtimeHours: 0, absenceDays: 0 } })).toBeNull();
  });
  test("missing profile or positive salary fails; display-name changes never guess identity", async () => {
    await expect(parse(await workbook(), [], {})).rejects.toThrow(/salary profile/);
    const book = await workbook(); book.getWorksheet("Payroll")!.getCell("A2").value = "1 | Entirely different name";
    expect((await parse(book))[0].userId).toBe(1);
    book.getWorksheet("Payroll")!.getCell("A2").value = "Employee 1";
    await expect(parse(book)).rejects.toThrow(/unknown employee/);
    await expect(parse(await workbook(), [{ ...entry(), salary: "0.00" }])).rejects.toThrow(/positive basic/);
  });
  test("rejects negative, excessive, incomplete, nonnumeric and overprecise totals", async () => {
    for (const [hours, absence] of [[-1, 0], [0, -1], [745, 0], [0, 30.01], ["08:30", 0], [0.001, 0], [0, 1.001], ["", 1], [1, ""], ["=1+1", 0]]) {
      await expect(parse(await workbook(hours, absence))).rejects.toThrow(/monthly totals/);
    }
  });
  test("rejects duplicates, unknown IDs, different month, formulas and changed headers", async () => {
    const book = await workbook(), sheet = book.getWorksheet("Payroll")!;
    sheet.addRow(["1 | Duplicate", 0, 0]);
    await expect(parse(book)).rejects.toThrow(/duplicate/);
    sheet.spliceRows(4, 1); sheet.getCell("A2").value = "999 | Unknown";
    await expect(parse(book)).rejects.toThrow(/unknown/);
    sheet.getCell("A2").value = "1 | Employee";
    book.getWorksheet("Instructions")!.getCell("B2").value = "2026-12";
    await expect(parse(book)).rejects.toThrow(/month/);
    book.getWorksheet("Instructions")!.getCell("B2").value = month;
    sheet.getCell("B2").value = { formula: "1+1", result: 2 };
    await expect(parse(book)).rejects.toThrow(/Formulas/);
    sheet.getCell("B2").value = 0; sheet.getCell("B1").value = "Changed";
    await expect(parse(book)).rejects.toThrow(/headers/);
  });
  test("old snapshots keep basic-only deductions; version2 applies the new base for daily input", () => {
    const old = entry([day(`${month}-01`, 0, "absent")]);
    expect(calculatePayroll(old, month).deduction).toBe("80.00");
    expect(calculatePayroll({ ...old, food: "400.00", other: "200.00", salary: "3000.00", calculationVersion: 2 }, month).deduction).toBe("120.00");
    const shortfall = { ...entry(), salary: "3000.00", food: "400.00", other: "200.00", calculationVersion: 2 as const };
    expect(calculatePayroll(shortfall, month)).toMatchObject({ overtime: "38.00", deduction: "0.00" });
    expect(validateEntries(month, [old], new Set([1]))[0].calculationVersion).toBeUndefined();
  });
});

test("draft overtime multiplier applies equally to daily and monthly input and defaults to the historical rate", () => {
  const month = "2025-11";
  const input: PayrollEntry = { userId: 1, salary: "2400.00", food: "0.00", overtimeRatePercent: 175,
    days: [{ date: "2025-11-01", status: "worked", minutes: 540, source: "manual", note: "Synthetic work" }] };
  expect(calculatePayroll(input, month).overtime).toBe("18.00");
  expect(calculatePayroll({ ...input, monthlySummary: { overtimeHours: 1, absenceDays: 0 } }, month).overtime).toBe("18.00");
  expect(calculatePayroll({ ...input, overtimeRatePercent: undefined }, month).overtime).toBe("15.00");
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
    await pool.query(`DROP TABLE IF EXISTS internal_notifications, internal_notification_batches,
      payroll_reviews, payroll_previews, payroll_months, employee_salaries,
      attendance_events, attendance_sessions, user_shift_assignments, shift_definitions,
      administrative_requests, attendance_day_exceptions, system_settings, sections, users, roles CASCADE;
      CREATE TABLE roles (id integer PRIMARY KEY, name text, name_ar text, permissions jsonb DEFAULT '[]'::jsonb);
      INSERT INTO roles (id, name, name_ar, permissions) VALUES (1, 'Employee', 'موظف', '["view_notifications"]'::jsonb);
      CREATE TABLE users (id integer PRIMARY KEY, username text, display_name text, display_name_ar text, role_id integer DEFAULT 1 REFERENCES roles(id),
      status text DEFAULT 'active', include_in_attendance boolean DEFAULT true, is_system_user boolean DEFAULT false, service_start_date date, created_at timestamp DEFAULT now());
      INSERT INTO users (id,username,service_start_date) VALUES (1,'synthetic1','2026-01-01'),(2,'synthetic2','2026-01-01');
      CREATE TABLE shift_definitions (id text PRIMARY KEY,start_time text,end_time text,late_checkout_minutes integer);
      CREATE TABLE user_shift_assignments (id serial,user_id integer,shift_id text,assigned_at timestamptz,unassigned_at timestamptz);
      CREATE TABLE attendance_sessions (id integer,user_id integer,shift_date date,check_in_at timestamptz,check_out_at timestamptz,window_end_at timestamptz,
        policy_snapshot jsonb,session_status text DEFAULT 'open');
      CREATE TABLE attendance_events (id integer,user_id integer,session_id integer,action text,occurred_at timestamptz);
      CREATE TABLE administrative_requests (user_id integer,type text,status text,leave_start_date date,leave_end_date date);
      CREATE TABLE attendance_day_exceptions(user_id integer,accounting_date date);
      CREATE TABLE system_settings(setting_key text PRIMARY KEY,setting_value text);
      INSERT INTO system_settings VALUES ('attendance_session_effective_date','2026-01-01');
      ${readFileSync("migrations/0025_internal_notifications.sql", "utf8")}
      ${readFileSync("migrations/0029_monthly_payroll.sql", "utf8")}
      ${readFileSync("migrations/0030_payroll_approval.sql", "utf8")}
      ${readFileSync("migrations/0031_employee_salaries.sql", "utf8")}`);
    await pool.query(`
      CREATE TABLE sections(id text PRIMARY KEY,name text,name_ar text);
      ALTER TABLE users ADD COLUMN section_id text;
      ALTER TABLE shift_definitions ADD COLUMN name_ar text DEFAULT 'Synthetic shift', ADD COLUMN name_en text,
        ADD COLUMN expected_checkout_time text, ADD COLUMN cutoff_time text, ADD COLUMN early_checkin_minutes integer DEFAULT 60,
        ADD COLUMN break_minutes integer DEFAULT 60;
      ALTER TABLE user_shift_assignments ADD COLUMN effective_date date;
      ALTER TABLE attendance_sessions ADD COLUMN shift_id text DEFAULT 'daily-session',
        ADD COLUMN shift_start_at timestamptz, ADD COLUMN shift_end_at timestamptz, ADD COLUMN expected_minutes integer DEFAULT 420,
        ADD COLUMN closed_at timestamptz;
      ALTER TABLE attendance_events ADD COLUMN shift_assignment_id integer, ADD COLUMN updated_at timestamptz DEFAULT now(),
        ADD COLUMN source text DEFAULT 'self', ADD COLUMN site_id text, ADD COLUMN site_name text, ADD COLUMN site_distance_meters numeric;
      INSERT INTO system_settings VALUES ('overtime_factor','1.50'), ('attendance_session_policy',
        '{"maxSessionMinutes":900,"basicWindowMinutes":480,"basicBreakMinutes":60,"dailyBasicHours":8,"geofenceEnabled":false,"centerLat":null,"centerLng":null,"radiusMeters":300}');
    `);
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
  test("attendance recalculation freezes Article 107 factory constants and ignores forged multipliers", async () => {
    const month = "2025-11";
    const previous: PayrollEntry = { userId: 1, salary: "3000.00", food: "600.00", days: [] };
    await pool.query("INSERT INTO payroll_months(month,revision,status,entries,updated_by) VALUES($1,1,'draft',$2,1)",
      [month, JSON.stringify([previous])]);
    const post = async (path: string, body: unknown) => {
      const response = await fetch(origin + "/" + month + path, { method: "POST",
        headers: { "Content-Type": "application/json", "X-Permissions": "manage_payroll,approve_payroll", "Accept-Language": "en" }, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() as any };
    };
    await pool.query("INSERT INTO system_settings VALUES ('overtime_factor','1.75') ON CONFLICT (setting_key) DO UPDATE SET setting_value='1.75'");
    const preview = await post("/preview", { revision: 1, kind: "attendance", replaceManual: true });
    expect(preview.status).toBe(200);
    expect(preview.data.entries[0]).toMatchObject({ calculationVersion: 3, ruleSnapshot: { overtimeMultiplier: 1.75 } });
    await pool.query("UPDATE system_settings SET setting_value='1.50' WHERE setting_key='overtime_factor'");
    const saved = await post("/commit", { previewId: preview.data.id });
    expect(saved.status).toBe(200);
    expect(saved.data.entries[0].ruleSnapshot.overtimeMultiplier).toBe(1.75);
    const changed = { ...saved.data.entries[0], overtimeRatePercent: 125 };
    const manual = await post("/preview", { revision: 2, kind: "manual", entries: [changed] });
    expect(manual.status).toBe(200);
    expect(manual.data.entries[0].overtimeRatePercent).toBeUndefined();
    expect(manual.data.entries[0].ruleSnapshot.overtimeMultiplier).toBe(1.75);
    const approval = await post("/approve", { revision: 2 });
    // The second active employee has no salary profile; approval must flag it.
    expect(approval.status).toBe(409);
    expect(approval.data.message).toMatch(/incomplete/);
  });
  test("a note-only preview preserves the financial calculation version and totals", async () => {
    const testMonth = "2024-10";
    const saved: PayrollEntry = { userId: 1, salary: "3000.00", food: "600.00", calculationVersion: 1,
      days: monthDays(testMonth).map(date => ({ date, minutes: 0, status: "rest", source: "attendance", note: "" })) };
    saved.days[0] = { ...saved.days[0], minutes: 420, status: "worked", scheduled: true, note: "Verified session",
      attendanceTotals: { basicMinutes: 420, overtimeMinutes: 0, shortfallMinutes: 0, basicTargetMinutes: 420 } };
    saved.days[1] = { ...saved.days[1], status: "absent", note: "No attendance" };
    await pool.query("INSERT INTO payroll_months(month,revision,status,entries,updated_by) VALUES($1,1,'draft',$2,1)",
      [testMonth, JSON.stringify([saved])]);
    const changed = structuredClone(saved);
    changed.days[0].note = "Reviewed by HR";
    const response = await fetch(origin + "/" + testMonth + "/preview", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Permissions": "manage_payroll" },
      body: JSON.stringify({ revision: 1, kind: "manual", entries: [changed] }) });
    expect(response.status).toBe(200);
    const preview = await response.json() as { entries: PayrollEntry[]; totals: ReturnType<typeof payrollTotals> };
    expect(preview.entries[0].calculationVersion).toBe(1);
    expect(preview.totals["1"]).toEqual(calculatePayroll(saved, testMonth));
  });
  test("historical Excel isolates stored entries, totals and status with payroll permissions in both languages", async () => {
    const historicalMonth = "2025-02";
    const oldEntry: PayrollEntry = { userId: 2, salary: "1000.00", food: "0.00", days: [],
      monthlySummary: { overtimeHours: 2.25, absenceDays: 1.5 } };
    // Intentionally not today's recalculated amounts, roster or salary defaults.
    const totals = { "2": { ready: true, pending: 0, overtimeMinutes: 135, deductionMinutes: 720,
      overtime: "19.37", deduction: "41.23", net: "978.14" } };
    await pool.query("INSERT INTO payroll_months(month,revision,status,entries,updated_by) VALUES($1,8,'approved',$2,1),('2025-03',9,'draft','[]',1)",
      [historicalMonth, JSON.stringify([entry()])]);
    for (const [index, action] of ["save", "approve", "reopen", "save"].entries()) {
      await pool.query("INSERT INTO payroll_reviews(month,revision,action,actor_id,entries,totals,reason) VALUES($1,$2,$3,1,$4,$5,'Synthetic review')",
        [historicalMonth, index + 1, action, JSON.stringify(index === 3 ? [] : [oldEntry]), JSON.stringify(index === 3 ? {} : totals)]);
    }
    await pool.query("INSERT INTO payroll_reviews(month,revision,action,actor_id,entries,totals) VALUES('2025-03',9,'save',1,$1,$2)",
      [JSON.stringify([oldEntry]), JSON.stringify(totals)]);
    await pool.query("UPDATE users SET status='inactive' WHERE id=2");
    const stored = async () => (await pool.query("SELECT row_to_json(r) AS data FROM payroll_reviews r WHERE month=$1 ORDER BY revision", [historicalMonth])).rows;
    const before = await stored();
    const download = (path: string, grant: string, lang: string, actor = "1") => fetch(`${origin}/${path}`, {
      headers: { "X-Permissions": grant, "X-Actor": actor, "Accept-Language": lang },
    });
    try {
      for (const lang of ["ar", "en"]) {
        for (const grant of ["manage_attendance", "manage_hr", "reopen_payroll", ""]) {
          expect((await download(`${historicalMonth}/reviews/1/excel`, grant, lang)).status).toBe(403);
        }
        expect((await download(`${historicalMonth}/reviews/1/excel`, "view_payroll", lang, "0")).status).toBe(401);
        for (const grant of ["view_payroll", "manage_payroll", "admin", "*"]) {
          for (const selected of [1, 2, 3]) {
            const response = await download(`${historicalMonth}/reviews/${selected}/excel?revision=8&previewId=uncommitted`, grant, lang);
            expect(response.status).toBe(200);
            expect(response.headers.get("Cache-Control")).toBe("private, no-store");
            expect(response.headers.get("Content-Disposition")).toContain(`payroll-saved-${historicalMonth}-r${selected}-${lang}.xlsx`);
            const book = new ExcelJS.Workbook();
            await book.xlsx.load(Buffer.from(await response.arrayBuffer()));
            const sheet = book.worksheets[0];
            expect(sheet.getCell("A3").value).toContain(`${historicalMonth} · ${lang === "ar" ? "المراجعة" : "Revision"}: ${selected}`);
            expect(sheet.getCell("A4").value).toBe(selected === 2
              ? lang === "ar" ? "معتمد ومقفل" : "Approved and locked"
              : lang === "ar" ? "محفوظ — غير معتمد" : "Saved — not approved");
            expect(sheet.getRow(7).values).toEqual([undefined, 1, "synthetic2", 28.5, 2.25, 1.5, 19.37, 978.14]);
            expect(sheet.getCell("G8").value).toBe(978.14);
            expect(sheet.rowCount).toBe(8);
            expect(sheet.getImages()).toHaveLength(1);
          }
        }
        for (const invalid of ["0", "-1", "1.5", "1e0", "01", "2147483648", "abc"]) {
          expect((await download(`${historicalMonth}/reviews/${invalid}/excel`, "view_payroll", lang)).status).toBe(400);
        }
        for (const path of [`${historicalMonth}/reviews/9/excel`, "2025-04/reviews/1/excel"]) {
          const missing = await download(path, "view_payroll", lang);
          expect(missing.status).toBe(404);
          expect((await missing.json()).message).toBe(lang === "ar"
            ? "المراجعة المحفوظة غير موجودة للشهر المختار." : "Saved payroll revision was not found for this month.");
        }
        expect((await download(`${historicalMonth}/reviews/4/excel`, "view_payroll", lang)).status).toBe(409);
        expect((await download("invalid/reviews/1/excel", "view_payroll", lang)).status).toBe(400);
      }
      expect(await stored()).toEqual(before);
      expect((await pool.query("SELECT revision,status,entries FROM payroll_months WHERE month=$1", [historicalMonth])).rows[0])
        .toMatchObject({ revision: 8, status: "approved", entries: [entry()] });
    } finally {
      await pool.query("UPDATE users SET status='active' WHERE id=2");
      await pool.query("DELETE FROM payroll_reviews WHERE month IN ($1,'2025-03')", [historicalMonth]);
      await pool.query("DELETE FROM payroll_months WHERE month IN ($1,'2025-03')", [historicalMonth]);
    }
  });
  test("report rejects an unsaved month and enforces financial permissions", async () => {
    for (const grant of ["manage_attendance", "manage_hr", "", "reopen_payroll"]) {
      expect((await request("/payslips", "GET", undefined, grant)).status).toBe(403);
      expect((await request("/payslips/1", "GET", undefined, grant)).status).toBe(403);
    }
    expect((await request("/payslips", "GET", undefined, "view_payroll", 0)).status).toBe(401);
    expect((await request("/report", "GET", undefined, "manage_attendance")).status).toBe(403);
    expect((await request("/report", "GET", undefined, "manage_hr")).status).toBe(403);
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      expect((await request("/report", "GET", undefined, grant)).status).toBe(409);
      expect((await request("/payslips", "GET", undefined, grant)).status).toBe(409);
      expect((await request("/payslips/1", "GET", undefined, grant)).status).toBe(409);
    }
  });
  test("Excel rejects attendance/HR grants, unauthenticated callers, unsaved and empty months", async () => {
    for (const grant of ["manage_attendance", "manage_hr", "", "reopen_payroll"]) {
      expect((await request("/excel", "GET", undefined, grant)).status).toBe(403);
    }
    expect((await request("/excel", "GET", undefined, "view_payroll", 0)).status).toBe(401);
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      expect((await request("/excel", "GET", undefined, grant)).status).toBe(409);
    }
    const response = await fetch(`${origin}/invalid/excel`, { headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" } });
    expect(response.status).toBe(400);
    await pool.query("INSERT INTO payroll_months(month,revision,entries,updated_by) VALUES('2025-01',1,'[]',1)");
    const empty = await fetch(`${origin}/2025-01/excel`, { headers: { "X-Permissions": "view_payroll" } });
    expect(empty.status).toBe(409);
    expect((await empty.json()).message).toMatch(/احفظ/);
  });
  test("preview does not save; explicit commit persists and reloads server totals", async () => {
    const value = fullEntry(); value.days[0] = day(`${month}-01`, 600); value.days[1] = day(`${month}-02`, 360);
    const preview = await request("/preview", "POST", { revision: 0, kind: "manual", entries: [value] });
    expect(preview.status).toBe(200);
    expect(preview.data.totals["1"].net).toBe("2610.00");
    expect((await request("")).data.entries).toHaveLength(0);
    expect((await request("/excel")).status).toBe(409);
    expect((await request("/commit", "POST", { previewId: preview.data.id }, "manage_payroll", 2)).status).toBe(404);
    const committed = await request("/commit", "POST", { previewId: preview.data.id });
    expect(committed.data.revision).toBe(1);
    const reloaded = await request("");
    expect(reloaded.data.entries[0].days[0].minutes).toBe(600);
    expect(reloaded.data.totals["1"].net).toBe("2610.00");
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      const report = await request("/report", "GET", undefined, grant);
      expect(report.status).toBe(200);
      expect(report.data).toEqual({ ...reloaded.data, canReopen: grant === "admin", canApprove: grant === "admin" });
    }
    const unsaved = await request("/preview", "POST", { revision: 1, kind: "manual", entries: [{ ...value, salary: "9000.00" }] });
    expect(unsaved.status).toBe(200);
    expect((await request("/report")).data.entries[0].salary).toBe("2400.00");
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      for (const language of ["ar", "en"]) {
        const response = await fetch(`${origin}/2026-11/excel?previewId=${unsaved.data.id}&revision=99`, {
          headers: { "X-Permissions": grant, "Accept-Language": language },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("private, no-store");
        expect(response.headers.get("Content-Type")).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        expect(response.headers.get("Content-Disposition")).toContain(`payroll-saved-2026-11-r1-${language}.xlsx`);
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(Buffer.from(await response.arrayBuffer()));
        const sheet = book.worksheets[0];
        expect(sheet.getCell("G7").value).toBe(2610);
        expect(sheet.getCell("F7").value).toBe(31.67);
        expect(sheet.getCell("G8").value).toBe(2610);
        expect(sheet.getCell("A3").value).not.toContain("99");
        expect(sheet.getImages()).toHaveLength(1);
      }
    }
    expect((await request("")).data).toEqual(reloaded.data);
    for (const grant of ["view_payroll", "manage_payroll", "admin"]) {
      const slip = await request("/payslips/1", "GET", undefined, grant);
      expect(slip.status).toBe(200);
      expect(Object.keys(slip.data).sort()).toEqual(["month", "revision", "status", "employee", "entry", "totals"].sort());
      expect(slip.data).toMatchObject({ month, revision: 1, status: "draft", employee: { id: 1 },
        entry: { userId: 1, salary: "2400.00" }, totals: { net: "2610.00" } });
      expect(JSON.stringify(slip.data)).not.toContain("synthetic2");

      const batchRes = await fetch(`${origin}/${month}/payslips?revision=1`, { headers: { "X-Permissions": grant } });
      expect(batchRes.status).toBe(200);
      expect(batchRes.headers.get("Cache-Control")).toBe("private, no-store");
      const batch = await batchRes.json();
      expect(Object.keys(batch).sort()).toEqual(["month", "revision", "status", "count", "payslips"].sort());
      expect(batch).toMatchObject({ month, revision: 1, status: "draft", count: 1 });
      expect(batch.payslips).toEqual([slip.data]);
      expect(JSON.stringify(batch)).not.toContain("9000.00");
      expect(JSON.stringify(batch)).not.toContain("synthetic2");
    }
    expect((await request("/payslips?revision=2")).status).toBe(409);
    for (const badRev of ["0", "-1", "1.5", "abc"]) {
      expect((await request(`/payslips?revision=${badRev}`)).status).toBe(400);
    }
    expect((await fetch(`${origin}/invalid/payslips`, { headers: { "X-Permissions": "view_payroll" } })).status).toBe(400);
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
    await pool.query(`INSERT INTO shift_definitions(id,start_time,end_time,late_checkout_minutes) VALUES ('synthetic','08:00','16:00',0);
      INSERT INTO user_shift_assignments(user_id,shift_id,assigned_at) VALUES (1,'synthetic','2026-01-01T00:00:00+03:00');
      INSERT INTO attendance_sessions(id,user_id,shift_date,check_in_at,check_out_at,window_end_at,policy_snapshot,session_status) VALUES(1,1,'2026-11-01','2026-11-01T08:00:00+03:00','2026-11-01T18:00:00+03:00','2026-11-01T23:00:00+03:00',
        '{"maxSessionMinutes":900,"basicWindowMinutes":480,"basicBreakMinutes":60}','completed');
      INSERT INTO attendance_events(id,user_id,session_id,action,occurred_at) VALUES(1,1,1,'check_in','2026-11-01T08:00:00+03:00'),(2,1,1,'check_out','2026-11-01T18:00:00+03:00');`);
    const before = await pool.query("SELECT * FROM attendance_events ORDER BY id");
    const preview = await request("/preview", "POST", { revision: 3, kind: "attendance", replaceManual: true });
    expect(preview.status).toBe(200);
    expect(preview.data.entries.find((e: PayrollEntry) => e.userId === 1).days[0]).toMatchObject({ minutes: 540, source: "attendance" });
    expect(preview.data.entries.find((e: PayrollEntry) => e.userId === 2).days[0].status).toBe("absent");
    const fileResponse = await fetch(`${origin}/2026-11/template`, { headers: { "X-Permissions": "view_payroll" } });
    expect(fileResponse.status).toBe(200);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(await fileResponse.arrayBuffer()) as never);
    expect(book.getWorksheet("Payroll")!.columnCount).toBe(3);
    book.getWorksheet("Payroll")!.getCell("B2").value = 10;
    book.getWorksheet("Payroll")!.getCell("C2").value = 2;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(await book.xlsx.writeBuffer())]), "payroll.xlsx");
    form.append("revision", "3");
    const imported = await fetch(`${origin}/2026-11/import-preview`, {
      method: "POST", headers: { "X-Permissions": "manage_payroll", "X-Actor": "1", "Accept-Language": "en" }, body: form,
    });
    expect(imported.status).toBe(200);
    const candidate = await imported.json() as { id: string };
    expect((await request("")).data.entries[0].food).toBe("500.00");
    const importedMonth = (await request("/commit", "POST", { previewId: candidate.id })).data;
    expect(importedMonth.entries[0]).toMatchObject({ food: "500.00", monthlySummary: { overtimeHours: 10, absenceDays: 2 }, calculationVersion: 3 });
    expect(importedMonth.totals["1"]).toMatchObject({ overtime: "170.83", deduction: "193.33", net: "2877.50", ready: true, pending: 0 });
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
      const approval = await request("/approve", "POST", { revision: saved.revision }, "manage_payroll,approve_payroll");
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
    expect((await request("/approve", "POST", { revision: saved.revision }, "manage_payroll")).status).toBe(403);
    const results = await Promise.all([1, 2].map(actor => request("/approve", "POST", { revision: saved.revision }, "view_payroll,approve_payroll", actor)));
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const locked = (await request("")).data;
    expect(locked.status).toBe("approved");
    expect((await request("/payslips/1", "GET", undefined, "view_payroll")).data).toMatchObject({
      status: "approved", revision: locked.revision, entry: saved.entries[0], totals: saved.totals["1"],
    });
    expect(locked.revision).toBe(saved.revision + 1);
    expect(locked.entries).toEqual(saved.entries);
    expect(locked.totals).toEqual(saved.totals);
    expect(locked.reviews).toBeUndefined();
    const lockedReviews = (await request("/reviews?limit=50")).data;
    expect(locked.reviewCount).toBe(lockedReviews.total);
    expect(lockedReviews.reviews.filter((review: { action: string }) => review.action === "approve")).toHaveLength(1);
    const approveDetail = (await request(`/reviews/${locked.revision}`)).data;
    expect(approveDetail).toMatchObject({ entries: saved.entries, totals: saved.totals, action: "approve", revision: locked.revision });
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
    expect(recovered.data.reviewCount).toBe(locked.reviewCount);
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
    expect((await request(`/reviews/${reopened.revision}`)).data).toMatchObject({ action: "reopen", reason: input.reason, entries: locked.entries });
    const old = (await pool.query("SELECT id FROM payroll_previews WHERE committed_revision IS NULL ORDER BY expires_at DESC LIMIT 1")).rows[0];
    expect((await request("/commit", "POST", { previewId: old.id })).status).toBe(409);
    const { saved } = await saveEntries([{ ...fullEntry(), food: "777" }]);
    expect(saved.status).toBe("draft");
    expect((await request(`/reviews/${saved.revision}`)).data).toMatchObject({ action: "save", entries: saved.entries });
    expect((await request(`/reviews/${locked.revision}`)).data.entries).toEqual(locked.entries);
  });
  test("approval racing a save cannot approve unseen amounts or write through a lock", async () => {
    const before = (await request("")).data;
    const preview = await request("/preview", "POST", { revision: before.revision, kind: "manual", entries: [{ ...fullEntry(), food: "888" }] });
    const [approval, commit] = await Promise.all([
      request("/approve", "POST", { revision: before.revision }, "manage_payroll,approve_payroll"),
      request("/commit", "POST", { previewId: preview.data.id }),
    ]);
    expect([approval.status, commit.status].sort()).toEqual([200, 409]);
    const after = (await request("")).data;
    expect(after.revision).toBe(before.revision + 1);
    expect(after.reviewCount).toBe(before.reviewCount + 1);
    const latestReview = (await request(`/reviews/${after.revision}`)).data;
    if (approval.status === 200) {
      expect(after.status).toBe("approved");
      expect(after.entries).toEqual(before.entries);
      expect(latestReview).toMatchObject({ action: "approve", entries: before.entries, totals: before.totals });
    } else {
      expect(after.status).toBe("draft");
      expect(after.entries[0].food).toBe("888.00");
      expect(latestReview.action).toBe("save");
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
    expect(after.reviewCount).toBe(before.reviewCount);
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
      return book.getWorksheet("Payroll")!;
    };
    const profile = (await salaryRequest("")).data.employees.find((e: { id: number }) => e.id === 1).profile;
    expect((await readFuture("2026-12")).entries).toEqual([]);
    expect((await readFuture("2026-12")).salaryDefaults["1"]).toEqual(profile);
    const template = await getTemplate("2026-12");
    expect(template.columnCount).toBe(3);
    expect(template.getCell("A2").value).toMatch(/^1 \|/);
    expect(template.getCell("B2").value).toBe("");
    const candidate = await previewFuture("2026-12", 0);
    expect(candidate.entries.find((e: PayrollEntry) => e.userId === 1)).toMatchObject({ salary: "3000.00", food: "200.00", other: profile.other });
    const response = await fetch(`${origin}/2026-12/commit`, { method: "POST", headers, body: JSON.stringify({ previewId: candidate.id }) });
    expect(response.status).toBe(200);
    const saved = await response.json();
    expect((await salaryRequest("/1", { revision: 2, requestId: randomUUID(), salary: "4000.00", food: "300.00", other: "250.00" })).status).toBe(200);
    expect((await readFuture("2026-12")).entries).toEqual(saved.entries);
    const refreshed = await previewFuture("2026-12", saved.revision);
    expect(refreshed.entries.find((e: PayrollEntry) => e.userId === 1)).toMatchObject({ salary: "3000.00", food: "200.00", other: profile.other });
    expect((await getTemplate("2026-12")).getCell("A2").value).toMatch(/^1 \|/);
    expect((await getTemplate("2026-12")).columnCount).toBe(3);
    expect((await previewFuture("2027-01", 0)).entries.find((e: PayrollEntry) => e.userId === 1)).toMatchObject({ salary: "4000.00", food: "300.00", other: "250.00" });
    const before = (await request("")).data;
    if (before.status === "draft") expect((await request("/approve", "POST", { revision: before.revision })).status).toBe(200);
    const locked = (await request("")).data;
    expect((await salaryRequest("/1", { revision: 3, requestId: randomUUID(), salary: "5000.00", food: "300.00", other: "350.00" })).status).toBe(200);
    expect((await request("")).data).toMatchObject({ status: "approved", revision: locked.revision, entries: locked.entries, totals: locked.totals });
    expect((await salaryRequest("/5", { revision: 0, requestId: randomUUID(), salary: "1000.00", food: "0.00", other: "0.00" })).status).toBe(200);
    // A salary profile must never override the explicit attendance-visibility flag.
    expect((await readFuture("2027-01")).employees.some((e: { id: number }) => e.id === 5)).toBe(false);
  });
  test("replacement import is previewed atomically, excludes omissions and preserves accounts, other months and attendance", async () => {
    const target = "2027-03";
    const initial: PayrollEntry[] = [1, 2].map(userId => ({
      userId, salary: "3000.00", food: "400.00", other: "200.00", days: [], calculationVersion: 2,
      monthlySummary: { overtimeHours: 0, absenceDays: 0 },
    }));
    await pool.query("INSERT INTO payroll_months(month,revision,entries,updated_by) VALUES($1,1,$2,1)", [target, JSON.stringify(initial)]);
    const untouched = async () => ({
      accounts: (await pool.query("SELECT * FROM users ORDER BY id")).rows,
      salaries: (await pool.query("SELECT * FROM employee_salaries ORDER BY user_id")).rows,
      events: (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows,
      sessions: (await pool.query("SELECT * FROM attendance_sessions ORDER BY id")).rows,
      months: (await pool.query("SELECT * FROM payroll_months WHERE month<>$1 ORDER BY month", [target])).rows,
    });
    const before = await untouched();
    const headers = { "X-Permissions": "admin", "X-Actor": "1", "Accept-Language": "en" };
    const call = async (suffix = "", body?: unknown) => {
      const response = await fetch(`${origin}/${target}${suffix}`, { method: body ? "POST" : "GET",
        headers: { ...headers, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    };
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await createMonthlyPayrollTemplate(target, [
      { id: 1, nameAr: "واحد", nameEn: "One", username: "one" },
      { id: 2, nameAr: "اثنان", nameEn: "Two", username: "two" },
    ], initial) as never);
    const sheet = book.getWorksheet("Payroll")!;
    sheet.spliceRows(3, 1); sheet.getCell("B2").value = 10.25; sheet.getCell("C2").value = 1.5;
    const importFile = async (base: number, grants = "admin", actor = "1") => {
      const form = new FormData(); form.append("revision", String(base));
      form.append("file", new Blob([new Uint8Array(await book.xlsx.writeBuffer())]), "summary.xlsx");
      const response = await fetch(`${origin}/${target}/import-preview`, { method: "POST",
        headers: { ...headers, "X-Permissions": grants, "X-Actor": actor }, body: form });
      return { status: response.status, data: await response.json() };
    };
    expect((await importFile(1, "view_payroll")).status).toBe(403);
    expect((await importFile(1, "admin", "0")).status).toBe(401);
    sheet.addRow(["2 | Two", 0, "bad"]);
    expect((await importFile(1)).status).toBe(400);
    expect((await call()).data.entries).toEqual(initial);
    sheet.spliceRows(3, 1); sheet.getCell("B2").value = ""; sheet.getCell("C2").value = "";
    expect((await importFile(1)).status).toBe(400);
    expect((await call()).data.revision).toBe(1);
    sheet.getCell("B2").value = 10.25; sheet.getCell("C2").value = 1.5;
    const first = await importFile(1), concurrent = await importFile(1);
    expect(first.status).toBe(200);
    expect(first.data.entries.map((entry: PayrollEntry) => entry.userId)).toEqual([1]);
    expect(first.data.changes).toEqual(expect.arrayContaining([expect.objectContaining({ userId: 2, after: "null" })]));
    expect((await call()).data.entries).toEqual(initial); // Preview cancellation needs no rollback.
    const saved = await call("/commit", { previewId: first.data.id });
    expect(saved.status).toBe(200);
    expect(saved.data.entries).toHaveLength(1);
    expect(saved.data.totals["1"].net).toBe("3637.81");
    expect((await call("/commit", { previewId: concurrent.data.id })).status).toBe(409);
    expect((await importFile(1)).status).toBe(409);
    await pool.query("UPDATE payroll_previews SET expires_at=now()-interval '1 hour' WHERE id=$1", [first.data.id]);
    expect((await call("/commit", { previewId: first.data.id })).data.revision).toBe(2);
    const approved = await call("/approve", { revision: 2 });
    expect(approved.status).toBe(200);
    expect((await importFile(3)).status).toBe(409);
    expect(await untouched()).toEqual(before);
    const review = (await pool.query("SELECT entries FROM payroll_reviews WHERE month=$1 AND action='save'", [target])).rows;
    expect(review).toHaveLength(1);
    expect(review[0].entries).toHaveLength(1);
  });
  test("editing one monthly row leaves unchanged historical colleagues on their saved calculation basis", async () => {
    const target = "2027-04";
    const legacy: PayrollEntry = { userId: 2, salary: "3000.00", food: "400.00", other: "200.00",
      days: monthDays(target).map((date, index) => day(date, 0, index === 0 ? "absent" : "rest")) };
    const summary: PayrollEntry = { userId: 1, salary: "3000.00", food: "400.00", other: "200.00", days: [],
      calculationVersion: 2, monthlySummary: { overtimeHours: 0, absenceDays: 0 } };
    await pool.query("INSERT INTO payroll_months(month,revision,entries,updated_by) VALUES($1,1,$2,1)", [target, JSON.stringify([summary, legacy])]);
    const headers = { "Content-Type": "application/json", "X-Permissions": "admin", "Accept-Language": "en" };
    const response = await fetch(`${origin}/${target}/preview`, { method: "POST", headers, body: JSON.stringify({
      revision: 1, kind: "manual", entries: [{ ...summary, monthlySummary: { overtimeHours: 1, absenceDays: 0 } }, legacy],
    }) });
    expect(response.status).toBe(200);
    const preview = await response.json();
    expect(preview.entries.find((entry: PayrollEntry) => entry.userId === 2).calculationVersion).toBeUndefined();
    expect(preview.totals["2"].net).toBe("3500.00");
    expect(preview.totals["1"].net).toBe("3621.25");
    const missingSalary = await fetch(`${origin}/${target}/preview`, { method: "POST", headers, body: JSON.stringify({
      revision: 1, kind: "manual", entries: [{ ...summary, salary: "0.00" }],
    }) });
    expect(missingSalary.status).toBe(400);
  });
  test("attendance visibility hides past and new payroll everywhere without deleting hidden snapshots", async () => {
    const target = "2077-06";
    const rows: PayrollEntry[] = [1, 2].map(userId => ({
      userId, salary: "3000.00", food: "400.00", other: "200.00", days: [], calculationVersion: 2,
      monthlySummary: { overtimeHours: userId, absenceDays: userId },
    }));
    await pool.query("INSERT INTO payroll_months(month,revision,entries,updated_by) VALUES($1,1,$2,1)", [target, JSON.stringify(rows)]);
    await pool.query("INSERT INTO payroll_reviews(month,revision,action,actor_id,entries,totals) VALUES($1,1,'save',1,$2,$3)",
      [target, JSON.stringify(rows), JSON.stringify(payrollTotals(rows, target))]);
    const call = async (suffix = "", body?: unknown) => {
      const response = await fetch(`${origin}/${target}${suffix}`, { method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", "Accept-Language": "en", "X-Permissions": "admin" },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    };
    try {
      const stale = await call("/preview", { revision: 1, kind: "manual", entries: rows });
      expect(stale.status).toBe(200);
      await pool.query("UPDATE users SET include_in_attendance=false WHERE id=2");
      const hidden = await call();
      expect(hidden.body.entries.map((row: PayrollEntry) => row.userId)).toEqual([1]);
      expect(hidden.body.employees.some((user: { id: number }) => user.id === 2)).toBe(false);
      expect(hidden.body.salaryDefaults["2"]).toBeUndefined();
      expect(Object.keys(hidden.body.totals)).toEqual(["1"]);
      expect(hidden.body.reviewCount).toBe(1);
      const hiddenReview = await call("/reviews/1");
      expect(hiddenReview.status).toBe(200);
      expect(hiddenReview.body.entries.map((row: PayrollEntry) => row.userId)).toEqual([1]);
      expect(Object.keys(hiddenReview.body.totals)).toEqual(["1"]);
      expect((await call("/report")).body.entries.map((row: PayrollEntry) => row.userId)).toEqual([1]);
      expect((await call("/payslips/2")).status).toBe(404);
      expect((await call("/preview", { revision: 1, kind: "manual", entries: rows })).status).toBe(400);
      expect((await call("/commit", { previewId: stale.body.id })).status).toBe(409);
      const hiddenBook = new ExcelJS.Workbook();
      await hiddenBook.xlsx.load(await createMonthlyPayrollTemplate(target,
        [{ id: 2, nameAr: null, nameEn: "synthetic2", username: "synthetic2" }], [rows[1]]) as never);
      const hiddenFile = new FormData(); hiddenFile.append("revision", "1");
      hiddenFile.append("file", new Blob([new Uint8Array(await hiddenBook.xlsx.writeBuffer())]), "hidden.xlsx");
      const hiddenImport = await fetch(`${origin}/${target}/import-preview`, {
        method: "POST", headers: { "X-Permissions": "admin", "Accept-Language": "en" }, body: hiddenFile,
      });
      expect(hiddenImport.status).toBe(400);
      const attendance = await call("/preview", { revision: 1, kind: "attendance", replaceManual: true });
      expect(attendance.status).toBe(200);
      expect(attendance.body.entries.some((row: PayrollEntry) => row.userId === 2)).toBe(false);
      for (const path of ["/excel", "/reviews/1/excel", "/template"]) {
        const response = await fetch(`${origin}/${target}${path}`, { headers: { "X-Permissions": "admin", "Accept-Language": "en" } });
        expect(response.status).toBe(200);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()) as never);
        expect(JSON.stringify(workbook.model)).not.toContain("synthetic2");
      }
      const empty = await call("/preview", { revision: 1, kind: "manual", entries: [] });
      expect(empty.status).toBe(200);
      expect((await call("/commit", { previewId: empty.body.id })).body.entries).toEqual([]);
      expect((await pool.query("SELECT entries FROM payroll_months WHERE month=$1", [target])).rows[0].entries).toEqual([rows[1]]);
      expect((await pool.query("SELECT entries FROM payroll_reviews WHERE month=$1 AND revision=1", [target])).rows[0].entries).toEqual(rows);
      await pool.query("UPDATE users SET include_in_attendance=true WHERE id=2");
      expect((await call()).body.entries).toEqual([rows[1]]);
      const historicalReview = await call("/reviews/1");
      expect(historicalReview.body.entries).toEqual(rows);
    } finally {
      await pool.query("UPDATE users SET include_in_attendance=true WHERE id=2");
    }
  });
  test("audited adjustments require reason, bind actor, survive recalculate and freeze on approval", async () => {
    const target = "2028-04";
    const call = async (suffix = "", body?: unknown, permissions = "manage_payroll", actor = 1) => {
      const response = await fetch(`${origin}/${target}${suffix}`, { method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", "Accept-Language": "en", "X-Permissions": permissions, "X-Actor": String(actor) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    };
    const initial = await call("/preview", { revision: 0, kind: "manual", entries: [{ ...fullEntry(),
      days: [], monthlySummary: { overtimeHours: 0, absenceDays: 0 }, salary: "3000", food: "400", other: "200" }] });
    expect(initial.status).toBe(200);
    let saved = (await call("/commit", { previewId: initial.data.id })).data;
    const reward = { revision: saved.revision, userId: 1, type: "reward_overtime", unit: "hours", amount: 2, reason: "Synthetic reward" };
    expect((await call("/adjustment-preview", { ...reward, reason: "" })).status).toBe(400);
    expect((await call("/adjustment-preview", { ...reward, actorId: 999 })).status).toBe(400);
    expect((await call("/adjustment-preview", reward, "view_payroll")).status).toBe(403);
    const preview = await call("/adjustment-preview", reward);
    expect(preview.status).toBe(200);
    expect(preview.data.entries[0].adjustments[0]).toMatchObject({ actorId: 1, amount: 2, reason: reward.reason });
    expect(preview.data.totals["1"]).toMatchObject({ overtime: "42.50", net: "3642.50" });
    saved = (await call("/commit", { previewId: preview.data.id })).data;
    // Server ignores attempts to edit or remove an existing audit event through generic inputs.
    const forged = await call("/preview", { revision: saved.revision, kind: "manual",
      entries: [{ ...saved.entries[0], adjustments: [] }] });
    expect(forged.data.entries[0].adjustments).toEqual(saved.entries[0].adjustments);
    const deduction = await call("/adjustment-preview", { ...reward, revision: saved.revision,
      type: "deduction_absence", amount: 0.5, unit: "days", reason: "Synthetic deduction" }, "manage_payroll", 2);
    expect(deduction.data.totals["1"]).toMatchObject({ overtime: "42.50", deduction: "60.00", net: "3582.50" });
    saved = (await call("/commit", { previewId: deduction.data.id }, "manage_payroll", 2)).data;
    const recalculated = await call("/preview", { revision: saved.revision, kind: "attendance", replaceManual: true });
    expect(recalculated.status).toBe(200);
    expect(recalculated.data.entries.find((entry: PayrollEntry) => entry.userId === 1).adjustments).toEqual(saved.entries[0].adjustments);
    expect((await call("/approve", { revision: saved.revision }, "manage_payroll")).status).toBe(403);
    const locked = await call("/approve", { revision: saved.revision }, "view_payroll,approve_payroll");
    expect(locked.status).toBe(200);
    const frozen = structuredClone(locked.data);
    await pool.query("UPDATE system_settings SET setting_value='2.00' WHERE setting_key='overtime_factor'");
    expect((await call()).data.totals).toEqual(frozen.totals);
    expect((await call("/adjustment-preview", { ...reward, revision: frozen.revision })).status).toBe(409);
    expect((await call("/reopen", { revision: frozen.revision, reason: "Audited reopening" }, "view_payroll,approve_payroll")).status).toBe(403);
    const reopened = await call("/reopen", { revision: frozen.revision, reason: "Audited reopening" }, "view_payroll,reopen_payroll");
    expect(reopened.status).toBe(200);
    expect(reopened.data.entries).toEqual(frozen.entries);
    expect((await call(`/reviews/${reopened.data.revision}`, undefined, "view_payroll")).data)
      .toMatchObject({ action: "reopen", actorId: 1, reason: "Audited reopening", entries: frozen.entries });
    await pool.query("UPDATE system_settings SET setting_value='1.50' WHERE setting_key='overtime_factor'");
    await pool.query("DELETE FROM system_settings WHERE setting_key='attendance_session_policy'");
    const missing = await call("/approve", { revision: reopened.data.revision }, "admin");
    expect(missing.status).toBe(409);
    expect(missing.data.message).toMatch(/configuration/);
    await pool.query(`INSERT INTO system_settings VALUES ('attendance_session_policy',
      '{"maxSessionMinutes":900,"basicWindowMinutes":480,"basicBreakMinutes":60,"dailyBasicHours":8,"geofenceEnabled":false,"centerLat":null,"centerLng":null,"radiusMeters":300}')`);
  });
  test("historical financial snapshots stay unchanged; new summaries save, replay and approve without daily attendance", async () => {
    const target = "2027-02";
    const legacy: PayrollEntry = { userId: 1, salary: "3000.00", food: "400.00", other: "200.00",
      days: monthDays(target).map((date, i) => day(date, 0, i === 0 ? "absent" : "rest")) };
    await pool.query("INSERT INTO payroll_months(month,revision,entries,updated_by) VALUES($1,5,$2,1)", [target, JSON.stringify([legacy])]);
    const events = (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows;
    const call = async (suffix = "", body?: unknown) => {
      const response = await fetch(`${origin}/${target}${suffix}`, { method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", "Accept-Language": "en", "X-Permissions": "admin", "X-Actor": "1" },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      expect(response.status).toBe(200); return response.json();
    };
    expect((await call()).totals["1"].net).toBe("3500.00");
    const approvalResponse = await fetch(`${origin}/${target}/approve`, { method: "POST",
      headers: { "Content-Type": "application/json", "X-Permissions": "admin" }, body: JSON.stringify({ revision: 5 }) });
    expect(approvalResponse.status).toBe(409);
    // An existing approved historical snapshot remains readable without recomputing.
    await pool.query("UPDATE payroll_months SET status='approved' WHERE month=$1", [target]);
    const approved = await call();
    expect(approved.entries[0]).toEqual(legacy);
    expect(approved.totals["1"].net).toBe("3500.00");
    const opened = await call("/reopen", { revision: approved.revision, reason: "Explicit import review" });
    expect(opened.totals["1"].net).toBe("3500.00");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await createMonthlyPayrollTemplate(target, [{ id: 1, nameAr: null, nameEn: "Synthetic", username: "test" }], [legacy]) as never);
    book.getWorksheet("Payroll")!.getCell("B2").value = 10;
    book.getWorksheet("Payroll")!.getCell("C2").value = 2;
    const form = new FormData(); form.append("revision", String(opened.revision));
    form.append("file", new Blob([new Uint8Array(await book.xlsx.writeBuffer())]), "summary.xlsx");
    const response = await fetch(`${origin}/${target}/import-preview`, { method: "POST", headers: { "X-Permissions": "admin", "X-Actor": "1" }, body: form });
    expect(response.status).toBe(200);
    const preview = await response.json();
    expect(preview.totals["1"].net).toBe("3572.50");
    expect((await call()).totals["1"].net).toBe("3500.00");
    const saved = await call("/commit", { previewId: preview.id });
    await pool.query("UPDATE payroll_previews SET expires_at=now()-interval '1 hour' WHERE id=$1", [preview.id]);
    expect((await call("/commit", { previewId: preview.id })).revision).toBe(saved.revision);
    const locked = await call("/approve", { revision: saved.revision });
    expect(locked.totals["1"]).toMatchObject({ net: "3572.50", ready: true, pending: 0 });
    expect(locked.entries[0].days).toEqual(legacy.days);
    expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(events);
  });
  test("salary mismatch alert compares legacy missing other, respects read/attendance permissions, and leaves approved months untouched", async () => {
    const target = "2028-07";
    const legacyWithoutOther: PayrollEntry = {
      userId: 1,
      salary: "2400.00",
      food: "200.00",
      days: monthDays(target).map(date => day(date, 0, "rest")),
    };
    const matchingEntry: PayrollEntry = {
      userId: 2,
      salary: "3000.00",
      food: "400.00",
      other: "100.00",
      days: monthDays(target).map(date => day(date, 0, "rest")),
    };
    await pool.query(
      "INSERT INTO payroll_months(month,revision,status,entries,updated_by) VALUES($1,3,'approved',$2,1)",
      [target, JSON.stringify([legacyWithoutOther, matchingEntry])],
    );
    await pool.query(
      `INSERT INTO employee_salaries(user_id,salary,food,other,revision,last_request_id,updated_by)
       VALUES (1,'2400.00','200.00','0.00',1,$1,1), (2,'3000.00','400.00','100.00',1,$2,1)
       ON CONFLICT (user_id) DO UPDATE SET salary=EXCLUDED.salary, food=EXCLUDED.food, other=EXCLUDED.other, revision=employee_salaries.revision+1`,
      [randomUUID(), randomUUID()],
    );
    const readAs = async (permissions: string, language = "ar") => {
      const response = await fetch(`${origin}/${target}`, {
        headers: { "X-Permissions": permissions, "Accept-Language": language },
      });
      return { status: response.status, body: await response.json() };
    };
    try {
      // Missing `other` in legacy entry equals 0.00, so zero register `other` produces no mismatch.
      const zeroOther = await readAs("view_payroll", "ar");
      expect(zeroOther.status).toBe(200);
      expect(zeroOther.body.salaryMismatches).toEqual([]);
      const frozenTotals = structuredClone(zeroOther.body.totals);

      // Change current salary register for employee 1: basic and other allowance now differ.
      await pool.query(
        "UPDATE employee_salaries SET salary='2750.00', food='250.00', other='175.50', revision=revision+1 WHERE user_id=1",
      );

      // Attendance-only permissions must never fetch payroll or colleague salary comparisons.
      for (const attendancePerm of ["view_hr", "manage_hr", "view_attendance"]) {
        const denied = await readAs(attendancePerm, "en");
        expect(denied.status).toBe(403);
        expect(denied.body.salaryDefaults).toBeUndefined();
        expect(denied.body.salaryMismatches).toBeUndefined();
      }

      // Read-only payroll permission sees the mismatch comparison without any mutation.
      const readonlyView = await readAs("view_payroll", "en");
      expect(readonlyView.status).toBe(200);
      expect(readonlyView.body.status).toBe("approved");
      expect(readonlyView.body.revision).toBe(3);
      expect(readonlyView.body.entries).toEqual([legacyWithoutOther, matchingEntry]);
      expect(readonlyView.body.totals).toEqual(frozenTotals);
      expect(readonlyView.body.salaryMismatches).toEqual([{
        userId: 1,
        fields: [
          { field: "salary", entryAmount: "2400.00", currentAmount: "2750.00" },
          { field: "food", entryAmount: "200.00", currentAmount: "250.00" },
          { field: "other", entryAmount: "0.00", currentAmount: "175.50" },
        ],
      }]);

      // Hidden employee must not leak into salaryMismatches.
      await pool.query("UPDATE users SET include_in_attendance=false WHERE id=1");
      const hiddenView = await readAs("manage_payroll", "ar");
      expect(hiddenView.status).toBe(200);
      expect(hiddenView.body.salaryMismatches).toEqual([]);
      expect(hiddenView.body.salaryDefaults["1"]).toBeUndefined();
    } finally {
      await pool.query("UPDATE users SET include_in_attendance=true WHERE id=1");
    }
  });
  test("paginates financial reviews on demand for heavy synthetic months without loading history on attendance pull or Excel template", async () => {
    const target = "2078-05";
    const employeeCount = 60;
    const reviewCount = 65;
    const baseUserId = 5000;
    const syntheticUserIds = Array.from({ length: employeeCount }, (_, idx) => baseUserId + idx);
    const dates = monthDays(target);
    const buildEntries = (rev: number): PayrollEntry[] =>
      syntheticUserIds.map((userId, idx) => ({
        userId,
        salary: `${3000 + idx * 10 + (rev % 5)}.00`,
        food: "400.00",
        other: "100.00",
        calculationVersion: 3,
        ruleSnapshot: { monthlyDays: 30, dailyBasicHours: 8, overtimeMultiplier: 0.5 },
        days: dates.map((date, dayIdx) => ({
          date,
          status: dayIdx % 7 === 4 ? "rest" : "worked",
          minutes: dayIdx % 7 === 4 ? 0 : 480 + ((rev + idx) % 3) * 30,
          source: "attendance",
          note: "",
          scheduled: true,
        })),
      }));

    const originalAttendance = (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows;
    const originalSessions = (await pool.query("SELECT * FROM attendance_sessions ORDER BY id")).rows;
    const captureQueries = async <T>(fn: () => Promise<T>): Promise<{ result: T; queries: string[] }> => {
      const queries: string[] = [];
      const originalQuery = pool.query.bind(pool);
      const spy = jest.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => {
        const first = args[0];
        const text = typeof first === "string" ? first : (first as { text?: string } | undefined)?.text ?? "";
        queries.push(text);
        return (originalQuery as (...params: unknown[]) => unknown)(...args);
      }) as typeof pool.query);
      try {
        const result = await fn();
        return { result, queries };
      } finally {
        spy.mockRestore();
      }
    };

    try {
      const managerActorId = baseUserId + employeeCount;
      for (const userId of syntheticUserIds) {
        await pool.query(
          "INSERT INTO users(id,username,display_name,display_name_ar,status,include_in_attendance) VALUES($1,$2,$3,$4,'active',true)",
          [userId, `heavy_${userId}`, `Heavy Employee ${userId}`, `موظف اصطناعي ${userId}`],
        );
      }
      await pool.query(
        "INSERT INTO users(id,username,display_name,display_name_ar,status,include_in_attendance) VALUES($1,$2,$3,$4,'active',false)",
        [managerActorId, "finance_mgr", "Finance Manager", "المدير المالي"],
      );
      const latestEntries = buildEntries(reviewCount);
      const rev1Entries = buildEntries(1);
      const rev1Totals = payrollTotals(rev1Entries, target);
      const rev33Entries = buildEntries(33);
      const rev33Totals = payrollTotals(rev33Entries, target);
      const latestTotals = payrollTotals(latestEntries, target);

      await pool.query(
        "INSERT INTO payroll_months(month,revision,status,entries,updated_by) VALUES($1,$2,'draft',$3,1)",
        [target, reviewCount, JSON.stringify(latestEntries)],
      );
      for (let rev = 1; rev <= reviewCount; rev++) {
        const revEntries = rev === 1 ? rev1Entries : rev === 33 ? rev33Entries : rev === reviewCount ? latestEntries : rev1Entries;
        const revTotals = rev === 1 ? rev1Totals : rev === 33 ? rev33Totals : rev === reviewCount ? latestTotals : rev1Totals;
        const action = rev % 15 === 0 ? "approve" : rev % 15 === 1 && rev > 1 ? "reopen" : "save";
        const actorId = action === "save" ? 1 : managerActorId;
        const reason = action === "reopen" ? `Synthetic reopen ${rev}` : "";
        await pool.query(
          "INSERT INTO payroll_reviews(month,revision,action,actor_id,reason,entries,totals) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [target, rev, action, actorId, reason, JSON.stringify(revEntries), JSON.stringify(revTotals)],
        );
      }

      // 1. Month read returns reviewCount only, never full review entries/totals, and stays small.
      const monthCapture = await captureQueries(async () => {
        const res = await fetch(`${origin}/${target}`, {
          headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
        });
        const text = await res.text();
        return { status: res.status, text, body: JSON.parse(text) };
      });
      expect(monthCapture.result.status).toBe(200);
      expect(monthCapture.result.body.reviewCount).toBe(reviewCount);
      expect(monthCapture.result.body.reviews).toBeUndefined();
      expect(monthCapture.result.body.entries).toHaveLength(employeeCount);
      expect(monthCapture.result.body.totals[String(baseUserId)]).toEqual(latestTotals[String(baseUserId)]);
      const reviewQueriesOnMonth = monthCapture.queries.filter(q => /payroll_reviews/i.test(q));
      expect(reviewQueriesOnMonth.length).toBeLessThanOrEqual(1);
      for (const query of reviewQueriesOnMonth) {
        expect(query).toMatch(/count\(\*\)/i);
        expect(query).not.toMatch(/entries|totals/i);
      }

      // 2. Paginated review listing returns lightweight summaries only, ordered newest-first with strict bounds.
      const page1Capture = await captureQueries(async () => {
        const res = await fetch(`${origin}/${target}/reviews`, {
          headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
        });
        return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
      });
      expect(page1Capture.result.status).toBe(200);
      expect(page1Capture.result.cache).toBe("private, no-store");
      expect(page1Capture.result.body).toMatchObject({
        month: target, action: null, total: reviewCount, limit: 20, offset: 0, hasMore: true,
      });
      expect(page1Capture.result.body.reviews).toHaveLength(20);
      expect(page1Capture.result.body.reviews[0]).toMatchObject({
        revision: 65,
        action: "save",
        actorId: 1,
        actorNameAr: null,
        actorNameEn: null,
        actorUsername: "synthetic1",
      });
      expect(page1Capture.result.body.reviews[19].revision).toBe(46);
      // Manager actor (even with include_in_attendance=false) resolves bilingual display names.
      const approveRowOnPage1 = page1Capture.result.body.reviews.find((r: { revision: number }) => r.revision === 60);
      expect(approveRowOnPage1).toMatchObject({
        revision: 60,
        action: "approve",
        actorId: managerActorId,
        actorNameAr: "المدير المالي",
        actorNameEn: "Finance Manager",
        actorUsername: "finance_mgr",
      });
      for (const summary of page1Capture.result.body.reviews) {
        expect(summary.entries).toBeUndefined();
        expect(summary.totals).toBeUndefined();
      }
      for (const query of page1Capture.queries.filter(q => /payroll_reviews/i.test(q))) {
        expect(query).not.toMatch(/\bentries\b|\btotals\b/i);
      }

      // Action filtering preserves lightweight SQL, localized actor names, and accurate pagination.
      const approveCapture = await captureQueries(async () => {
        const res = await fetch(`${origin}/${target}/reviews?action=approve`, {
          headers: { "X-Permissions": "view_payroll", "Accept-Language": "ar" },
        });
        return { status: res.status, body: await res.json() };
      });
      expect(approveCapture.result.status).toBe(200);
      expect(approveCapture.result.body).toMatchObject({
        month: target, action: "approve", total: 4, limit: 20, offset: 0, hasMore: false,
      });
      expect(approveCapture.result.body.reviews.map((r: { revision: number }) => r.revision)).toEqual([60, 45, 30, 15]);
      for (const summary of approveCapture.result.body.reviews) {
        expect(summary).toMatchObject({
          action: "approve",
          actorId: managerActorId,
          actorNameAr: "المدير المالي",
          actorNameEn: "Finance Manager",
          actorUsername: "finance_mgr",
        });
        expect(summary.entries).toBeUndefined();
        expect(summary.totals).toBeUndefined();
      }
      for (const query of approveCapture.queries.filter(q => /payroll_reviews/i.test(q))) {
        expect(query).not.toMatch(/\bentries\b|\btotals\b/i);
      }

      const reopenPage1 = await (await fetch(`${origin}/${target}/reviews?action=reopen&limit=2&offset=0`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      })).json();
      expect(reopenPage1).toMatchObject({
        month: target, action: "reopen", total: 4, limit: 2, offset: 0, hasMore: true,
      });
      expect(reopenPage1.reviews.map((r: { revision: number }) => r.revision)).toEqual([61, 46]);
      expect(reopenPage1.reviews[0]).toMatchObject({
        actorId: managerActorId,
        actorNameAr: "المدير المالي",
        actorNameEn: "Finance Manager",
        actorUsername: "finance_mgr",
      });

      const reopenPage2 = await (await fetch(`${origin}/${target}/reviews?action=reopen&limit=2&offset=2`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      })).json();
      expect(reopenPage2).toMatchObject({
        month: target, action: "reopen", total: 4, limit: 2, offset: 2, hasMore: false,
      });
      expect(reopenPage2.reviews.map((r: { revision: number }) => r.revision)).toEqual([31, 16]);

      const savePageLast = await (await fetch(`${origin}/${target}/reviews?action=save&limit=20&offset=40`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      })).json();
      expect(savePageLast).toMatchObject({
        month: target, action: "save", total: 57, limit: 20, offset: 40, hasMore: false,
      });
      expect(savePageLast.reviews).toHaveLength(17);
      expect(savePageLast.reviews.every((r: { action: string }) => r.action === "save")).toBe(true);

      const pageLast = await (await fetch(`${origin}/${target}/reviews?limit=20&offset=60`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      })).json();
      expect(pageLast).toMatchObject({ total: reviewCount, limit: 20, offset: 60, hasMore: false });
      expect(pageLast.reviews.map((r: { revision: number }) => r.revision)).toEqual([5, 4, 3, 2, 1]);

      const pageMax = await (await fetch(`${origin}/${target}/reviews?limit=50&offset=0`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      })).json();
      expect(pageMax.reviews).toHaveLength(50);
      expect(pageMax.hasMore).toBe(true);

      const pagePastEnd = await (await fetch(`${origin}/${target}/reviews?limit=20&offset=100`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      })).json();
      expect(pagePastEnd).toMatchObject({ total: reviewCount, offset: 100, hasMore: false, reviews: [] });

      for (const badQuery of ["limit=0", "limit=-5", "limit=51", "limit=abc", "offset=-1", "offset=abc", "offset=1000001", "action=invalid", "action=SAVE", "action="]) {
        const res = await fetch(`${origin}/${target}/reviews?${badQuery}`, {
          headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
        });
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.message).not.toMatch(/[\u0600-\u06ff]/);
      }

      // 3. Single-review detail loads full immutable entries & totals on demand, with actor name.
      const detailRes = await fetch(`${origin}/${target}/reviews/33`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      });
      expect(detailRes.status).toBe(200);
      expect(detailRes.headers.get("cache-control")).toBe("private, no-store");
      const detail = await detailRes.json();
      expect(detail).toMatchObject({
        revision: 33,
        action: "save",
        actorId: 1,
        actorNameAr: null,
        actorNameEn: null,
        actorUsername: "synthetic1",
      });
      expect(detail.entries).toEqual(rev33Entries);
      expect(detail.totals).toEqual(rev33Totals);

      const managerDetailRes = await fetch(`${origin}/${target}/reviews/60`, {
        headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
      });
      expect(managerDetailRes.status).toBe(200);
      expect(await managerDetailRes.json()).toMatchObject({
        revision: 60,
        action: "approve",
        actorId: managerActorId,
        actorNameAr: "المدير المالي",
        actorNameEn: "Finance Manager",
        actorUsername: "finance_mgr",
      });

      expect((await fetch(`${origin}/${target}/reviews/0`, { headers: { "X-Permissions": "view_payroll" } })).status).toBe(400);
      expect((await fetch(`${origin}/${target}/reviews/abc`, { headers: { "X-Permissions": "view_payroll" } })).status).toBe(400);
      expect((await fetch(`${origin}/${target}/reviews/999`, { headers: { "X-Permissions": "view_payroll" } })).status).toBe(404);

      // 4. Attendance pull preview and Excel template download never touch payroll_reviews.
      const attendanceCapture = await captureQueries(async () => {
        const res = await fetch(`${origin}/${target}/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Permissions": "manage_payroll", "X-Actor": "1", "Accept-Language": "en" },
          body: JSON.stringify({ revision: reviewCount, kind: "attendance", replaceManual: false }),
        });
        return { status: res.status, body: await res.json() };
      });
      expect(attendanceCapture.result.status).toBe(200);
      expect(attendanceCapture.queries.filter(q => /payroll_reviews/i.test(q))).toEqual([]);

      const templateCapture = await captureQueries(async () => {
        const res = await fetch(`${origin}/${target}/template`, {
          headers: { "X-Permissions": "view_payroll", "Accept-Language": "en" },
        });
        return { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
      });
      expect(templateCapture.result.status).toBe(200);
      expect(templateCapture.result.bytes).toBeGreaterThan(1000);
      expect(templateCapture.queries.filter(q => /payroll_reviews/i.test(q))).toEqual([]);

      // 5. Permission parity matches GET /:month on both new endpoints.
      for (const path of ["/reviews", "/reviews/33"]) {
        expect((await fetch(`${origin}/${target}${path}`, { headers: { "X-Actor": "0", "X-Permissions": "admin" } })).status).toBe(401);
        for (const deniedPerm of ["", "manage_hr", "manage_attendance", "approve_payroll", "reopen_payroll"]) {
          expect((await fetch(`${origin}/${target}${path}`, { headers: { "X-Permissions": deniedPerm } })).status).toBe(403);
        }
        for (const allowedPerm of ["view_payroll", "manage_payroll", "admin"]) {
          const allowed = await fetch(`${origin}/${target}${path}`, { headers: { "X-Permissions": allowedPerm } });
          expect(allowed.status).toBe(200);
          expect(allowed.headers.get("cache-control")).toBe("private, no-store");
        }
      }

      // 6. Stored reviews and attendance records remain completely intact and unmodified.
      expect((await pool.query("SELECT count(*)::int AS c FROM payroll_reviews WHERE month=$1", [target])).rows[0].c).toBe(reviewCount);
      expect((await pool.query("SELECT entries FROM payroll_reviews WHERE month=$1 AND revision=33", [target])).rows[0].entries).toEqual(rev33Entries);
      expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(originalAttendance);
      expect((await pool.query("SELECT * FROM attendance_sessions ORDER BY id")).rows).toEqual(originalSessions);
    } finally {
      await pool.query("DELETE FROM payroll_previews WHERE month=$1", [target]);
      await pool.query("DELETE FROM payroll_reviews WHERE month=$1", [target]);
      await pool.query("DELETE FROM payroll_months WHERE month=$1", [target]);
      await pool.query("DELETE FROM users WHERE id >= $1", [baseUserId]);
    }
  });
});

describe("payroll salary mismatch helper and bilingual alert", () => {
  const profile = (overrides: Partial<SalaryProfile> = {}): SalaryProfile => ({
    userId: 1,
    salary: "3000.00",
    food: "400.00",
    other: "0.00",
    revision: 1,
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  });

  test("normalizes decimal text and treats missing legacy other as zero", () => {
    const legacyEntry: PayrollEntry = { userId: 1, salary: "3000", food: "400", days: [] };
    expect(findPayrollSalaryMismatches([legacyEntry], { "1": profile() })).toEqual([]);
    expect(findPayrollSalaryMismatches([legacyEntry], { "1": profile({ other: "150.25" }) })).toEqual([{
      userId: 1,
      fields: [{ field: "other", entryAmount: "0.00", currentAmount: "150.25" }],
    }]);
    expect(findPayrollSalaryMismatches([{ ...legacyEntry, userId: 99 }], { "1": profile() })).toEqual([]);
  });

  test("renders bilingual comparison with both amounts and no automatic mutation buttons", () => {
    const mismatches = findPayrollSalaryMismatches(
      [{ userId: 1, salary: "2400.00", food: "200.00", days: [] }],
      { "1": profile({ salary: "2750.00", food: "200.00", other: "175.50" }) },
    );
    const numEn = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
    const money = (value: string | number | undefined) => value === undefined ? "—" : numEn.format(Number(value));

    const arHtml = renderToStaticMarkup(React.createElement(PayrollSalaryMismatchAlert, {
      mismatches,
      approved: false,
      tx: (arabic) => arabic,
      number: numEn,
      money,
      employeeName: () => "أحمد علي",
    }));
    expect(arHtml).toContain("أحمد علي");
    expect(arHtml).toContain("2,400");
    expect(arHtml).toContain("2,750");
    expect(arHtml).toContain("175.5");
    expect(arHtml).toContain("لا تُعدَّل تلقائيًا");
    expect(arHtml).not.toContain("<button");

    const enHtml = renderToStaticMarkup(React.createElement(PayrollSalaryMismatchAlert, {
      mismatches,
      approved: true,
      tx: (_arabic, english) => english,
      number: numEn,
      money,
      employeeName: () => "Ahmad Ali",
    }));
    expect(enHtml).toContain("Ahmad Ali");
    expect(enHtml).toContain("2,400");
    expect(enHtml).toContain("2,750");
    expect(enHtml).toContain("175.5");
    expect(enHtml).toContain("approved and locked");
    expect(enHtml).not.toMatch(/[\u0600-\u06ff]/);
    expect(enHtml).not.toContain("<button");
  });
});
