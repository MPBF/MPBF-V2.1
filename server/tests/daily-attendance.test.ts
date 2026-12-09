import { jest, beforeAll, afterAll, beforeEach, test, expect } from "@jest/globals";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import express from "express";

jest.mock("../db", () => {
  const { Pool } = require("pg"), { drizzle } = require("drizzle-orm/node-postgres");
  const url = process.env.DAILY_ATTENDANCE_TEST_DATABASE_URL;
  if (!url || !/^postgresql:\/\/[^/]*127\.0\.0\.1:55485\/daily_attendance_test$/.test(url))
    throw Error("Disposable daily attendance database required");
  const pool = new Pool({ connectionString: url });
  return { pool, sessionPool: pool, db: drizzle(pool) };
});
jest.mock("../auth", () => {
  const auth = (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.user ? next() : res.status(401).json({ message: "Authentication required" });
  const permit = (...keys: string[]) => (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.user?.permissions.some(key => keys.includes(key)) ? next() : res.status(403).json({ message: "Forbidden" });
  return { requireAuth: auth, requirePermission: permit, requireAnyPermission: permit };
});

import { pool } from "../db";
import self from "../self-service";
import hr from "../hr";
import factory from "../factory-attendance";
import { assertAttendanceReleaseReady } from "../attendance-release-readiness";
import { readAttendanceEffectiveDate } from "../attendance-policy";
import { auditConflictingDays } from "../../client/src/lib/hr-audit-hours";
import { groupAttendanceEvents } from "../../client/src/lib/hr-audit-grouping";
import { reconcileAttendanceSessions } from "../attendance-session-expiry";
import { attendanceDay, calculateAttendanceSession, DEFAULT_ATTENDANCE_POLICY } from "../../shared/attendance-calculation";
import { attendancePayroll } from "../payroll-attendance";
import { calculatePayroll } from "../payroll-engine";
import { summarizeAttendance, dayRange } from "../hr-report";

let server: Server, base: string;
const policy = { ...DEFAULT_ATTENDANCE_POLICY, geofenceEnabled: true, centerLat: 24, centerLng: 46, radiusMeters: 200 };
const adminHeaders = { "content-type": "application/json", "x-user": "99", "x-admin": "yes" };
const headers = { "content-type": "application/json", "x-user": "1" };
const location = { latitude: 24, longitude: 46, accuracy: 5 };
async function punch(action: string, extra = {}) {
  const response = await fetch(`${base}/self/attendance`, { method: "POST", headers,
    body: JSON.stringify({ action, ...location, ...extra }) });
  return { status: response.status, body: await response.json() as any };
}
async function createSession(userId: number, checkIn: Date, checkOut: Date | null = null) {
  const day = attendanceDay(checkIn);
  const { rows } = await pool.query(`INSERT INTO attendance_sessions(user_id,shift_id,shift_date,
    shift_start_at,shift_end_at,window_start_at,window_end_at,expected_minutes,check_in_at,check_out_at,
    policy_snapshot,session_status) VALUES($1,'daily-session',$2,$3,$3::timestamptz+interval '8 hours',
    $3,$3::timestamptz+interval '15 hours',420,$3,$4,$5::jsonb,$6) RETURNING id`,
  [userId, day, checkIn, checkOut, JSON.stringify(DEFAULT_ATTENDANCE_POLICY), checkOut ? "completed" : "open"]);
  const id = rows[0].id;
  await pool.query(`INSERT INTO attendance_events(user_id,session_id,action,occurred_at,latitude,longitude,accuracy)
    VALUES($1,$2,'check_in',$3,24,46,5)`, [userId, id, checkIn]);
  if (checkOut) await pool.query(`INSERT INTO attendance_events(user_id,session_id,action,occurred_at,latitude,longitude,accuracy)
    VALUES($1,$2,'check_out',$3,24,46,5)`, [userId, id, checkOut]);
  return id as number;
}
beforeAll(async () => {
  await pool.query(`CREATE TABLE users(id integer PRIMARY KEY,username text,display_name text,display_name_ar text,
    status text NOT NULL DEFAULT 'active',include_in_attendance boolean NOT NULL DEFAULT true,
    is_system_user boolean NOT NULL DEFAULT false,service_start_date date,created_at timestamptz DEFAULT now(),section_id text);
    CREATE TABLE sections(id text PRIMARY KEY,name text,name_ar text);
    CREATE TABLE system_settings(id serial PRIMARY KEY,setting_key text UNIQUE,setting_value text,setting_type text,
      description text,is_editable boolean DEFAULT true,updated_by integer,updated_at timestamptz DEFAULT now());
    INSERT INTO users(id,username,display_name) VALUES(1,'worker','Synthetic worker'),(2,'other','Other worker'),(99,'admin','Admin');
    CREATE TABLE payroll_months(month text PRIMARY KEY,entries jsonb);
    INSERT INTO payroll_months VALUES('2026-12','[{"preserved":true}]');`);
  for (const migration of ["0001_user_self_service.sql", "0002_hr_attendance_audit.sql", "0003_shift_definitions.sql",
    "0003_attendance_sessions.sql", "0022_leave_dates.sql"])
    await pool.query(readFileSync(`migrations/${migration}`, "utf8"));
  await expect(assertAttendanceReleaseReady()).rejects.toThrow("Attendance schema is not ready");
  await pool.query(readFileSync("migrations/0032_daily_attendance_sessions.sql", "utf8"));
  await expect(assertAttendanceReleaseReady()).rejects.toThrow("Attendance schema is not ready");
  await createSession(1, new Date("2026-01-01T08:00:00+03:00"), new Date("2026-01-01T16:00:00+03:00"));
  for (const migration of ["0032_daily_attendance_sessions.sql", "0033_attendance_policy_effective_date.sql"])
    await pool.query(readFileSync("migrations/" + migration, "utf8"));
  await expect(readAttendanceEffectiveDate()).resolves.toBe("2026-01-01");
  // A rerun after the oldest session disappears keeps the established date.
  await pool.query("TRUNCATE attendance_events,attendance_sessions RESTART IDENTITY CASCADE");
  await pool.query(readFileSync("migrations/0033_attendance_policy_effective_date.sql", "utf8"));
  await expect(readAttendanceEffectiveDate()).resolves.toBe("2026-01-01");
  await expect(assertAttendanceReleaseReady()).rejects.toThrow("Attendance location policy is missing");
  for (let retry = 0; retry < 2; retry++) {
    await pool.query(readFileSync("migrations/0034_factory_attendance_shifts.sql", "utf8"));
    await pool.query(readFileSync("migrations/0035_unified_sites_and_shifts.sql", "utf8"));
  }
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    const id = Number(req.header("x-user"));
    if (id) req.user = { id, permissions: req.header("x-admin") === "yes" ? ["admin"] : [] } as never;
    next();
  });
  app.use("/self", self); app.use("/hr", hr); app.use("/factory-attendance", factory);
  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
    res.status(error.status ?? 500).json({ message: error.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
beforeEach(async () => {
  await pool.query("TRUNCATE attendance_events,attendance_sessions,attendance_day_exceptions RESTART IDENTITY CASCADE");
  await pool.query("UPDATE users SET status='active',include_in_attendance=true,is_system_user=false");
  await pool.query(`INSERT INTO system_settings(setting_key,setting_value) VALUES('attendance_session_policy',$1)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value`, [JSON.stringify(policy)]);
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
});

test("configured attendance passes the read-only release gate", async () => {
  await expect(assertAttendanceReleaseReady()).resolves.toBeUndefined();
});

test("historical Friday retains its shift accounting and the audit flags overlapping sessions", () => {
  const date = "2025-12-05";
  const checkInAt = new Date(date + "T08:00:00+03:00");
  const checkOutAt = new Date(date + "T16:00:00+03:00");
  const now = new Date("2026-12-07T17:00:00+03:00");
  const session = { id: 1, userId: 1, shiftDate: date, shiftStartAt: checkInAt, shiftEndAt: checkOutAt,
    checkInAt, checkOutAt, expectedMinutes: 480, policy: null };
  const events = [{ id: 1, action: "check_in", occurredAt: checkInAt },
    { id: 2, action: "check_out", occurredAt: checkOutAt }].map(event => ({
      ...event, userId: 1, sessionId: 1, assignmentId: null,
    }));
  const report = summarizeAttendance(1, events, [], dayRange(date), now, [session], { effectiveDate: "2026-01-01" });
  expect(report).toMatchObject({ workedMinutes: 480, overtimeMinutes: 0, incompleteDays: 0 });
  const duplicate = events.map(event => ({ ...event, id: event.id + 2, sessionId: 2 }));
  expect(summarizeAttendance(1, [...events, ...duplicate], [], dayRange(date), now,
    [session, { ...session, id: 2 }])).toMatchObject({ workedMinutes: 0, incompleteDays: 1 });
  const grouped = groupAttendanceEvents([...events, ...duplicate].map(event => ({ id: event.id,
    user_id: 1, session_id: event.sessionId, shift_date: date, action: event.action as "check_in" | "check_out",
    occurred_at: event.occurredAt.toISOString(), policy_snapshot: null, expected_minutes: 480,
  })));
  expect(auditConflictingDays(grouped)).toEqual(new Set(["1:" + date]));
});

test("concurrent check-ins without a shift create exactly one session and one event", async () => {
  const responses = await Promise.all([punch("check_in"), punch("check_in")]);
  expect(responses.map(row => row.status).sort()).toEqual([200, 409]);
  expect((await pool.query("SELECT * FROM attendance_sessions")).rows).toHaveLength(1);
  expect((await pool.query("SELECT * FROM attendance_events")).rows).toHaveLength(1);
});
test("authentication, inclusion and geographic validation remain enforced", async () => {
  expect((await fetch(`${base}/self/attendance`)).status).toBe(401);
  expect((await punch("check_in", { latitude: 30 })).status).toBe(403);
  await pool.query("UPDATE users SET include_in_attendance=false WHERE id=1");
  expect((await punch("check_in")).status).toBe(403);
  expect((await pool.query("SELECT * FROM attendance_events")).rows).toHaveLength(0);
});
test("one break and one daily session, including after early checkout", async () => {
  expect((await punch("check_in")).status).toBe(200);
  expect((await punch("break_start")).status).toBe(200);
  expect((await punch("break_end")).status).toBe(200);
  expect((await punch("break_start")).status).toBe(409);
  expect((await punch("check_out")).status).toBe(200);
  expect((await punch("check_in")).status).toBe(409);
  const data = await (await fetch(`${base}/self/attendance`, { headers })).json() as any;
  expect(data.allowedActions).toEqual([]);
  expect(data.currentSession.sessionStatus).toBe("completed");
});
test("expiry records missing checkout without inventing a checkout or preventing next-day attendance", async () => {
  const prior = new Date(Date.now() - 36 * 3600000);
  const id = await createSession(1, prior);
  await reconcileAttendanceSessions(1);
  const row = (await pool.query("SELECT * FROM attendance_sessions WHERE id=$1", [id])).rows[0];
  expect(row.session_status).toBe("missing_checkout");
  expect(row.check_out_at).toBeNull();
  expect((await pool.query("SELECT * FROM attendance_events WHERE action='check_out'")).rows).toHaveLength(0);
  expect((await punch("check_out")).status).toBe(409);
  expect((await punch("check_in")).status).toBe(200);
});
test("an active overnight session blocks overlapping new attendance", async () => {
  await createSession(1, new Date(Date.now() - 2 * 3600000));
  expect((await punch("check_in")).status).toBe(409);
});
test("next interaction reconciles overdue sessions and policy never falls back to unrestricted recording", async () => {
  const id = await createSession(1, new Date(Date.now() - 36 * 3600000));
  const response = await fetch(`${base}/self/attendance`, { headers });
  const body = await response.json() as any;
  expect(body.unresolvedIncompleteSession.id).toBe(id);
  expect(body.allowedActions).toEqual(["check_in"]);
  expect((await pool.query("SELECT session_status FROM attendance_sessions WHERE id=$1", [id])).rows[0].session_status).toBe("missing_checkout");
  await pool.query("DELETE FROM system_settings WHERE setting_key='attendance_session_policy'");
  expect((await punch("check_in")).status).toBe(409);
});
test("database constraints prevent duplicate daily sessions independently of application locking", async () => {
  const start = new Date("2026-11-30T07:00:00+03:00");
  await createSession(1, start, new Date(+start + 3600000));
  await expect(createSession(1, new Date(+start + 2 * 3600000))).rejects.toMatchObject({ code: "23505" });
});
test("an open session across a month boundary keeps its actions without appearing in the wrong monthly history", async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
  jest.setSystemTime(new Date("2026-12-01T02:00:00+03:00"));
  try {
    const id = await createSession(1, new Date("2026-11-30T19:00:00+03:00"));
    await pool.query(`INSERT INTO attendance_events(user_id,session_id,action,occurred_at,latitude,longitude,accuracy)
      VALUES(1,$1,'break_start','2026-12-01T01:00:00+03:00',24,46,5)`, [id]);
    const data = await (await fetch(`${base}/self/attendance`, { headers })).json() as any;
    expect(data.month).toBe("2026-12");
    expect(data.events).toEqual([]);
    expect(data.currentSession.shiftDate).toBe("2026-11-30");
    expect(data.status).toBe("break");
    expect(data.allowedActions).toEqual(["break_end"]);
    expect((await punch("break_end")).status).toBe(200);
    expect((await punch("check_out")).status).toBe(200);
    expect((await punch("check_in")).status).toBe(200);
  } finally { jest.useRealTimers(); }
});
test("authorized correction closes missing checkout, detects stale replay, leaves payroll untouched", async () => {
  const start = new Date(Date.now() - 36 * 3600000), end = new Date(+start + 12 * 3600000);
  const id = await createSession(1, start);
  await reconcileAttendanceSessions(1);
  const events = (await pool.query("SELECT * FROM attendance_events WHERE session_id=$1", [id])).rows;
  const body = { session_id: id, user_id: 1, shift_date: attendanceDay(start),
    expected_events: events.map(row => ({ id: row.id, updated_at: row.updated_at.toISOString() })),
    events: [...events.map(row => ({ id: row.id, action: row.action, occurred_at: row.occurred_at.toISOString() })),
      { action: "check_out", occurred_at: end.toISOString() }] };
  const denied = await fetch(`${base}/hr/attendance-corrections`, { method: "POST", headers, body: JSON.stringify(body) });
  expect(denied.status).toBe(403);
  const corrected = await fetch(`${base}/hr/attendance-corrections`, { method: "POST", headers: adminHeaders, body: JSON.stringify(body) });
  expect(await corrected.json()).toEqual({ success: true });
  const session = (await pool.query("SELECT * FROM attendance_sessions WHERE id=$1", [id])).rows[0];
  expect(session.session_status).toBe("completed");
  expect(session.check_out_at.toISOString()).toBe(end.toISOString());
  expect((await pool.query("SELECT * FROM attendance_events WHERE session_id=$1 AND created_by=99", [id])).rows).toHaveLength(1);
  const stale = await fetch(`${base}/hr/attendance-corrections`, { method: "POST", headers: adminHeaders, body: JSON.stringify(body) });
  expect(stale.status).toBe(409);
  expect((await pool.query("SELECT entries FROM payroll_months")).rows[0].entries).toEqual([{ preserved: true }]);
});
test("admin can create an overnight session without assignments; overlapping correction is rejected", async () => {
  const start = new Date("2026-11-30T19:00:00+03:00"), end = new Date("2026-12-01T07:00:00+03:00");
  const body = { session_id: null, user_id: 1, shift_date: "2026-11-30", expected_events: [],
    events: [{ action: "check_in", occurred_at: start.toISOString() }, { action: "check_out", occurred_at: end.toISOString() }] };
  const res = await fetch(`${base}/hr/attendance-corrections`, { method: "POST", headers: adminHeaders, body: JSON.stringify(body) });
  expect(await res.json()).toEqual({ success: true });
  const overlap = { ...body, shift_date: "2026-12-01",
    events: [{ action: "check_in", occurred_at: "2026-12-01T01:00:00.000Z" }, { action: "check_out", occurred_at: "2026-12-01T05:00:00.000Z" }] };
  expect((await fetch(`${base}/hr/attendance-corrections`, { method: "POST", headers: adminHeaders, body: JSON.stringify(overlap) })).status).toBe(409);
});
test("policy and administrative absence exceptions persist with HR authorization", async () => {
  expect((await fetch(`${base}/hr/attendance-policy`, { method: "PUT", headers, body: JSON.stringify(policy) })).status).toBe(403);
  const changed = { ...policy, maxSessionMinutes: 960 };
  expect((await fetch(`${base}/hr/attendance-policy`, { method: "PUT", headers: adminHeaders, body: JSON.stringify(changed) })).status).toBe(200);
  expect((await (await fetch(`${base}/hr/attendance-policy`, { headers: adminHeaders })).json() as any).maxSessionMinutes).toBe(960);
  const exception = await fetch(`${base}/hr/attendance-exceptions`, { method: "POST", headers: adminHeaders,
    body: JSON.stringify({ user_id: 1, accounting_date: "2026-11-30", reason: "Approved synthetic exception" }) });
  expect(exception.status).toBe(200);
  const rows = await (await fetch(`${base}/hr/attendance-exceptions?month=2026-11`, { headers: adminHeaders })).json() as any[];
  expect(rows).toHaveLength(1); expect(rows[0].created_by).toBe(99);
  expect((await fetch(`${base}/hr/attendance-exceptions/${rows[0].id}`, { method: "DELETE", headers: adminHeaders })).status).toBe(200);
});
test("central calculation gives reports and payroll identical full-day and Friday hours", () => {
  for (const [day, duration, overtime] of [["2026-11-30", 12, 240], ["2026-12-04", 1, 60]] as const) {
    const checkIn = new Date(`${day}T07:00:00+03:00`), checkOut = new Date(+checkIn + duration * 3600000);
    const now = new Date("2026-12-07T18:00:00+03:00");
    const events = [{ id: 1, userId: 1, sessionId: 1, action: "check_in", at: checkIn },
      { id: 2, userId: 1, sessionId: 1, action: "check_out", at: checkOut }];
    const pay = attendancePayroll(day.slice(0, 7), [{ id: 1, serviceStart: day, createdAt: null }], [],
      [{ id: 1, userId: 1, date: day, checkIn, checkOut, windowEnd: new Date(+checkIn + 900 * 60000), policy: DEFAULT_ATTENDANCE_POLICY }],
      events, [], [{ userId: 1, salary: "3000", food: "0", days: [] }], now)[0];
    const payrollDay = pay.days.find(row => row.date === day)!;
    expect(payrollDay.attendanceTotals?.overtimeMinutes).toBe(overtime);
    expect(payrollDay.attendanceTotals?.shortfallMinutes).toBe(0);
    const totals = calculatePayroll({ ...pay, days: [payrollDay] }, day.slice(0, 7));
    expect(totals.deductionMinutes).toBe(0);
    expect(totals.overtimeMinutes).toBe(overtime);
    const report = summarizeAttendance(1, events.map(event => ({ ...event, assignmentId: null, occurredAt: event.at })), [],
      dayRange(day), now, [{ id: 1, userId: 1, shiftDate: day, shiftStartAt: checkIn, shiftEndAt: new Date(+checkIn + 480 * 60000),
        checkInAt: checkIn, checkOutAt: checkOut, expectedMinutes: 420, policy: DEFAULT_ATTENDANCE_POLICY }]);
    expect(report.overtimeMinutes).toBe(overtime);
    expect(report.workedMinutes).toBe(payrollDay.minutes);
  }
});
test("Saturday absence, Friday rest, approved leave and administrative exceptions agree", () => {
  const month = "2026-12", now = new Date("2026-12-07T12:00:00+03:00");
  const pay = attendancePayroll(month, [{ id: 1, serviceStart: "2026-12-03", createdAt: null }], [], [], [],
    [{ userId: 1, start: "2026-12-03", end: "2026-12-03", exception: true },
      { userId: 1, start: "2026-12-06", end: "2026-12-06" }], [], now)[0];
  expect(pay.days.find(day => day.date === "2026-12-03")?.status).toBe("rest");
  expect(pay.days.find(day => day.date === "2026-12-04")?.status).toBe("rest");
  expect(pay.days.find(day => day.date === "2026-12-05")?.status).toBe("absent");
  expect(pay.days.find(day => day.date === "2026-12-06")?.status).toBe("pending");
  const report = summarizeAttendance(1, [], [], { start: new Date("2026-12-03T00:00:00+03:00"),
    end: new Date("2026-12-07T00:00:00+03:00") }, now, [], {
    serviceStart: "2026-12-03", approvedLeaves: [{ start: "2026-12-06", end: "2026-12-06" }], exceptions: ["2026-12-03"],
  });
  expect(report.absentDays).toBe(1);
});

test("factory shifts use a saved site, server windows, eight credited hours and the start date", async () => {
  const savePolicy = (sites: unknown[], scheduledAttendance = true, requestHeaders = adminHeaders) =>
    fetch(`${base}/factory-attendance`, { method: "PUT", headers: requestHeaders,
      body: JSON.stringify({ sites, scheduledAttendance }) });
  const sites = [
    { name: "First", latitude: 25, longitude: 46, radiusMeters: 300 },
    { name: "Second", latitude: 24, longitude: 46, radiusMeters: 300 },
  ];
  expect((await savePolicy(sites, true, { ...adminHeaders, "x-admin": "no" })).status).toBe(403);
  expect((await savePolicy([])).status).toBe(400);
  expect((await savePolicy(sites)).status).toBe(200);

  await pool.query(`INSERT INTO user_shift_assignments(user_id,shift_id,assigned_at)
    VALUES (1,'factory-night','2027-01-01T00:00:00+03:00')`);
  const clock = (at: string) => jest.setSystemTime(new Date(at));
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    clock("2027-01-02T17:59:59+03:00");
    expect((await punch("check_in")).status).toBe(409);
    clock("2027-01-02T20:00:00+03:00");
    expect((await punch("check_in", { accuracy: 301 })).status).toBe(403);
    expect((await punch("check_in")).status).toBe(200);
    expect((await punch("break_start")).status).toBe(409);
    clock("2027-01-02T22:00:00+03:00"); expect((await punch("break_start")).status).toBe(200);
    clock("2027-01-02T23:00:00+03:00"); expect((await punch("break_end")).status).toBe(200);
    clock("2027-01-03T02:59:59+03:00"); expect((await punch("check_out")).status).toBe(409);
    clock("2027-01-03T07:00:00+03:00"); expect((await punch("check_out")).status).toBe(200);

    const { rows: [session] } = await pool.query(`SELECT shift_date::text, policy_snapshot FROM attendance_sessions
      WHERE user_id=1`);
    expect(session.shift_date).toBe("2027-01-02");
    const { rows: events } = await pool.query(`SELECT action, occurred_at AS at FROM attendance_events
      WHERE user_id=1 ORDER BY id`);
    const calculated = calculateAttendanceSession(events, new Date(), session.policy_snapshot);
    expect(calculated).toMatchObject({ basicMinutes: 480, overtimeMinutes: 180, payableMinutes: 660 });
  } finally {
    jest.useRealTimers();
    await pool.query("DELETE FROM user_shift_assignments WHERE user_id=1 AND shift_id='factory-night'");
  }
});

test("a shift site overrides factory sites and stays fixed for an open session", async () => {
  const response = await fetch(`${base}/factory-attendance`, { method: "PUT", headers: adminHeaders,
    body: JSON.stringify({ scheduledAttendance: true,
      sites: [{ name: "Factory", latitude: 24, longitude: 46, radiusMeters: 300 }] }) });
  expect(response.status).toBe(200);
  const shift = { latitude: 25, longitude: 46 };
  await pool.query(`UPDATE shift_definitions SET geofence_enabled=true, geofence_center_lat=25,
    geofence_center_lng=46, geofence_radius_meters=300 WHERE id='factory-night';
    INSERT INTO user_shift_assignments(user_id,shift_id,assigned_at) VALUES (1,'factory-night','2027-01-01T00:00:00+03:00');`);
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    jest.setSystemTime(new Date("2027-01-02T20:00:00+03:00"));
    expect((await punch("check_in")).status).toBe(403);
    expect((await punch("check_in", shift)).status).toBe(200);
    await pool.query("UPDATE shift_definitions SET geofence_center_lat=26 WHERE id='factory-night'");
    jest.setSystemTime(new Date("2027-01-03T07:00:00+03:00"));
    expect((await punch("check_out", { latitude: 26, longitude: 46 })).status).toBe(403);
    expect((await punch("check_out", shift)).status).toBe(200);
  } finally {
    jest.useRealTimers();
    await pool.query(`DELETE FROM user_shift_assignments WHERE user_id=1 AND shift_id='factory-night';
      UPDATE shift_definitions SET geofence_enabled=false, geofence_center_lat=NULL,
        geofence_center_lng=NULL WHERE id='factory-night';`);
  }
});

test("multi-site verification records matched site metadata, separates GPS accuracy from site radius, and respects shift site links", async () => {
  const sites = [
    { id: "site-main", name: "المصنع الرئيسي", latitude: 24.7136, longitude: 46.6753, radiusMeters: 300 },
    { id: "site-warehouse", name: "المستودع الشرقي", latitude: 25.0, longitude: 46.5, radiusMeters: 150 },
  ];
  const saveRes = await fetch(`${base}/factory-attendance`, {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      scheduledAttendance: true,
      sites,
      gpsAccuracyThresholdMeters: 200,
      weeklyRestDay: "friday",
      dailyBasicHours: 8,
      overtimeMultiplier: 1.5,
      restDayOvertimeEnabled: true,
      maxDailyOvertimeHours: 4,
      shiftOverridePriority: "shift_overrides_factory",
    }),
  });
  expect(saveRes.status).toBe(200);
  const savedFactory = await saveRes.json() as any;
  expect(savedFactory.gpsAccuracyThresholdMeters).toBe(200);
  expect(savedFactory.sites.map((s: any) => s.id)).toEqual(["site-main", "site-warehouse"]);

  // Create a shift linked ONLY to site-warehouse (no duplicate coordinates)
  const createShift = await fetch(`${base}/hr/shifts`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      id: "warehouse-day",
      name_ar: "وردية المستودع",
      name_en: "Warehouse Day",
      start_time: "07:00",
      end_time: "15:00",
      expected_checkout_time: "15:00",
      cutoff_time: "18:00",
      early_checkin_minutes: 60,
      late_checkout_minutes: 180,
      break_minutes: 60,
      break_window_start: "09:00",
      break_window_end: "14:00",
      break_mode: "paid_within_limit",
      overtime_enabled: true,
      overtime_max_minutes: 180,
      allowed_site_ids: ["site-warehouse"],
      geofence_enabled: false,
      is_active: true,
    }),
  });
  expect(createShift.status).toBe(201);

  // Assign user 1 to warehouse-day
  const assignRes = await fetch(`${base}/hr/assignments`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ user_ids: [1], shift_id: "warehouse-day", effective_date: "2027-02-01" }),
  });
  expect(assignRes.status).toBe(200);

  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    jest.setSystemTime(new Date("2027-02-02T07:00:00+03:00"));
    // Punch at site-main should be rejected because shift is linked only to site-warehouse
    expect((await punch("check_in", { latitude: 24.7136, longitude: 46.6753, accuracy: 20 })).status).toBe(403);
    // Punch at site-warehouse with accuracy 250m (> 200m GPS threshold) should be rejected even though radius is separate
    expect((await punch("check_in", { latitude: 25.0, longitude: 46.5, accuracy: 250 })).status).toBe(403);
    // Punch at site-warehouse with good GPS accuracy succeeds and records matched site metadata
    expect((await punch("check_in", { latitude: 25.0, longitude: 46.5, accuracy: 15 })).status).toBe(200);
    // Duplicate check_in is rejected
    expect((await punch("check_in", { latitude: 25.0, longitude: 46.5, accuracy: 15 })).status).toBe(409);

    const { rows: [ev] } = await pool.query("SELECT site_id, site_name, site_distance_meters FROM attendance_events WHERE user_id=1 AND action='check_in'");
    expect(ev).toEqual({ site_id: "site-warehouse", site_name: "المستودع الشرقي", site_distance_meters: 0 });

    // Checkout at exact expected_checkout_time (15:00) earns 8h basic and 0 overtime (never auto-credits overtime)
    jest.setSystemTime(new Date("2027-02-02T15:00:00+03:00"));
    expect((await punch("check_out", { latitude: 25.0, longitude: 46.5, accuracy: 10 })).status).toBe(200);
    const { rows: [sess] } = await pool.query("SELECT shift_date::text, policy_snapshot FROM attendance_sessions WHERE user_id=1");
    const { rows: evs } = await pool.query("SELECT action, occurred_at AS at FROM attendance_events WHERE user_id=1 ORDER BY id");
    const calc = calculateAttendanceSession(evs, new Date(), sess.policy_snapshot);
    expect(calc).toMatchObject({ basicMinutes: 480, overtimeMinutes: 0, payableMinutes: 480 });
  } finally {
    jest.useRealTimers();
    await pool.query("DELETE FROM user_shift_assignments WHERE user_id=1");
    await pool.query("DELETE FROM shift_definitions WHERE id='warehouse-day'");
  }
});

