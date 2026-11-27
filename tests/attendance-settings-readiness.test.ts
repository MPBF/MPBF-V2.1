import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Database, Queryable } from "../server/integrations/common";
import {
  enqueueCommittedAttendance, readAttendanceSettings, runAttendanceNotifications, saveAttendanceSettings,
} from "../server/notifications/attendance";

jest.mock("../server/db", () => ({ pool: {} }));

const fixtureSecret = "synthetic-attendance-secret-never-expose";
beforeEach(() => {
  // Replace only this test process's environment; never use workspace credentials.
  jest.replaceProperty(process, "env", {
    META_APP_SECRET: fixtureSecret, META_VERIFY_TOKEN: fixtureSecret,
    META_ACCESS_TOKEN: fixtureSecret, SESSION_SECRET: fixtureSecret,
  });
});
afterEach(() => { jest.restoreAllMocks(); });

const cases = [
  { name: "missing initialization row", code: null, ar: "صف تهيئة", en: "initialization row is missing" },
  { name: "missing table", code: "42P01", ar: "مخطط", en: "schema is incomplete" },
  { name: "missing column", code: "42703", ar: "مخطط", en: "schema is incomplete" },
];
const input = {
  enabled: true, confirmations: true, reminders: true, start_minutes: 15, end_minutes: 15,
  check_in_template: 1, check_out_template: 2, start_template: 3, end_template: 4,
};

function fixture(code: string | null) {
  const query = jest.fn<Queryable["query"]>(async sql => {
    if (sql.startsWith("SELECT * FROM notification_attendance_settings")) {
      if (code) throw Object.assign(new Error(`driver detail ${fixtureSecret}`), {
        code, detail: fixtureSecret, query: fixtureSecret,
      });
      return { rows: [] };
    }
    if (sql === "SELECT * FROM notification_settings WHERE id=1 FOR UPDATE")
      return { rows: [{ id: 1, enabled: false }] };
    if (/^(BEGIN|ROLLBACK)$/.test(sql)) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  });
  const release = jest.fn();
  const connect = jest.fn(async () => ({ query, release }));
  return { db: { query, connect } satisfies Database, query, connect, release };
}

function expectSafeFailure(error: any, entry: typeof cases[number]) {
  expect(error.status).toBe(503);
  expect(error.message).toContain(entry.ar);
  expect(error.message).toContain("إشعارات الحضور");
  expect(error.message).toContain("مسؤول مخول");
  expect(error.message).toContain("لم تتغير حالة أتمتة الحضور");
  expect(error.message_en).toContain(entry.en);
  expect(error.message_en).toContain("Attendance notification settings");
  expect(error.message_en).toContain("authorized administrator");
  expect(error.message_en).toContain("verify the target database");
  expect(error.message_en).toMatch(/attendance automation state is unchanged/i);
  const exposed = JSON.stringify({ message: error.message, ...error });
  expect(exposed).not.toContain(fixtureSecret);
  expect(exposed).not.toContain("driver detail");
  if (entry.code) {
    expect(error.message_en).toContain("approved migration");
    expect(exposed).not.toContain(entry.code);
  } else {
    expect(error.message_en).toContain("approved data-initialization plan");
    expect(error.message_en).toContain("not created automatically");
    expect(exposed).not.toMatch(/migration|ترحيل/);
  }
}

describe.each(cases)("$name", entry => {
  it.each([false, true])("fails safely with only the requested read (lock=%s)", async lock => {
    const { db, query, connect } = fixture(entry.code);
    const error = await readAttendanceSettings(db, lock).catch(error => error);
    expectSafeFailure(error, entry);
    expect(query.mock.calls).toEqual([
      [`SELECT * FROM notification_attendance_settings WHERE id=1${lock ? " FOR UPDATE" : ""}`],
    ]);
    expect(connect).not.toHaveBeenCalled();
  });

  it("rolls back a save without creating settings, auditing or enabling automation", async () => {
    const { db, query, release } = fixture(entry.code);
    const error = await saveAttendanceSettings(db, 1, input).catch(error => error);
    expectSafeFailure(error, entry);
    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      ["SELECT * FROM notification_settings WHERE id=1 FOR UPDATE"],
      ["SELECT * FROM notification_attendance_settings WHERE id=1 FOR UPDATE"],
      ["ROLLBACK"],
    ]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("stops scheduled and committed-attendance processing before queuing or sending", async () => {
    const { db, query, connect } = fixture(entry.code);
    const network = jest.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("Network is forbidden in this synthetic test");
    });
    expectSafeFailure(await runAttendanceNotifications(db).catch(error => error), entry);
    expectSafeFailure(await enqueueCommittedAttendance(db, 2).catch(error => error), entry);
    expect(query.mock.calls).toEqual([
      ["SELECT * FROM notification_attendance_settings WHERE id=1"],
      ["SELECT * FROM notification_attendance_settings WHERE id=1"],
    ]);
    expect(connect).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });
});

it.each([false, true])("returns the original row without changing enabled=%s", async enabled => {
  const settings = Object.freeze({ id: 1, enabled, confirmations: true, reminders: false, revision: 7 });
  const query = jest.fn<Queryable["query"]>(async () => ({ rows: [settings] }));
  expect(await readAttendanceSettings({ query })).toBe(settings);
  expect(query.mock.calls).toEqual([["SELECT * FROM notification_attendance_settings WHERE id=1"]]);
});

it.each(["08006", "42501", "57014"])("does not mislabel unrelated database failures (%s)", async code => {
  const error = Object.assign(new Error("synthetic database failure"), { code });
  const query = jest.fn<Queryable["query"]>().mockRejectedValue(error);
  await expect(readAttendanceSettings({ query })).rejects.toBe(error);
  expect(query).toHaveBeenCalledTimes(1);
});
