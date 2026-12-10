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
import { enforceAttendanceLocation, readAttendanceEffectiveDate, readAttendancePolicy, sessionGpsAccuracyPolicy } from "../attendance-policy";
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
  await expect(assertAttendanceReleaseReady()).rejects.toThrow("Attendance schema is not ready");
  await pool.query(readFileSync("migrations/0036_attendance_correction_audit.sql", "utf8"));
  await expect(assertAttendanceReleaseReady()).rejects.toThrow("Attendance location policy is missing");
  for (let retry = 0; retry < 2; retry++) {
    await pool.query(readFileSync("migrations/0034_factory_attendance_shifts.sql", "utf8"));
    await pool.query(readFileSync("migrations/0035_unified_sites_and_shifts.sql", "utf8"));
    await pool.query(readFileSync("migrations/0036_attendance_correction_audit.sql", "utf8"));
    await pool.query(readFileSync("migrations/0037_shift_late_checkin_minutes.sql", "utf8"));
  }
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    const id = Number(req.header("x-user"));
    if (id) req.user = { id, permissions: req.header("x-admin") === "yes" ? ["admin"] : (req.header("x-permissions") ?? "").split(",").filter(Boolean) } as never;
    next();
  });
  app.use("/self", self); app.use("/hr", hr); app.use("/factory-attendance", factory);
  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
    res.status(error.status ?? 500).json({ message: error.message, ...(error.code ? { code: error.code } : {}) }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
beforeEach(async () => {
  await pool.query("TRUNCATE attendance_events,attendance_sessions,attendance_day_exceptions,attendance_correction_logs,administrative_requests RESTART IDENTITY CASCADE");
  await pool.query("DELETE FROM system_settings WHERE setting_key IN ('weekly_holiday_day','overtime_factor','enable_holiday_overtime')");
  await pool.query("UPDATE users SET status='active',include_in_attendance=true,is_system_user=false,service_start_date=NULL");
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

test("GPS accuracy rules unify geofenced daily, scheduled and constrained sessions while supporting grandfathered overrides", async () => {
  const current = { ...await readAttendancePolicy(), gpsAccuracyThresholdMeters: 200 };
  const site = { id: "synthetic", name: "Synthetic site", latitude: 24, longitude: 46, radiusMeters: 200 };
  const configured = { ...current, sites: [site], scheduledAttendance: false };
  const inside = { ...location, accuracy: 201 };
  const outside = { latitude: 25, longitude: 46, accuracy: 5 };

  // New geofenced daily sessions enforce accuracy and keep distance independent.
  for (const accuracy of [199, 200]) {
    expect(enforceAttendanceLocation(configured, { ...location, accuracy })?.id).toBe(site.id);
  }
  expect(() => enforceAttendanceLocation(configured, inside)).toThrow(
    expect.objectContaining({ status: 403, code: "LOW_LOCATION_ACCURACY" }),
  );
  // Grandfathered override allows weak accuracy inside the site, but never bypasses distance.
  expect(enforceAttendanceLocation(configured, inside, undefined, 200, false)?.id).toBe(site.id);
  expect(() => enforceAttendanceLocation(configured, outside, undefined, 200, false)).toThrow(
    expect.objectContaining({ status: 403, code: "OUTSIDE_GEOFENCE" }),
  );
  expect(() => enforceAttendanceLocation(configured, outside)).toThrow(
    expect.objectContaining({ status: 403, code: "OUTSIDE_GEOFENCE" }),
  );

  for (const constrained of [false, true]) {
    const checked = { ...configured, scheduledAttendance: !constrained };
    const sites = constrained ? [site] : undefined;
    for (const accuracy of [199, 200]) {
      expect(enforceAttendanceLocation(checked, { ...location, accuracy }, sites)?.id).toBe(site.id);
    }
    expect(() => enforceAttendanceLocation(checked, inside, sites)).toThrow(
      expect.objectContaining({ status: 403, code: "LOW_LOCATION_ACCURACY" }),
    );
    // A saved threshold wins over the current setting for subsequent actions.
    expect(enforceAttendanceLocation(checked, inside, sites, 250)?.id).toBe(site.id);
    expect(() => enforceAttendanceLocation(checked, { ...location, accuracy: 251 }, sites, 250)).toThrow(
      expect.objectContaining({ code: "LOW_LOCATION_ACCURACY" }),
    );
    expect(() => enforceAttendanceLocation(checked, outside, sites)).toThrow(
      expect.objectContaining({ code: "OUTSIDE_GEOFENCE" }),
    );
  }
  expect(enforceAttendanceLocation({ ...configured, geofenceEnabled: false }, outside)).toBeNull();
  expect(() => enforceAttendanceLocation({ ...configured, configured: false }, location)).toThrow(
    expect.objectContaining({ status: 409, code: "INVALID_GEOFENCE" }),
  );

  // sessionGpsAccuracyPolicy preserves pre-change open daily sessions and honors frozen snapshots.
  expect(sessionGpsAccuracyPolicy(
    { shift_id: "daily-session", policy_snapshot: { ...DEFAULT_ATTENDANCE_POLICY, gpsAccuracyThresholdMeters: 200 } },
    { scheduledAttendance: true, geofenceEnabled: true, gpsAccuracyThresholdMeters: 100 },
  )).toEqual({ enforceAccuracy: false, accuracyThresholdMeters: 200 });
  expect(sessionGpsAccuracyPolicy(
    { shift_id: "daily-session", policy_snapshot: { ...DEFAULT_ATTENDANCE_POLICY, gpsAccuracyThresholdMeters: 200, gpsAccuracyEnforced: true } },
    { scheduledAttendance: false, geofenceEnabled: true, gpsAccuracyThresholdMeters: 100 },
  )).toEqual({ enforceAccuracy: true, accuracyThresholdMeters: 200 });
});

test("grandfathered open daily session completes break and checkout with weak GPS while new daily sessions reject weak readings without writing events or touching payroll", async () => {
  const savedPolicy = { ...policy, scheduledAttendance: false, geofenceEnabled: true, gpsAccuracyThresholdMeters: 200 };
  await pool.query("UPDATE system_settings SET setting_value=$1 WHERE setting_key='attendance_session_policy'",
    [JSON.stringify(savedPolicy)]);
  const payrollBefore = (await pool.query("SELECT * FROM payroll_months ORDER BY month")).rows;

  // 1. Pre-change open daily session (no gpsAccuracyEnforced in policy_snapshot, even though threshold was saved).
  const legacyStart = new Date(Date.now() - 60 * 60_000);
  const legacyId = await createSession(1, legacyStart);
  await pool.query(
    "UPDATE attendance_sessions SET policy_snapshot = $1::jsonb WHERE id = $2",
    [JSON.stringify({ ...DEFAULT_ATTENDANCE_POLICY, gpsAccuracyThresholdMeters: 200 }), legacyId],
  );
  const legacyState = await (await fetch(`${base}/self/attendance`, { headers })).json() as any;
  expect(legacyState.currentSession.gpsAccuracyEnforced).toBe(false);
  expect(legacyState.currentSession.gpsAccuracyThresholdMeters).toBe(200);

  // Even a grandfathered session still rejects outside-site readings without saving an event.
  const eventsBeforeOutside = (await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows;
  const outsideReject = await punch("break_start", { latitude: 25, accuracy: 500 });
  expect(outsideReject.status).toBe(403);
  expect(outsideReject.body.code).toBe("OUTSIDE_GEOFENCE");
  expect((await pool.query("SELECT * FROM attendance_events ORDER BY id")).rows).toEqual(eventsBeforeOutside);

  // Grandfathered session completes break_start, break_end, and check_out with weak GPS readings (500m > 200m).
  for (const action of ["break_start", "break_end", "check_out"] as const) {
    const res = await punch(action, { accuracy: 500 });
    expect(res.status).toBe(200);
  }
  const { rows: [legacyClosed] } = await pool.query("SELECT session_status FROM attendance_sessions WHERE id=$1", [legacyId]);
  expect(legacyClosed.session_status).toBe("completed");
  expect((await pool.query("SELECT * FROM payroll_months ORDER BY month")).rows).toEqual(payrollBefore);

  // 2. New geofenced daily session (user 2) rejects weak readings on all four actions with no persisted rejected events.
  const user2Headers = { "content-type": "application/json", "x-user": "2" };
  const punch2 = async (action: string, extra = {}) => {
    const response = await fetch(`${base}/self/attendance`, {
      method: "POST", headers: user2Headers,
      body: JSON.stringify({ action, ...location, ...extra }),
    });
    return { status: response.status, body: await response.json() as any };
  };

  for (const [index, action] of (["check_in", "break_start", "break_end", "check_out"] as const).entries()) {
    const eventsBefore = (await pool.query("SELECT * FROM attendance_events WHERE user_id=2 ORDER BY id")).rows;
    const sessionsBefore = (await pool.query("SELECT * FROM attendance_sessions WHERE user_id=2 ORDER BY id")).rows;

    // Weak reading inside site is rejected with 403 LOW_LOCATION_ACCURACY and writes nothing.
    const weak = await punch2(action, { accuracy: 201 });
    expect(weak.status).toBe(403);
    expect(weak.body.code).toBe("LOW_LOCATION_ACCURACY");
    expect((await pool.query("SELECT * FROM attendance_events WHERE user_id=2 ORDER BY id")).rows).toEqual(eventsBefore);
    expect((await pool.query("SELECT * FROM attendance_sessions WHERE user_id=2 ORDER BY id")).rows).toEqual(sessionsBefore);

    // Outside site with good GPS accuracy is rejected with 403 OUTSIDE_GEOFENCE and writes nothing.
    const far = await punch2(action, { latitude: 25, accuracy: 5 });
    expect(far.status).toBe(403);
    expect(far.body.code).toBe("OUTSIDE_GEOFENCE");
    expect((await pool.query("SELECT * FROM attendance_events WHERE user_id=2 ORDER BY id")).rows).toEqual(eventsBefore);

    // Boundary reading (accuracy === 200) inside site succeeds.
    expect((await punch2(action, { accuracy: 200 })).status).toBe(200);
    const eventsAfter = (await pool.query("SELECT action,accuracy::text FROM attendance_events WHERE user_id=2 ORDER BY id")).rows;
    expect(eventsAfter).toHaveLength(index + 1);
    expect(eventsAfter[index]).toEqual({ action, accuracy: "200.00" });
  }

  const { rows: [newSession] } = await pool.query("SELECT session_status,policy_snapshot FROM attendance_sessions WHERE user_id=2");
  expect(newSession.session_status).toBe("completed");
  expect(newSession.policy_snapshot.gpsAccuracyThresholdMeters).toBe(200);
  expect(newSession.policy_snapshot.gpsAccuracyEnforced).toBe(true);
  expect((await pool.query("SELECT * FROM payroll_months ORDER BY month")).rows).toEqual(payrollBefore);
});

test("toggling factory mode or changing GPS accuracy threshold mid-session honors the frozen session snapshot", async () => {
  const site = { id: "site-transition", name: "Synthetic Factory", latitude: 24, longitude: 46, radiusMeters: 200 };
  const saveFactory = (body: Record<string, unknown>) => fetch(`${base}/factory-attendance`, {
    method: "PUT", headers: adminHeaders, body: JSON.stringify({ sites: [site], ...body }),
  });
  const payrollBefore = (await pool.query("SELECT * FROM payroll_months ORDER BY month")).rows;

  // Case A: Pre-change open daily session stays grandfathered even if factory switches to scheduled mode and tightens threshold to 50m.
  expect((await saveFactory({ scheduledAttendance: false, gpsAccuracyThresholdMeters: 200 })).status).toBe(200);
  const legacyId = await createSession(1, new Date(Date.now() - 30 * 60_000));
  await pool.query(
    "UPDATE attendance_sessions SET policy_snapshot = $1::jsonb WHERE id = $2",
    [JSON.stringify({ ...DEFAULT_ATTENDANCE_POLICY, gpsAccuracyThresholdMeters: 200 }), legacyId],
  );
  expect((await saveFactory({ scheduledAttendance: true, gpsAccuracyThresholdMeters: 50 })).status).toBe(200);

  const legacyView = await (await fetch(`${base}/self/attendance`, { headers })).json() as any;
  expect(legacyView.currentSession.gpsAccuracyEnforced).toBe(false);
  expect(legacyView.currentSession.gpsAccuracyThresholdMeters).toBe(200);
  expect((await punch("break_start", { accuracy: 500 })).status).toBe(200);
  expect((await punch("break_end", { accuracy: 500 })).status).toBe(200);
  expect((await punch("check_out", { accuracy: 500 })).status).toBe(200);

  // Case B: New geofenced daily session freezes threshold=200 & enforced=true; tightening to 100 or loosening to 500 mid-session does not alter it.
  expect((await saveFactory({ scheduledAttendance: false, gpsAccuracyThresholdMeters: 200 })).status).toBe(200);
  const user2Headers = { "content-type": "application/json", "x-user": "2" };
  const punch2 = async (action: string, extra = {}) => {
    const response = await fetch(`${base}/self/attendance`, {
      method: "POST", headers: user2Headers,
      body: JSON.stringify({ action, ...location, ...extra }),
    });
    return { status: response.status, body: await response.json() as any };
  };

  expect((await punch2("check_in", { accuracy: 180 })).status).toBe(200);
  // Switch factory to scheduledAttendance=true AND tighten GPS threshold from 200m to 100m.
  expect((await saveFactory({ scheduledAttendance: true, gpsAccuracyThresholdMeters: 100 })).status).toBe(200);
  const tightenedView = await (await fetch(`${base}/self/attendance`, { headers: user2Headers })).json() as any;
  expect(tightenedView.policy.gpsAccuracyThresholdMeters).toBe(100);
  expect(tightenedView.currentSession.gpsAccuracyEnforced).toBe(true);
  expect(tightenedView.currentSession.gpsAccuracyThresholdMeters).toBe(200);

  // 150m exceeds new 100m setting, but is allowed by the frozen 200m snapshot.
  expect((await punch2("break_start", { accuracy: 150 })).status).toBe(200);
  // 201m exceeds the frozen 200m snapshot and is rejected without writing an event.
  const eventsBeforeReject = (await pool.query("SELECT * FROM attendance_events WHERE user_id=2 ORDER BY id")).rows;
  const rejectedBreakEnd = await punch2("break_end", { accuracy: 201 });
  expect(rejectedBreakEnd.status).toBe(403);
  expect(rejectedBreakEnd.body.code).toBe("LOW_LOCATION_ACCURACY");
  expect((await pool.query("SELECT * FROM attendance_events WHERE user_id=2 ORDER BY id")).rows).toEqual(eventsBeforeReject);

  // Now loosen factory threshold to 500m and switch back to daily mode; frozen 200m still applies.
  expect((await saveFactory({ scheduledAttendance: false, gpsAccuracyThresholdMeters: 500 })).status).toBe(200);
  const stillRejected = await punch2("break_end", { accuracy: 250 });
  expect(stillRejected.status).toBe(403);
  expect(stillRejected.body.code).toBe("LOW_LOCATION_ACCURACY");
  expect((await punch2("break_end", { accuracy: 200 })).status).toBe(200);
  expect((await punch2("check_out", { accuracy: 200 })).status).toBe(200);

  // Case C: Scheduled shift session freezes threshold=150 & enforced=true; switching factory to daily mode and 500m mid-session still honors 150m.
  expect((await saveFactory({ scheduledAttendance: true, gpsAccuracyThresholdMeters: 150 })).status).toBe(200);
  await pool.query(`INSERT INTO user_shift_assignments(user_id,shift_id,assigned_at)
    VALUES (99,'factory-night','2027-01-01T00:00:00+03:00')`);
  const adminPunch = async (action: string, extra = {}) => {
    const response = await fetch(`${base}/self/attendance`, {
      method: "POST", headers: adminHeaders,
      body: JSON.stringify({ action, ...location, ...extra }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    jest.setSystemTime(new Date("2027-01-02T20:00:00+03:00"));
    expect((await adminPunch("check_in", { accuracy: 150 })).status).toBe(200);
    expect((await saveFactory({ scheduledAttendance: false, gpsAccuracyThresholdMeters: 500 })).status).toBe(200);
    jest.setSystemTime(new Date("2027-01-03T07:00:00+03:00"));
    const scheduledReject = await adminPunch("check_out", { accuracy: 200 });
    expect(scheduledReject.status).toBe(403);
    expect(scheduledReject.body.code).toBe("LOW_LOCATION_ACCURACY");
    expect((await adminPunch("check_out", { accuracy: 150 })).status).toBe(200);
  } finally {
    jest.useRealTimers();
    await pool.query("DELETE FROM user_shift_assignments WHERE user_id=99");
  }

  expect((await pool.query("SELECT * FROM payroll_months ORDER BY month")).rows).toEqual(payrollBefore);
});

test("factory policy keeps minimum permissions, revision conflicts, compatibility keys and financial snapshots intact", async () => {
  const settingsHeaders = { ...headers, "x-permissions": "manage_settings" };
  const hrHeaders = { ...headers, "x-permissions": "manage_hr" };
  expect((await fetch(`${base}/factory-attendance`, { headers: hrHeaders })).status).toBe(403);
  expect((await fetch(`${base}/factory-attendance`, { headers })).status).toBe(403);
  const initial = await (await fetch(`${base}/factory-attendance`, { headers: settingsHeaders })).json() as any;
  expect(initial.configured).toBe(true);
  expect(initial.revision).toMatch(/^[a-f0-9]{64}$/);
  const sessionId = await createSession(1, new Date("2026-01-01T08:00:00+03:00"), new Date("2026-01-01T16:00:00+03:00"));
  const sessionBefore = (await pool.query("SELECT policy_snapshot FROM attendance_sessions WHERE id=$1", [sessionId])).rows[0];
  const payrollBefore = (await pool.query("SELECT * FROM payroll_months")).rows;
  const { configured: _configured, revision, ...editable } = initial;
  const save = (body: any) => fetch(`${base}/factory-attendance`, {
    method: "PUT", headers: settingsHeaders, body: JSON.stringify(body),
  });
  const responses = await Promise.all([
    save({ ...editable, revision, weeklyRestDay: "saturday", overtimeMultiplier: 1.75, restDayOvertimeEnabled: false }),
    save({ ...editable, revision, weeklyRestDay: "sunday", overtimeMultiplier: 2 }),
  ]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  const winner = await responses.find(r => r.status === 200)!.json() as any;
  const conflict = await responses.find(r => r.status === 409)!.json() as any;
  expect(conflict.code).toBe("SETTINGS_CONFLICT");
  expect(winner.revision).not.toBe(revision);
  // Replay exactly the winning request after a simulated lost response.
  const winningIndex = responses.findIndex(r => r.status === 200);
  const replay = await save(winningIndex === 0
    ? { ...editable, revision, weeklyRestDay: "saturday", overtimeMultiplier: 1.75, restDayOvertimeEnabled: false }
    : { ...editable, revision, weeklyRestDay: "sunday", overtimeMultiplier: 2 });
  expect(replay.status).toBe(200);
  expect((await replay.json() as any).revision).toBe(winner.revision);
  const legacy = Object.fromEntries((await pool.query(
    "SELECT setting_key,setting_value FROM system_settings WHERE setting_key IN ('weekly_holiday_day','overtime_factor','enable_holiday_overtime')",
  )).rows.map(row => [row.setting_key, row.setting_value]));
  expect(legacy).toEqual({ weekly_holiday_day: winner.weeklyRestDay, overtime_factor: winner.overtimeMultiplier.toFixed(2),
    enable_holiday_overtime: String(winner.restDayOvertimeEnabled) });
  const hrView = await (await fetch(`${base}/hr/data`, { headers: hrHeaders })).json() as any;
  expect(hrView.factoryPolicy.weeklyRestDay).toBe(winner.weeklyRestDay);
  expect(hrView.factoryPolicy.overtimeMultiplier).toBe(winner.overtimeMultiplier);
  // The legacy HR editor must preserve the latest centrally owned settings,
  // even when its request contains the older complete policy.
  const hrSave = await fetch(`${base}/hr/attendance-policy`, { method: "PUT", headers: hrHeaders,
    body: JSON.stringify({ ...policy, weeklyRestDay: "monday", overtimeMultiplier: 3 }) });
  expect(hrSave.status).toBe(200);
  expect((await hrSave.json() as any).weeklyRestDay).toBe(winner.weeklyRestDay);
  expect((await pool.query("SELECT policy_snapshot FROM attendance_sessions WHERE id=$1", [sessionId])).rows[0]).toEqual(sessionBefore);
  expect((await pool.query("SELECT * FROM payroll_months")).rows).toEqual(payrollBefore);
});

test("factory site removal clears legacy shift site references and never resurrects legacy center", async () => {
  const sites = [
    { id: "safe-main", name: "Main fixture", latitude: 24, longitude: 46, radiusMeters: 300 },
    { id: "safe-other", name: "Other fixture", latitude: 25, longitude: 47, radiusMeters: 300 },
  ];
  const save = (body: any) => fetch(`${base}/factory-attendance`, {
    method: "PUT", headers: adminHeaders, body: JSON.stringify(body),
  });
  expect((await save({ sites, scheduledAttendance: true })).status).toBe(200);
  await pool.query(`INSERT INTO shift_definitions(id,name_ar,start_time,end_time,allowed_site_ids)
    VALUES('safe-site-shift','Fixture','07:00','15:00','["safe-other"]'::jsonb)`);
  try {
    const removal = await save({ sites: [sites[0]], scheduledAttendance: true, weeklyRestDay: "monday" });
    expect(removal.status).toBe(200);
    const after = await (await fetch(`${base}/factory-attendance`, { headers: adminHeaders })).json() as any;
    expect(after.sites).toEqual([sites[0]]);
    expect((await readAttendancePolicy()).centerLat).toBeNull();
    expect((await pool.query("SELECT allowed_site_ids FROM shift_definitions WHERE id='safe-site-shift'"))
      .rows[0].allowed_site_ids).toBeNull();
    // Open-session geofencing also requires a real approved site. Removing
    // the last point cannot fall back to the legacy center or disable checks.
    expect((await save({ sites: [], scheduledAttendance: false })).status).toBe(400);
    expect((await readAttendancePolicy()).sites).toEqual([sites[0]]);
    const invalid = await save({ sites: [{ ...sites[0], latitude: 100 }], scheduledAttendance: true });
    expect(invalid.status).toBe(400);
  } finally {
    await pool.query("DELETE FROM shift_definitions WHERE id='safe-site-shift'");
  }
});

test("factory response distinguishes unconfigured defaults from server-approved sites", async () => {
  await pool.query("DELETE FROM system_settings WHERE setting_key='attendance_session_policy'");
  const response = await fetch(`${base}/factory-attendance`, { headers: adminHeaders });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ configured: false, sites: [], scheduledAttendance: false });
});

test("replacing a site assigns an independent identity and rejects duplicate explicit IDs", async () => {
  const sites = [
    { id: "site-1", name: "First fixture", latitude: 24, longitude: 46, radiusMeters: 300 },
    { id: "site-2", name: "Second fixture", latitude: 25, longitude: 47, radiusMeters: 300 },
  ];
  const save = (sites: unknown[]) => fetch(`${base}/factory-attendance`, {
    method: "PUT", headers: adminHeaders, body: JSON.stringify({ sites, scheduledAttendance: true }),
  });
  expect((await save(sites)).status).toBe(200);
  const replacement = { name: "Different location", latitude: 26, longitude: 48, radiusMeters: 300 };
  // Duplicate explicit IDs must not get silently renamed into another site.
  expect((await save([sites[0], { ...replacement, id: sites[0].id }])).status).toBe(400);
  // Omitting an ID on a replacement site creates a new independent ID, never reusing "site-2".
  const replaced = await save([sites[0], replacement]);
  expect(replaced.status).toBe(200);
  const savedSites = (await replaced.json() as any).sites;
  expect(savedSites).toHaveLength(2);
  expect(savedSites[0].id).toBe("site-1");
  expect(savedSites[1].id).not.toBe("site-2");
});

test("shifts never persist per-shift site restrictions even concurrently with site removal", async () => {
  const sites = [
    { id: "race-kept", name: "Kept fixture", latitude: 24, longitude: 46, radiusMeters: 300 },
    { id: "race-removed", name: "Removed fixture", latitude: 25, longitude: 47, radiusMeters: 300 },
  ];
  expect((await fetch(`${base}/factory-attendance`, { method: "PUT", headers: adminHeaders,
    body: JSON.stringify({ sites, scheduledAttendance: true }) })).status).toBe(200);
  try {
    const [shift, removal] = await Promise.all([
      fetch(`${base}/hr/shifts`, { method: "POST", headers: adminHeaders, body: JSON.stringify({
        id: "race-shift", name_ar: "Fixture", start_time: "07:00", end_time: "15:00",
        allowed_site_ids: ["race-removed"],
      }) }),
      fetch(`${base}/factory-attendance`, { method: "PUT", headers: adminHeaders,
        body: JSON.stringify({ sites: [sites[0]], scheduledAttendance: true }) }),
    ]);
    expect(shift.status).toBe(201);
    expect(removal.status).toBe(200);
    const { rows } = await pool.query("SELECT allowed_site_ids FROM shift_definitions WHERE id='race-shift'");
    expect(rows[0].allowed_site_ids).toBeNull();
  } finally {
    await pool.query("DELETE FROM shift_definitions WHERE id='race-shift'");
  }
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
    reason: "Missing checkout confirmed by supervisor",
    expected_events: events.map(row => ({ id: row.id, updated_at: row.updated_at.toISOString() })),
    events: [...events.map(row => ({ id: row.id, action: row.action, occurred_at: row.occurred_at.toISOString() })),
      { action: "check_out", occurred_at: end.toISOString() }] };
  const denied = await fetch(`${base}/hr/attendance-corrections`, { method: "POST", headers, body: JSON.stringify(body) });
  expect(denied.status).toBe(403);
  const missingReason = await fetch(`${base}/hr/attendance-corrections`, {
    method: "POST", headers: adminHeaders, body: JSON.stringify({ ...body, reason: "" }),
  });
  expect(missingReason.status).toBe(400);
  const corrected = await fetch(`${base}/hr/attendance-corrections`, { method: "POST", headers: adminHeaders, body: JSON.stringify(body) });
  expect(await corrected.json()).toEqual({ success: true });
  const logs = await (await fetch(`${base}/hr/attendance-corrections?user_id=1&shift_date=${attendanceDay(start)}`, { headers: adminHeaders })).json() as any[];
  expect(logs).toHaveLength(1);
  expect(logs[0].reason).toBe("Missing checkout confirmed by supervisor");
  expect(logs[0].actor_id).toBe(99);
  expect(logs[0].original_events).toHaveLength(1);
  expect(logs[0].corrected_events).toHaveLength(2);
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
  const body = { session_id: null, user_id: 1, shift_date: "2026-11-30", reason: "Overnight manual entry", expected_events: [],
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

test("factory sites govern all shifts (ignoring legacy shift geofence) and stay fixed for an open session", async () => {
  const response = await fetch(`${base}/factory-attendance`, { method: "PUT", headers: adminHeaders,
    body: JSON.stringify({ scheduledAttendance: true,
      sites: [{ name: "Factory", latitude: 24, longitude: 46, radiusMeters: 300 }] }) });
  expect(response.status).toBe(200);
  const legacyShiftCoords = { latitude: 25, longitude: 46 };
  await pool.query(`UPDATE shift_definitions SET geofence_enabled=true, geofence_center_lat=25,
    geofence_center_lng=46, geofence_radius_meters=300 WHERE id='factory-night';
    INSERT INTO user_shift_assignments(user_id,shift_id,assigned_at) VALUES (1,'factory-night','2027-01-01T00:00:00+03:00');`);
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    jest.setSystemTime(new Date("2027-01-02T20:00:00+03:00"));
    // Legacy shift coordinates are ignored; only Factory Settings sites are accepted
    expect((await punch("check_in", legacyShiftCoords)).status).toBe(403);
    expect((await punch("check_in")).status).toBe(200);
    // Changing factory sites while a session is open does not alter the open session's frozen snapshot
    expect((await fetch(`${base}/factory-attendance`, { method: "PUT", headers: adminHeaders,
      body: JSON.stringify({ scheduledAttendance: true,
        sites: [{ name: "Relocated", latitude: 26, longitude: 46, radiusMeters: 300 }] }) })).status).toBe(200);
    jest.setSystemTime(new Date("2027-01-03T07:00:00+03:00"));
    expect((await punch("check_out", { latitude: 26, longitude: 46 })).status).toBe(403);
    expect((await punch("check_out")).status).toBe(200);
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
    // Punch outside all factory sites is rejected
    expect((await punch("check_in", { latitude: 26.0, longitude: 47.0, accuracy: 20 })).status).toBe(403);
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

test("daily attendance log and period summary reconcile 100% across normal, late, early, absent-after-cutoff, leave, incomplete, overnight month-end, and shift reassignment", async () => {
  const sites = [
    { id: "site-main", name: "المصنع الرئيسي", latitude: 24, longitude: 46, radiusMeters: 300 },
  ];
  expect((await fetch(`${base}/factory-attendance`, {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      scheduledAttendance: true,
      sites,
      weeklyRestDay: "friday",
      dailyBasicHours: 8,
      overtimeMultiplier: 1.5,
      maxDailyOvertimeHours: 4,
    }),
  })).status).toBe(200);

  // Set service_start_date for users 1 and 2 before the test range
  await pool.query("UPDATE users SET service_start_date = '2026-11-01' WHERE id IN (1, 2, 99)");

  // User 1: factory-night effective 2026-11-28, reassigned to factory-day effective 2026-12-02
  expect((await fetch(`${base}/hr/assignments`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ user_ids: [1], shift_id: "factory-night", effective_date: "2026-11-28" }),
  })).status).toBe(200);
  expect((await fetch(`${base}/hr/assignments`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ user_ids: [1], shift_id: "factory-day", effective_date: "2026-12-02" }),
  })).status).toBe(200);

  // User 2: factory-day effective 2026-11-28
  expect((await fetch(`${base}/hr/assignments`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ user_ids: [2], shift_id: "factory-day", effective_date: "2026-11-28" }),
  })).status).toBe(200);

  // Approved leave for User 2 on 2026-12-01
  await pool.query(`INSERT INTO administrative_requests(user_id, type, title, details, status, leave_start_date, leave_end_date)
    VALUES (2, 'leave', 'Annual leave', 'Approved', 'approved', '2026-12-01', '2026-12-01')`);

  const punchAs = async (userId: number, action: string) => {
    const response = await fetch(`${base}/self/attendance`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-user": String(userId) },
      body: JSON.stringify({ action, latitude: 24, longitude: 46, accuracy: 10 }),
    });
    return { status: response.status, body: await response.json() as any };
  };

  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    // --- 2026-11-29 (Sunday): User 2 normal attendance 07:00-17:00 (8h regular + 2h overtime) ---
    jest.setSystemTime(new Date("2026-11-29T07:00:00+03:00"));
    expect((await punchAs(2, "check_in")).status).toBe(200);
    jest.setSystemTime(new Date("2026-11-29T17:00:00+03:00"));
    expect((await punchAs(2, "check_out")).status).toBe(200);

    // --- 2026-11-30 (Monday, month-end):
    // User 1 overnight night shift 19:25 -> 2026-12-01 05:00 (25m late, 8h regular + 1h35m overtime = 95m OT)
    jest.setSystemTime(new Date("2026-11-30T19:25:00+03:00"));
    expect((await punchAs(1, "check_in")).status).toBe(200);

    // User 2 on 2026-11-30: checks in at 07:00, never checks out -> incomplete after 19:00 cutoff
    jest.setSystemTime(new Date("2026-11-30T07:00:00+03:00"));
    expect((await punchAs(2, "check_in")).status).toBe(200);

    // Finish User 1's overnight month-end shift on 2026-12-01 at 05:00
    jest.setSystemTime(new Date("2026-12-01T05:00:00+03:00"));
    expect((await punchAs(1, "check_out")).status).toBe(200);

    // --- 2026-12-01 (Tuesday):
    // User 2 has approved leave.
    // User 1 has factory-night (19:00-03:00, cutoff 07:00 Dec 2) and does NOT punch in.
    // Verify at 2026-12-02T02:00+03:00 (past midnight, BEFORE 07:00 cutoff), User 1 is NOT marked absent yet!
    jest.setSystemTime(new Date("2026-12-02T02:00:00+03:00"));
    const beforeCutoff = await (await fetch(`${base}/hr/daily-attendance?date=2026-12-01&user_id=1`, { headers: adminHeaders })).json() as any;
    expect(beforeCutoff.rows[0].status).toBe("scheduled");
    expect(beforeCutoff.rows[0].shiftId).toBe("factory-night");

    // --- 2026-12-02 (Wednesday):
    // User 1 is now on factory-day (07:00-15:00). Checks in at 07:00, leaves early at 14:20 via manual correction (40m early).
    jest.setSystemTime(new Date("2026-12-02T07:00:00+03:00"));
    expect((await punchAs(1, "check_in")).status).toBe(200);

    // Check while User 1 is on_duty at 10:00 (User 2 has not punched in yet, cutoff is 19:00 -> NOT absent!)
    jest.setSystemTime(new Date("2026-12-02T10:00:00+03:00"));
    const midDay = await (await fetch(`${base}/hr/daily-attendance?date=2026-12-02`, { headers: adminHeaders })).json() as any;
    const u1Mid = midDay.rows.find((r: any) => r.userId === 1);
    const u2Mid = midDay.rows.find((r: any) => r.userId === 2);
    expect(u1Mid.status).toBe("on_duty");
    expect(u1Mid.shiftId).toBe("factory-day");
    expect(u1Mid.siteId).toBe("site-main");
    expect(u1Mid.siteName).toBe("المصنع الرئيسي");
    expect(u2Mid.status).toBe("scheduled"); // Never absent before cutoff!

    // Advance to 2026-12-02T19:30+03:00 (past 19:00 cutoff):
    // - User 1's open session on 2026-12-02 expires -> correct it with 14:20 early departure (40m early)
    // - User 2 with no punch on 2026-12-02 is now ABSENT!
    jest.setSystemTime(new Date("2026-12-02T19:30:00+03:00"));
    const afterCutoffDay = await (await fetch(`${base}/hr/daily-attendance?date=2026-12-02`, { headers: adminHeaders })).json() as any;
    const u1BeforeFix = afterCutoffDay.rows.find((r: any) => r.userId === 1);
    const u2AfterCutoff = afterCutoffDay.rows.find((r: any) => r.userId === 2);
    expect(u1BeforeFix.status).toBe("incomplete");
    expect(u2AfterCutoff.status).toBe("absent");

    // Administratively correct User 1 on 2026-12-02 to 07:00 -> 14:20 (early departure by 40m) with mandatory reason
    const fixRes = await fetch(`${base}/hr/attendance-corrections`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        session_id: u1BeforeFix.sessionId,
        user_id: 1,
        shift_date: "2026-12-02",
        reason: "Approved early departure at 14:20",
        expected_events: u1BeforeFix.expectedEvents.map((e: any) => ({ id: e.id, updated_at: e.updatedAt })),
        events: [
          { id: u1BeforeFix.expectedEvents[0].id, action: "check_in", occurred_at: "2026-12-02T07:00:00+03:00" },
          { action: "check_out", occurred_at: "2026-12-02T14:20:00+03:00" },
        ],
      }),
    });
    expect(fixRes.status).toBe(200);

    // Verify filters on GET /hr/daily-attendance
    const earlyFiltered = await (await fetch(`${base}/hr/daily-attendance?date=2026-12-02&status=early_departure&shift_id=factory-day&site_id=site-main`, { headers: adminHeaders })).json() as any;
    expect(earlyFiltered.rows).toHaveLength(1);
    expect(earlyFiltered.rows[0]).toMatchObject({
      userId: 1,
      status: "early_departure",
      earlyDepartureMinutes: 40,
      regularMinutes: 440,
      overtimeMinutes: 0,
      correctionCount: 1,
    });

    // Verify month-end overnight shift on 2026-11-30 is accounted in November (late by 25m)
    const nov30 = await (await fetch(`${base}/hr/daily-attendance?date=2026-11-30`, { headers: adminHeaders })).json() as any;
    const u1Nov30 = nov30.rows.find((r: any) => r.userId === 1);
    const u2Nov30 = nov30.rows.find((r: any) => r.userId === 2);
    expect(u1Nov30).toMatchObject({
      shiftId: "factory-night",
      status: "late",
      lateMinutes: 25,
      regularMinutes: 480,
      overtimeMinutes: 95,
      actualMinutes: 575,
    });
    expect(u2Nov30).toMatchObject({
      shiftId: "factory-day",
      status: "incomplete",
      actualMinutes: 0,
    });

    // Verify approved leave on 2026-12-01 for User 2 and absent-after-cutoff for User 1
    const dec01 = await (await fetch(`${base}/hr/daily-attendance?date=2026-12-01`, { headers: adminHeaders })).json() as any;
    expect(dec01.rows.find((r: any) => r.userId === 2).status).toBe("leave");
    expect(dec01.rows.find((r: any) => r.userId === 1).status).toBe("absent");

    // --- 100% NUMERIC PARITY CHECK: Daily Log vs Period Summary over 2026-11-29..2026-12-02 ---
    const from = "2026-11-29";
    const to = "2026-12-02";
    const [dailyRangeRes, periodRes] = await Promise.all([
      fetch(`${base}/hr/daily-attendance?from=${from}&to=${to}`, { headers: adminHeaders }),
      fetch(`${base}/hr/attendance-summary?from=${from}&to=${to}`, { headers: adminHeaders }),
    ]);
    const dailyRange = await dailyRangeRes.json() as any;
    const periodSummary = await periodRes.json() as any;

    expect(periodSummary.rows.length).toBeGreaterThanOrEqual(2);
    for (const summaryRow of periodSummary.rows) {
      const empDaily = dailyRange.rows.filter((r: any) => r.userId === summaryRow.id);
      const expectedScheduled = empDaily.filter((r: any) => r.isScheduledWorkday).length;
      const expectedAttended = empDaily.filter((r: any) => ["present", "late", "early_departure"].includes(r.status)).length;
      const expectedAbsent = empDaily.filter((r: any) => r.status === "absent").length;
      const expectedLeave = empDaily.filter((r: any) => r.status === "leave").length;
      const expectedIncomplete = empDaily.filter((r: any) => r.status === "incomplete").length;
      const expectedRegular = empDaily.reduce((s: number, r: any) => s + r.regularMinutes, 0);
      const expectedOvertime = empDaily.reduce((s: number, r: any) => s + r.overtimeMinutes, 0);
      const expectedActual = empDaily.reduce((s: number, r: any) => s + r.actualMinutes, 0);
      const expectedLateMin = empDaily.reduce((s: number, r: any) => s + r.lateMinutes, 0);
      const expectedLateCount = empDaily.filter((r: any) => r.lateMinutes > 0).length;
      const expectedEarlyMin = empDaily.reduce((s: number, r: any) => s + r.earlyDepartureMinutes, 0);
      const expectedEarlyCount = empDaily.filter((r: any) => r.earlyDepartureMinutes > 0).length;
      const evaluable = expectedAttended + expectedAbsent + expectedIncomplete;
      const expectedAdherence = evaluable > 0 ? Math.min(100, Math.round((expectedAttended / evaluable) * 1000) / 10) : null;

      expect(summaryRow).toMatchObject({
        scheduledDays: expectedScheduled,
        attendedDays: expectedAttended,
        daysWorked: expectedAttended,
        absentDays: expectedAbsent,
        leaveDays: expectedLeave,
        incompleteDays: expectedIncomplete,
        regularMinutes: expectedRegular,
        overtimeMinutes: expectedOvertime,
        actualMinutes: expectedActual,
        workedMinutes: expectedActual,
        lateMinutes: expectedLateMin,
        lateCount: expectedLateCount,
        earlyDepartureMinutes: expectedEarlyMin,
        earlyDepartureCount: expectedEarlyCount,
        adherenceRate: expectedAdherence,
      });
    }

    // Also verify November-only summary includes the 2026-11-30 overnight shift and December-only does not duplicate it
    const novSummary = await (await fetch(`${base}/hr/attendance-summary?from=2026-11-29&to=2026-11-30&user_id=1`, { headers: adminHeaders })).json() as any;
    const decSummary = await (await fetch(`${base}/hr/attendance-summary?from=2026-12-01&to=2026-12-02&user_id=1`, { headers: adminHeaders })).json() as any;
    expect(novSummary.rows[0]).toMatchObject({ attendedDays: 1, regularMinutes: 480, overtimeMinutes: 95, lateMinutes: 25 });
    expect(decSummary.rows[0]).toMatchObject({ attendedDays: 1, absentDays: 1, regularMinutes: 440, overtimeMinutes: 0, earlyDepartureMinutes: 40 });

    // Verify combined search + shift_id filter intersects both criteria (excludes User 2 who matches "worker" but is on factory-day)
    const combinedSummary = await (await fetch(`${base}/hr/attendance-summary?from=2026-11-29&to=2026-11-30&search=worker&shift_id=factory-night`, { headers: adminHeaders })).json() as any;
    expect(combinedSummary.rows.map((r: any) => r.id)).toEqual([1]);
  } finally {
    jest.useRealTimers();
    await pool.query("DELETE FROM user_shift_assignments WHERE user_id IN (1, 2)");
  }
});