test("configurable cutoff closes incomplete overnight cycle without fake checkout and effective-date shift changes preserve history", async () => {
  await fetch(`${base}/factory-attendance`, {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      scheduledAttendance: true,
      sites: [{ id: "site-a", name: "المصنع", latitude: 24, longitude: 46, radiusMeters: 300 }],
    }),
  });

  // Assign factory-night effective 2027-03-01, then schedule switch to factory-day effective 2027-03-03
  expect((await fetch(`${base}/hr/assignments`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ user_ids: [1], shift_id: "factory-night", effective_date: "2027-03-01" }),
  })).status).toBe(200);
  expect((await fetch(`${base}/hr/assignments`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ user_ids: [1], shift_id: "factory-day", effective_date: "2027-03-03" }),
  })).status).toBe(200);

  // Verify assignment history preserved both records with effective_date
  const hrData = await (await fetch(`${base}/hr/data`, { headers: adminHeaders })).json() as any;
  const userHistory = hrData.history.filter((h: any) => h.user_id === 1);
  expect(userHistory).toHaveLength(2);
  expect(userHistory.map((h: any) => h.shift_id)).toEqual(["factory-day", "factory-night"]);

  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    // On 2027-03-01 at 19:30, factory-night is active (before 2027-03-03 effective date of factory-day)
    jest.setSystemTime(new Date("2027-03-01T19:30:00+03:00"));
    expect((await punch("check_in")).status).toBe(200);

    // At 07:01 next day (past 07:00 cutoff_time), session closes as missing_checkout without fake checkout
    jest.setSystemTime(new Date("2027-03-02T07:01:00+03:00"));
    await reconcileAttendanceSessions(1);
    const { rows: [expired] } = await pool.query("SELECT shift_id, shift_date::text, session_status, check_out_at FROM attendance_sessions WHERE user_id=1");
    expect(expired).toMatchObject({ shift_id: "factory-night", shift_date: "2027-03-01", session_status: "missing_checkout", check_out_at: null });
    expect((await pool.query("SELECT * FROM attendance_events WHERE user_id=1 AND action='check_out'")).rows).toHaveLength(0);

    // On 2027-03-03 at 07:00, factory-day is now active due to effective_date
    jest.setSystemTime(new Date("2027-03-03T07:00:00+03:00"));
    expect((await punch("check_in")).status).toBe(200);
    const { rows: sessions } = await pool.query("SELECT shift_id, shift_date::text FROM attendance_sessions WHERE user_id=1 ORDER BY id");
    expect(sessions[1]).toEqual({ shift_id: "factory-day", shift_date: "2027-03-03" });

    // Deactivate & reactivate a shift via PATCH /hr/shifts/:id/active
    expect((await fetch(`${base}/hr/shifts/factory-night/active`, {
      method: "PATCH", headers: adminHeaders, body: JSON.stringify({ is_active: false }),
    })).status).toBe(200);
    expect((await fetch(`${base}/hr/shifts/factory-night/active`, {
      method: "PATCH", headers: adminHeaders, body: JSON.stringify({ is_active: true }),
    })).status).toBe(200);
  } finally {
    jest.useRealTimers();
    await pool.query("DELETE FROM user_shift_assignments WHERE user_id=1");
  }
});
