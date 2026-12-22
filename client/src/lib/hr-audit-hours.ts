import {
  calculateAttendanceSession,
  calculateLegacyAttendanceSession,
  overlappingAttendanceDays,
  DEFAULT_ATTENDANCE_POLICY,
  type AttendancePolicy,
} from "../../../shared/attendance-calculation";

import type { AttendanceAuditGroup, AttendanceAuditEvent } from "./hr-audit-grouping";

type HoursEvent = AttendanceAuditEvent & {
  expected_minutes?: number | null;
  check_in_at?: string | null;
  check_out_at?: string | null;
  policy_snapshot?: AttendancePolicy | null;
  session_status?: "open" | "completed" | "missing_checkout" | "invalid" | null;
};
export type AuditWorkMinutes = { workedMinutes: number | null; overtimeMinutes: number | null };

function calculateAuditGroup(group: AttendanceAuditGroup<HoursEvent>, now: Date) {
  const first = group.events[0];
  const events = group.events.map(event => ({ action: event.action, at: event.occurred_at, id: event.id }));
  const closed = first?.session_status === "missing_checkout";
  if (first?.policy_snapshot === null && first.session_id != null) {
    return calculateLegacyAttendanceSession(events, now, first.expected_minutes ?? 0, closed);
  }
  return calculateAttendanceSession(events, now, first?.policy_snapshot ?? DEFAULT_ATTENDANCE_POLICY, closed);
}

export function auditSessionState<T extends HoursEvent>(group: AttendanceAuditGroup<T>) {
  const first = group.events[0];
  if (first?.session_status === "missing_checkout") return first.session_status;
  try {
    const result = calculateAuditGroup(group, new Date());
    if (result.state !== "completed") return result.state;
    const checkIn = group.checkIns[0], checkOut = group.checkOuts[0];
    if (result.accountingDay !== group.shift_date ||
        (first?.check_in_at != null && Date.parse(first.check_in_at) !== Date.parse(checkIn.occurred_at)) ||
        (first?.check_out_at !== undefined && (!first.check_out_at ||
          Date.parse(first.check_out_at) !== Date.parse(checkOut.occurred_at)))) return "invalid";
    return "completed";
  } catch {
    return "invalid";
  }
}

export function auditConflictingDays<T extends HoursEvent>(groups: AttendanceAuditGroup<T>[]) {
  const byUser = new Map<number, AttendanceAuditGroup<T>[]>();
  for (const group of groups) {
    const entries = byUser.get(group.user_id) ?? [];
    entries.push(group);
    byUser.set(group.user_id, entries);
  }
  const conflicts = new Set<string>();
  for (const [userId, entries] of byUser) {
    const counts = new Map<string, number>();
    const spans: { day: string; start: number; end: number }[] = [];
    for (const group of entries) {
      const day = group.shift_date;
      counts.set(day, (counts.get(day) ?? 0) + 1);
      try {
        if (calculateAuditGroup(group, new Date()).state === "completed") {
          spans.push({ day, start: Date.parse(group.checkIns[0].occurred_at), end: Date.parse(group.checkOuts[0].occurred_at) });
        }
      } catch { /* Invalid timelines are already flagged on their own row. */ }
    }
    for (const [day, count] of counts) if (count > 1) conflicts.add(userId + ":" + day);
    for (const day of overlappingAttendanceDays(spans)) conflicts.add(userId + ":" + day);
  }
  return conflicts;
}

/** Unfinished or conflicting attendance earns no final hours. */
export function auditWorkMinutes<T extends HoursEvent>(
  group: AttendanceAuditGroup<T>, incomplete: boolean,
): AuditWorkMinutes {
  const unknown: AuditWorkMinutes = { workedMinutes: null, overtimeMinutes: null };
  if (incomplete || auditSessionState(group) !== "completed") return unknown;
  const result = calculateAuditGroup(group, new Date());
  return { workedMinutes: Math.round(result.payableMinutes!), overtimeMinutes: Math.round(result.overtimeMinutes!) };
}