test("disabling geofenceEnabled in Factory Settings allows check-in and check-out from any location without GPS", async () => {
  const saveRes = await fetch(`${base}/factory-attendance`, {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      scheduledAttendance: false,
      geofenceEnabled: false,
      sites: [],
    }),
  });
  expect(saveRes.status).toBe(200);
  const saved = await saveRes.json() as any;
  expect(saved.geofenceEnabled).toBe(false);

  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    jest.setSystemTime(new Date("2027-03-10T08:00:00+03:00"));
    const checkIn = await fetch(`${base}/self/attendance`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "check_in" }),
    });
    expect(checkIn.status).toBe(200);

    // Re-enabling geofence mid-session does not block the already-open session from checking out
    const reEnable = await fetch(`${base}/factory-attendance`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        scheduledAttendance: false,
        geofenceEnabled: true,
        sites: [{ name: "Factory", latitude: 24, longitude: 46, radiusMeters: 300 }],
      }),
    });
    expect(reEnable.status).toBe(200);

    jest.setSystemTime(new Date("2027-03-10T16:00:00+03:00"));
    const checkOut = await fetch(`${base}/self/attendance`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "check_out" }),
    });
    expect(checkOut.status).toBe(200);
  } finally {
    jest.useRealTimers();
  }
});

test("shift late_checkin_minutes controls scheduled check-in window and checkInBlockReason explains why check-in is disabled", async () => {
  await fetch(`${base}/factory-attendance`, {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      scheduledAttendance: true,
      geofenceEnabled: false,
      sites: [],
    }),
  });
  await pool.query(
    `INSERT INTO shift_definitions(id, name_ar, name_en, start_time, end_time, early_checkin_minutes, late_checkin_minutes, late_checkout_minutes, break_minutes, is_active)
     VALUES('custom-late-window', 'وردية مرنة', 'Flexible shift', '19:00', '03:00', 60, 120, 180, 60, true)
     ON CONFLICT (id) DO UPDATE SET late_checkin_minutes = 120, is_active = true`,
  );
  await pool.query("DELETE FROM user_shift_assignments WHERE user_id = 1");
  await pool.query(
    `INSERT INTO user_shift_assignments(user_id, shift_id, assigned_at) VALUES(1, 'custom-late-window', '2026-01-01T00:00:00Z')`,
  );

  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] });
  try {
    // 21:30 Riyadh = 2.5h after 19:00 -> blocked with default 120m allowance
    jest.setSystemTime(new Date("2027-04-05T21:30:00+03:00"));
    const blockedRes = await fetch(`${base}/self/attendance`, { headers });
    const blocked = await blockedRes.json() as any;
    expect(blocked.allowedActions).toEqual([]);
    expect(blocked.checkInBlockReason?.code).toBe("OUTSIDE_CHECKIN_WINDOW");
    expect(blocked.checkInBlockReason?.messageAr).toContain("18:00");
    expect(blocked.checkInBlockReason?.messageAr).toContain("21:00");

    // Raise late_checkin_minutes to 240 (4h -> until 23:00) via HR shift update API
    const updateRes = await fetch(`${base}/hr/shifts/custom-late-window`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        name_ar: "وردية مرنة",
        name_en: "Flexible shift",
        start_time: "19:00",
        end_time: "03:00",
        early_checkin_minutes: 60,
        late_checkin_minutes: 240,
        late_checkout_minutes: 180,
        break_minutes: 60,
        is_active: true,
      }),
    });
    expect(updateRes.status).toBe(200);
    const updatedShift = await updateRes.json() as any;
    expect(updatedShift.late_checkin_minutes).toBe(240);

    // At 21:30 Riyadh, check-in is now allowed and checkInBlockReason is null
    const openRes = await fetch(`${base}/self/attendance`, { headers });
    const open = await openRes.json() as any;
    expect(open.allowedActions).toEqual(["check_in"]);
    expect(open.checkInBlockReason).toBeNull();
  } finally {
    jest.useRealTimers();
    await pool.query("DELETE FROM user_shift_assignments WHERE user_id = 1");
    await pool.query("DELETE FROM shift_definitions WHERE id = 'custom-late-window'");
  }
});

