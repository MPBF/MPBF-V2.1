import assert from "node:assert/strict";
import {
  attendanceDay, attendanceDeadline, calculateAttendanceSession, DEFAULT_ATTENDANCE_POLICY,
  sessionEntitlement,
} from "../shared/attendance-calculation";

const examples = [
  [5, 0, 5, 0], [5, 1, 4, 0], [8, 0, 7, 0], [8, 1, 7, 0],
  [12, 0, 7, 4], [12, 0.5, 7, 4], [12, 1, 7, 4],
  [12, 2, 7, 3], [15, 1, 7, 7],
];
for (const [elapsed, rest, basic, overtime] of examples) {
  const result = sessionEntitlement(elapsed * 60, rest * 60, false);
  assert.equal(result.basicMinutes, basic * 60);
  assert.equal(result.overtimeMinutes, overtime * 60);
}
assert.equal(sessionEntitlement(60, 0, true).overtimeMinutes, 60);
assert.equal(sessionEntitlement(1, 0, true).overtimeMinutes, 1);
assert.equal(sessionEntitlement(12 * 60, 2 * 60, true).overtimeMinutes, 10 * 60);
const at = (text: string) => new Date(text);
const now = at("2027-01-04T00:00:00+03:00");
const timeline = (start: string, end: string, rest?: [string, string]) => [
  { action: "check_in", at: start },
  ...(rest ? [{ action: "break_start", at: rest[0] }, { action: "break_end", at: rest[1] }] : []),
  { action: "check_out", at: end },
];
const lateBreak = calculateAttendanceSession(timeline(
  "2026-12-07T07:00:00+03:00", "2026-12-07T19:00:00+03:00",
  ["2026-12-07T16:00:00+03:00", "2026-12-07T17:00:00+03:00"],
), now);
assert.equal(lateBreak.basicMinutes, 420);
assert.equal(lateBreak.overtimeMinutes, 240);
for (const [start, end, day, friday] of [
  ["2026-12-10T19:00:00+03:00", "2026-12-11T07:00:00+03:00", "2026-12-10", false],
  ["2026-12-11T19:00:00+03:00", "2026-12-12T07:00:00+03:00", "2026-12-11", true],
  ["2026-12-31T19:00:00+03:00", "2027-01-01T07:00:00+03:00", "2026-12-31", false],
] as const) {
  const result = calculateAttendanceSession(timeline(start, end), now);
  assert.equal(result.accountingDay, day);
  assert.equal(result.friday, friday);
  assert.equal(result.overtimeMinutes, friday ? 720 : 240);
}
const start = "2026-12-07T19:00:00+03:00";
assert.equal(attendanceDay(start), "2026-12-07");
assert.equal(attendanceDeadline(start).toISOString(), "2026-12-08T07:00:00.000Z");
const open = [{ action: "check_in", at: start }];
assert.equal(calculateAttendanceSession(open, at("2026-12-08T10:00:00+03:00")).state, "open");
const missing = calculateAttendanceSession(open, at("2026-12-08T10:00:00.001+03:00"));
assert.equal(missing.state, "missing_checkout");
assert.equal(missing.payableMinutes, null);
assert.equal(calculateAttendanceSession(timeline(start, "2026-12-08T10:00:00+03:00"), now).state, "completed");
assert.equal(calculateAttendanceSession(timeline(start, "2026-12-08T10:00:00.001+03:00"), now).state, "invalid");
assert.equal(calculateAttendanceSession(timeline(start, "2026-12-08T07:00:00+03:00"), now, DEFAULT_ATTENDANCE_POLICY, true).state, "invalid");
assert.equal(calculateAttendanceSession([...open, ...open], now).state, "invalid");
assert.throws(() => sessionEntitlement(900.1, 60, false));
assert.throws(() => sessionEntitlement(60, 61, false));
console.log("Attendance calculation examples, Friday, overnight, boundaries and incomplete-session checks passed.");

const newRule = { ...DEFAULT_ATTENDANCE_POLICY, creditRule: "eight_hours" as const,
  creditStartAt: "2026-12-07T07:00:00+03:00" };
for (const [clockIn, breakHours, expectedOvertime] of [
  ["06:00", undefined, 240],
  ["07:00", ["11:00", "12:30"], 210],
  ["08:00", ["11:00", "12:00"], 180],
  ["07:00", ["16:00", "17:00"], 180],
] as const) {
  const start = `2026-12-07T${clockIn}:00+03:00`;
  const end = "2026-12-07T19:00:00+03:00";
  const pair: [string, string] | undefined = breakHours && [
    `2026-12-07T${breakHours[0]}:00+03:00`, `2026-12-07T${breakHours[1]}:00+03:00`,
  ];
  const result = calculateAttendanceSession(timeline(start, end, pair), now, newRule);
  assert.equal(result.basicMinutes, 480);
  assert.equal(result.overtimeMinutes, expectedOvertime);
}
