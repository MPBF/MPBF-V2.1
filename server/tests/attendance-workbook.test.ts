import { jest, describe, test, expect, beforeAll, beforeEach, afterAll } from "@jest/globals";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import express from "express";
import ExcelJS from "exceljs";
jest.mock("../db", () => {
  const { Pool } = require("pg"), { drizzle } = require("drizzle-orm/node-postgres");
  const url = process.env.ATTENDANCE_WORKBOOK_TEST_DATABASE_URL;
  if (!url || !/^postgresql:\/\/[^/]*127\.0\.0\.1:55438\/attendance_workbook_test$/.test(url)) throw Error("Disposable attendance database required.");
  const pool = new Pool({ connectionString: url }); return { pool, db: drizzle(pool) };
});
jest.mock("../auth", () => ({
  requireAnyPermission: (...keys: string[]) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!req.user) return res.status(401).json({ message: "يرجى تسجيل الدخول." });
    if (!req.user.permissions.some(key => [...keys, "*"].includes(key))) return res.status(403).json({ message: "غير مصرح" });
    next();
  },
}));
import { pool } from "../db";
import router from "../attendance-workbook";
import hrRouter from "../hr";
import { readAttendanceScope } from "../attendance-workbook-store";
import { attendanceWorkbookRows, createAttendanceWorkbook, parseAttendanceRows } from "../attendance-workbook-excel";
import type { AttendanceWorkbookPreview } from "../../shared/attendance-workbook";
const month = "2026-11", scope = { month, userId: 1 };
const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
const branding = { nameAr: "مصنع تجريبي", nameEn: "Synthetic Factory", logo };
let server: Server, url: string;
const auth = { "x-test-role": "manage_attendance" };
async function bookFor(userId = 1) {
  const { snapshots } = await readAttendanceScope({ month, userId });
  const book = new ExcelJS.Workbook(); await book.xlsx.load(await createAttendanceWorkbook(month, snapshots, branding) as never); return book;
}
function rowFor(book: ExcelJS.Workbook, day: string) {
  let found!: ExcelJS.Row;
  book.getWorksheet("Attendance")!.eachRow((row, index) => { if (index > 1 && row.getCell(3).value === day) found = row; });
  if (!found) throw Error(`Missing ${day}`); return found;
}
async function preview(book: ExcelJS.Workbook, query = "month=2026-11&user_id=1") {
  const form = new FormData(); form.append("file", new Blob([new Uint8Array(await book.xlsx.writeBuffer())]), "attendance.xlsx");
  const response = await fetch(`${url}/preview?${query}`, { method: "POST", headers: auth, body: form });
  const body = await response.json() as AttendanceWorkbookPreview;
  expect(response.status).toBe(200); return body;
}
async function commit(id: string, role = "manage_attendance") {
  return fetch(`${url}/commit`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-role": role }, body: JSON.stringify({ previewId: id }) });
}
beforeAll(async () => {
  process.env.SESSION_SECRET = "synthetic-attendance-workbook-test-key";
  await pool.query(`CREATE TABLE users(id integer PRIMARY KEY,display_name_ar text,display_name text,username text,
    status text,include_in_attendance boolean,is_system_user boolean,section_id text);
    CREATE TABLE company_profile(id serial PRIMARY KEY,name text,name_ar text,address text,tax_number text,phone text,email text,
    logo_url text,working_hours_per_day integer,default_language text,letter_header_image_url text,letter_footer_image_url text,
    letter_footer_text text,letter_default_signatures jsonb);
    CREATE TABLE system_settings(id serial PRIMARY KEY,setting_key text UNIQUE,setting_value text,setting_type text,description text,
      is_editable boolean DEFAULT true,updated_by integer,updated_at timestamptz DEFAULT now());
    CREATE TABLE administrative_requests(id integer PRIMARY KEY,user_id integer,status text,type text,leave_start_date date,leave_end_date date);
    CREATE TABLE sections(id text PRIMARY KEY,name text,name_ar text);
    CREATE TABLE payroll_months(month text PRIMARY KEY,entries jsonb);
    INSERT INTO payroll_months VALUES('2026-11','[{"approved":"unchanged"}]');
    INSERT INTO company_profile(name,name_ar) VALUES('Synthetic Factory','مصنع تجريبي');
    INSERT INTO system_settings(setting_key,setting_value) VALUES('company_logo_data_url','${logo}');
    INSERT INTO users VALUES(1,'موظف تجريبي','Synthetic employee','one','active',true,false,'A'),
      (2,'موظف آخر','Other employee','two','active',true,false,'B'),
      (3,'سابق','Past employee','three','inactive',true,false,'B'),
      (4,'نظام','System','bot','active',true,true,'A'),
      (99,'مدير','Manager','manager','active',false,false,'A');
    CREATE TABLE attendance_events(id serial PRIMARY KEY,user_id integer NOT NULL REFERENCES users(id),action text,
      occurred_at timestamptz,latitude numeric,longitude numeric,accuracy numeric);`);
  for (const file of ["0002_hr_attendance_audit.sql", "0003_shift_definitions.sql", "0003_attendance_sessions.sql"]) {
    await pool.query(readFileSync(`migrations/${file}`, "utf8"));
  }
  await pool.query(`INSERT INTO shift_definitions(id,name_ar,start_time,end_time,geofence_enabled) VALUES('day','نهاري','08:00','16:00',false),('night','ليلي','19:00','03:00',false);
    INSERT INTO user_shift_assignments(user_id,shift_id,assigned_at) VALUES(1,'day','2026-01-01T00:00:00Z');`);
  for (const file of ["0032_daily_attendance_sessions.sql", "0033_attendance_policy_effective_date.sql", "0036_attendance_correction_audit.sql"])
    await pool.query(readFileSync("migrations/" + file, "utf8"));
  await pool.query(`ALTER TABLE attendance_events ADD COLUMN site_id text, ADD COLUMN site_name text,
    ADD COLUMN site_distance_meters numeric;`);
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.get("x-test-role");
    if (role) req.user = { id: role === "another" ? 2 : 99, permissions: [role === "another" ? "manage_attendance" : role] } as NonNullable<express.Request["user"]>;
    next();
  });
  app.use("/workbook", router);
  app.use("/hr", hrRouter);
  server = await new Promise<Server>(resolve => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/workbook`;
});
test("HR management alone cannot correct punches or commit attendance imports", async () => {
  for (const path of ["/preview?month=2026-11", "/commit"]) {
    const response = await fetch(url + path, { method: "POST", headers: { "x-test-role": "manage_hr" } });
    expect(response.status).toBe(403);
  }
  for (const [path, method] of [
    ["/attendance-corrections", "POST"], ["/attendance-corrections/bulk", "POST"],
    ["/attendance-events", "POST"], ["/attendance-events/1", "PUT"],
  ]) {
    const response = await fetch(url.replace("/workbook", "/hr") + path, { method, headers: { "x-test-role": "manage_hr" } });
    expect(response.status).toBe(403);
  }
});
beforeEach(async () => {
  await pool.query(`TRUNCATE attendance_events,attendance_sessions,attendance_correction_logs RESTART IDENTITY;
    INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_id,shift_date,shift_start_at,shift_end_at,window_start_at,window_end_at,expected_minutes,check_in_at,check_out_at) VALUES
      (1,1,'day','2026-11-01','2026-11-01T08:00+03','2026-11-01T16:00+03','2026-11-01T07:45+03','2026-11-01T16:15+03',450,'2026-11-01T08:00+03','2026-11-01T16:00+03'),
      (1,1,'night','2026-11-30','2026-11-30T19:00+03','2026-12-01T03:00+03','2026-11-30T18:45+03','2026-12-01T03:15+03',450,'2026-11-30T19:00+03','2026-12-01T03:00+03');
    INSERT INTO attendance_events(user_id,session_id,action,occurred_at,latitude,longitude,accuracy,updated_at) VALUES
      (1,1,'check_in','2026-11-01T08:00+03',0,0,0,'2026-01-01'),
      (1,1,'check_out','2026-11-01T16:00+03',0,0,0,'2026-01-01'),
      (1,2,'check_in','2026-11-30T19:00+03',0,0,0,'2026-01-01'),
      (1,2,'check_out','2026-12-01T03:00+03',0,0,0,'2026-01-01'),
      (2,NULL,'check_in','2026-11-05T08:00+03',0,0,0,'2026-01-01'),
      (2,NULL,'check_out','2026-11-05T16:00+03',0,0,0,'2026-01-01');`);
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
});
describe("monthly actual-attendance workbook", () => {
  test("exports all calendar days, factory branding, separate session identity and next-month overnight checkout", async () => {
    const snapshots = (await readAttendanceScope(scope)).snapshots;
    expect(snapshots).toHaveLength(30);
    expect(snapshots.find(row => row.shift_date === "2026-11-30")!.events[1].occurred_at).toBe("2026-12-01T00:00:00.000Z");
    const book = await bookFor();
    expect(book.getWorksheet("Instructions")!.getImages()).toHaveLength(1);
    expect(book.getWorksheet("Instructions")!.getCell("A1").value).toBe(branding.nameAr);
    expect(rowFor(book, "2026-11-30").getCell(8).value).toBe("2026-12-01 03:00:00");
    const response = await fetch(`${url}?month=2026-11&user_id=1`, { headers: auth });
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  });
  test("unchanged round-trip and blank fields make no changes", async () => {
    const book = await bookFor(); rowFor(book, "2026-11-01").getCell(5).value = "";
    const result = await preview(book);
    expect(result).toMatchObject({ changedCount: 0, errorCount: 0, unchangedCount: 30, rows: [] });
    expect((await commit(result.id)).status).toBe(409);
  });
  test("all-employee export respects department selection and excludes system or unrelated inactive accounts", async () => {
    const all = await readAttendanceScope({ month });
    expect(all.employees.map(user => user.id)).toEqual([1, 2]);
    expect(all.snapshots).toHaveLength(60);
    expect((await readAttendanceScope({ month, sectionId: "A" })).employees.map(user => user.id)).toEqual([1]);
    expect((await readAttendanceScope({ month, userId: 4 })).snapshots).toHaveLength(0);
  });
  test("unchecked attendance users disappear from historical events, open sessions, calendars and workbook scope without deletion", async () => {
    const book = await bookFor();
    rowFor(book, "2026-11-01").getCell(8).value = "2026-11-01 17:00";
    const prepared = await preview(book);
    expect(prepared.changedCount).toBe(1);
    const before = (await pool.query("SELECT * FROM attendance_events WHERE user_id=1 ORDER BY id")).rows;
    await pool.query("UPDATE attendance_sessions SET check_out_at=NULL WHERE id=1");
    await pool.query("INSERT INTO administrative_requests(id,user_id,status,type,leave_start_date,leave_end_date) VALUES(77,1,'approved','leave','2026-11-01','2026-11-02')");
    const requestHr = async (path: string) => {
      const response = await fetch(`${url.replace("/workbook", "/hr")}/${path}`, { headers: auth });
      expect(response.status).toBe(200); return response.json();
    };
    try {
      expect((await requestHr(`attendance-events?month=${month}&user_id=1`)).length).toBeGreaterThan(0);
      expect((await requestHr(`attendance-sessions/open?month=${month}&user_id=1`)).length).toBeGreaterThan(0);
      expect((await requestHr(`attendance-calendar?month=${month}&user_id=1`)).leaves.length).toBe(1);
      await pool.query("UPDATE users SET include_in_attendance=false WHERE id=1");
      expect(await requestHr(`attendance-events?month=${month}&user_id=1`)).toEqual([]);
      expect(await requestHr(`attendance-sessions/open?month=${month}&user_id=1`)).toEqual([]);
      expect((await requestHr(`attendance-calendar?month=${month}&user_id=1`)).leaves).toEqual([]);
      expect(await readAttendanceScope(scope)).toEqual({ employees: [], snapshots: [] });
      expect((await readAttendanceScope({ month })).employees.some(user => user.id === 1)).toBe(false);
      expect((await commit(prepared.id)).status).toBe(409);
      const hiddenExport = await fetch(`${url}?month=${month}&user_id=1`, { headers: auth });
      expect(hiddenExport.status).toBe(400);
      expect((await pool.query("SELECT * FROM attendance_events WHERE user_id=1 ORDER BY id")).rows).toEqual(before);
      await pool.query("UPDATE users SET include_in_attendance=true WHERE id=1");
      expect((await requestHr(`attendance-events?month=${month}&user_id=1`)).length).toBe(before.length);
      expect((await readAttendanceScope(scope)).employees.map(user => user.id)).toEqual([1]);
    } finally {
      await pool.query("UPDATE users SET include_in_attendance=true WHERE id=1");
      await pool.query("DELETE FROM administrative_requests WHERE id=77");
    }
  });
  test("preview never writes; confirmation atomically changes actual timestamps and session, preserving payroll", async () => {
    const book = await bookFor(), row = rowFor(book, "2026-11-01"); row.getCell(8).value = "2026-11-01 17:00";
    const before = (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows;
    const result = await preview(book);
    expect(result).toMatchObject({ changedCount: 1, errorCount: 0, unchangedCount: 29 });
    expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(before);
    const response = await commit(result.id); expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, corrected: 1 });
    const saved = (await pool.query("SELECT * FROM attendance_events WHERE id=2")).rows[0];
    expect(saved.occurred_at.toISOString()).toBe("2026-11-01T14:00:00.000Z"); expect(saved.updated_by).toBe(99);
    expect((await pool.query("SELECT check_out_at FROM attendance_sessions WHERE id=1")).rows[0].check_out_at).toEqual(saved.occurred_at);
    expect((await pool.query("SELECT entries FROM payroll_months")).rows[0].entries).toEqual([{ approved: "unchanged" }]);
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 21 * 60000);
    let recovered!: Response;
    try { recovered = await commit(result.id); } finally { now.mockRestore(); }
    expect(await recovered.json()).toEqual({ success: true, corrected: 1 });
    expect((await pool.query("SELECT * FROM attendance_events WHERE id=2")).rows[0]).toEqual(saved);
    expect((await commit(result.id, "another")).status).toBe(409);
  });
  test("empty day creates one assigned session with explicit times only after confirmation", async () => {
    const book = await bookFor(), row = rowFor(book, "2026-11-02");
    row.getCell(5).value = "2026-11-02 08:00"; row.getCell(8).value = "2026-11-02 16:00";
    const result = await preview(book); expect(result.errorCount).toBe(0); expect(result.changedCount).toBe(1);
    expect((await pool.query("SELECT count(*) FROM attendance_sessions")).rows[0].count).toBe("2");
    expect((await commit(result.id)).status).toBe(200);
    expect((await pool.query("SELECT count(*) FROM attendance_sessions WHERE shift_date='2026-11-02'")).rows[0].count).toBe("1");
    expect((await pool.query("SELECT count(*) FROM attendance_events")).rows[0].count).toBe("8");
  });
  test("expired uncommitted preview cannot change attendance", async () => {
    const book = await bookFor(); rowFor(book, "2026-11-01").getCell(8).value = "2026-11-01 17:00";
    const result = await preview(book);
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 21 * 60000);
    try { expect((await commit(result.id)).status).toBe(409); } finally { now.mockRestore(); }
    expect((await pool.query("SELECT occurred_at FROM attendance_events WHERE id=2")).rows[0].occurred_at.toISOString()).toBe("2026-11-01T13:00:00.000Z");
  });
  test("overnight correction keeps start-date accounting", async () => {
    const book = await bookFor(); rowFor(book, "2026-11-30").getCell(8).value = "2026-12-01 04:00:00";
    const result = await preview(book); expect(result.errorCount).toBe(0);
    expect((await commit(result.id)).status).toBe(200);
    const saved = (await pool.query("SELECT shift_date::text,check_out_at,policy_snapshot,expected_minutes FROM attendance_sessions WHERE id=2")).rows[0];
    expect(saved).toMatchObject({ shift_date: "2026-11-30", policy_snapshot: null, expected_minutes: 450 });
    expect(saved.check_out_at.toISOString()).toBe("2026-12-01T01:00:00.000Z");
  });
  test("stale export is rejected at preview without modifying other rows", async () => {
    const book = await bookFor(); rowFor(book, "2026-11-01").getCell(8).value = "2026-11-01 17:00";
    await pool.query("UPDATE attendance_events SET updated_at=now() WHERE id=2");
    const result = await preview(book); expect(result.errorCount).toBe(1); expect(result.rows[0].error).toMatch(/تغير/);
    expect((await commit(result.id)).status).toBe(409);
  });
  test("concurrent edit after preview rolls back the whole group", async () => {
    const book = await bookFor();
    rowFor(book, "2026-11-01").getCell(8).value = "2026-11-01 17:00";
    rowFor(book, "2026-11-30").getCell(8).value = "2026-12-01 04:00";
    const result = await preview(book); expect(result.changedCount).toBe(2);
    await pool.query("UPDATE attendance_events SET updated_at=now() WHERE id=4");
    const before = (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows;
    expect((await commit(result.id)).status).toBe(409);
    expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(before);
  });
  test("modified IDs, dates, signatures, duplicate rows and scope mismatch are errors", async () => {
    for (const column of [1, 3, 4, 10]) {
      const book = await bookFor(); rowFor(book, "2026-11-01").getCell(column).value = column === 1 ? 2 : "tampered";
      expect((await preview(book)).errorCount).toBe(1);
    }
    const book = await bookFor(), sheet = book.getWorksheet("Attendance")!;
    sheet.addRow(rowFor(book, "2026-11-01").values);
    expect((await preview(book)).errorCount).toBe(1);
    const mismatch = await preview(await bookFor(), "month=2026-11&user_id=2");
    expect(mismatch.errorCount).toBe(30);
  });
  test("invalid timelines, incomplete new days and future timestamps prevent the entire batch", async () => {
    const book = await bookFor(), row = rowFor(book, "2026-11-02");
    row.getCell(5).value = "2026-11-02 08:00";
    rowFor(book, "2026-11-01").getCell(8).value = "2026-11-01 07:00";
    const result = await preview(book); expect(result.errorCount).toBe(2); expect((await commit(result.id)).status).toBe(409);
    rowFor(book, "2026-11-01").getCell(8).value = "2099-11-01 17:00";
    expect((await preview(book)).errorCount).toBe(2);
  });
  test("repeated historical actions are all exported and never silently deleted", async () => {
    await pool.query("INSERT INTO attendance_events(user_id,session_id,action,occurred_at) VALUES(1,1,'check_in','2026-11-01T08:05+03')");
    const book = await bookFor(), row = rowFor(book, "2026-11-01");
    expect(String(row.getCell(5).value)).toContain(" | ");
    expect((await preview(book)).errorCount).toBe(0);
    row.getCell(8).value = "2026-11-01 17:00";
    const result = await preview(book); expect(result.errorCount).toBe(1); expect(result.rows[0].error).toMatch(/مكررة/);
    expect((await pool.query("SELECT count(*) FROM attendance_events")).rows[0].count).toBe("7");
  });
  test("legacy events are updated with IDs preserved; unknown names never alter employee selection", async () => {
    const book = await bookFor(2), row = rowFor(book, "2026-11-05");
    row.getCell(2).value = "wrong name"; row.getCell(8).value = "2026-11-05 17:00";
    const result = await preview(book, "month=2026-11&user_id=2");
    expect(result.rows[0].name).toBe("موظف آخر"); expect(result.errorCount).toBe(0);
    expect((await commit(result.id)).status).toBe(200);
    expect((await pool.query("SELECT id FROM attendance_events WHERE user_id=2 ORDER BY id")).rows).toEqual([{ id: 5 }, { id: 6 }]);
  });
  test("daily sessions ignore fixed windows but enforce maximum duration and one break", async () => {
    await pool.query(`UPDATE attendance_sessions SET
      policy_snapshot = '{"maxSessionMinutes":900,"basicWindowMinutes":480,"basicBreakMinutes":60}' WHERE id = 1`);
    const book = await bookFor(); rowFor(book, "2026-11-01").getCell(5).value = "2026-11-01 06:00";
    expect((await preview(book)).rows[0].error).toBeUndefined();
    rowFor(book, "2026-11-01").getCell(8).value = "2026-11-01 23:00";
    expect((await preview(book)).rows[0].error).toMatch(/الحد الأقصى/);
    await pool.query("INSERT INTO attendance_events(user_id,action,occurred_at) VALUES(1,'break_start','2026-11-01T12:00+03')");
    const fresh = await bookFor(), row = rowFor(fresh, "2026-11-01");
    // A separate legacy group exists on this date; edit the session's row, not the legacy row.
    fresh.getWorksheet("Attendance")!.eachRow(r => { if (r.getCell(4).value === 1) { r.getCell(6).value = "2026-11-01 12:00"; r.getCell(7).value = "2026-11-01 12:30"; } });
    const result = await preview(fresh); expect(result.rows.some(r => /استراحة/.test(r.error || ""))).toBe(true);
    expect(row).toBeDefined();
  });
  test("authorization, strict query, formulas and malformed archives fail safely", async () => {
    expect((await fetch(`${url}?month=2026-11`)).status).toBe(401);
    for (const role of ["view_payroll", "manage_payroll", "view_hr"]) expect((await fetch(`${url}?month=2026-11`, { headers: { "x-test-role": role } })).status).toBe(403);
    expect((await fetch(`${url}?month=2026-13`, { headers: auth })).status).toBe(400);
    const book = await bookFor(); rowFor(book, "2026-11-01").getCell(8).value = { formula: "1+1", result: 2 };
    await expect(attendanceWorkbookRows(Buffer.from(await book.xlsx.writeBuffer()))).rejects.toThrow(/الصيغ/);
    await expect(attendanceWorkbookRows(Buffer.from("not excel"))).rejects.toThrow(/XLSX/);
    const rows = await attendanceWorkbookRows(Buffer.from(await (await bookFor()).xlsx.writeBuffer()));
    expect(parseAttendanceRows(rows, month, new Set([1])).every(value => !value.correction && !value.row.error)).toBe(true);
  });
});