test("HR administrative correction allows saving incomplete records (check-in only or check-in + break start without checkout)", async () => {
  await fetch(`${base}/factory-attendance`, {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      scheduledAttendance: false,
      geofenceEnabled: false,
      sites: [],
    }),
  });

  // 1. Add a check-in-only record for a past date (no checkout) -> saved as missing_checkout
  const createPartial = await fetch(`${base}/hr/attendance-corrections`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      session_id: null,
      user_id: 2,
      shift_date: "2026-11-15",
      reason: "إضافة حضور مبدئي بانتظار تأكيد وقت الانصراف",
      expected_events: [],
      events: [
        { action: "check_in", occurred_at: "2026-11-15T08:00:00+03:00" },
      ],
    }),
  });
  expect(createPartial.status).toBe(200);

  const { rows: [sess1] } = await pool.query(
    "SELECT id, session_status, check_out_at FROM attendance_sessions WHERE user_id = 2 AND shift_date = '2026-11-15'",
  );
  expect(sess1.session_status).toBe("missing_checkout");
  expect(sess1.check_out_at).toBeNull();

  // 2. Add break_start to that incomplete session without check_out -> still succeeds
  const { rows: ev1 } = await pool.query(
    "SELECT id, action, occurred_at, updated_at FROM attendance_events WHERE session_id = $1 ORDER BY id",
    [sess1.id],
  );
  const addBreak = await fetch(`${base}/hr/attendance-corrections`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      session_id: sess1.id,
      user_id: 2,
      shift_date: "2026-11-15",
      reason: "إضافة بداية الاستراحة قبل تأكيد الانصراف",
      expected_events: ev1.map((e: any) => ({ id: e.id, updated_at: e.updated_at.toISOString() })),
      events: [
        { id: ev1[0].id, action: "check_in", occurred_at: "2026-11-15T08:05:00+03:00" },
        { action: "break_start", occurred_at: "2026-11-15T12:00:00+03:00" },
      ],
    }),
  });
  expect(addBreak.status).toBe(200);

  // 3. Attempting to add check_out while break is still open is still rejected
  const { rows: ev2 } = await pool.query(
    "SELECT id, action, occurred_at, updated_at FROM attendance_events WHERE session_id = $1 ORDER BY id",
    [sess1.id],
  );
  const badClose = await fetch(`${base}/hr/attendance-corrections`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      session_id: sess1.id,
      user_id: 2,
      shift_date: "2026-11-15",
      reason: "محاولة إغلاق بدون إنهاء الاستراحة",
      expected_events: ev2.map((e: any) => ({ id: e.id, updated_at: e.updated_at.toISOString() })),
      events: [
        ...ev2.map((e: any) => ({ id: e.id, action: e.action, occurred_at: e.occurred_at.toISOString() })),
        { action: "check_out", occurred_at: "2026-11-15T16:00:00+03:00" },
      ],
    }),
  });
  expect(badClose.status).toBe(409);

  // 4. Completing with break_end + check_out transitions session cleanly to completed
  const complete = await fetch(`${base}/hr/attendance-corrections`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      session_id: sess1.id,
      user_id: 2,
      shift_date: "2026-11-15",
      reason: "استكمال نهاية الاستراحة والانصراف",
      expected_events: ev2.map((e: any) => ({ id: e.id, updated_at: e.updated_at.toISOString() })),
      events: [
        ...ev2.map((e: any) => ({ id: e.id, action: e.action, occurred_at: e.occurred_at.toISOString() })),
        { action: "break_end", occurred_at: "2026-11-15T12:30:00+03:00" },
        { action: "check_out", occurred_at: "2026-11-15T16:00:00+03:00" },
      ],
    }),
  });
  expect(complete.status).toBe(200);
  const { rows: [sessFinal] } = await pool.query(
    "SELECT session_status, check_out_at FROM attendance_sessions WHERE id = $1",
    [sess1.id],
  );
  expect(sessFinal.session_status).toBe("completed");
  expect(sessFinal.check_out_at).not.toBeNull();
});
