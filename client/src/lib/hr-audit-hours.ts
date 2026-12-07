import {
  calculateAttendanceSession,
  DEFAULT_ATTENDANCE_POLICY,
  type AttendancePolicy,
} from "../../../shared/attendance-calculation";

import type { AttendanceAuditGroup, AttendanceAuditEvent } from "./hr-audit-grouping";

type HoursEvent = AttendanceAuditEvent & {
  expected_minutes?: number | null;
  policy_snapshot?: AttendancePolicy | null;
  session_status?: "open" | "completed" | "missing_checkout" | "invalid" | null;
};
export type AuditWorkMinutes = { workedMinutes: number | null; overtimeMinutes: number | null };

export function auditSessionState<T extends HoursEvent>(group: AttendanceAuditGroup<T>) {
  const status = group.events.find((event) => event.session_status)?.session_status;
  if (status) return status;
  const policy = group.events.find((event) => event.policy_snapshot)?.policy_snapshot ?? DEFAULT_ATTENDANCE_POLICY;
  try {
    return calculateAttendanceSession(
      group.events.map((event) => ({ action: event.action, at: event.occurred_at, id: event.id })),
      new Date(),
      policy,
    ).state;
  } catch {
    return "invalid" as const;
  }
}

/** Keep audit totals aligned with payroll/session accounting. Unfinished sessions earn no final hours. */
export function auditWorkMinutes<T extends HoursEvent>(
  group: AttendanceAuditGroup<T>, incomplete: boolean,
): AuditWorkMinutes {
  const unknown: AuditWorkMinutes = { workedMinutes: null, overtimeMinutes: null };
  const policy = group.events.find((event) => event.policy_snapshot)?.policy_snapshot ?? DEFAULT_ATTENDANCE_POLICY;
  if (incomplete || auditSessionState(group) !== "completed") return unknown;
  try {
    const result = calculateAttendanceSession(
      group.events.map((event) => ({ action: event.action, at: event.occurred_at, id: event.id })),
      new Date(),
      policy,
    );
    if (result.state !== "completed" || result.payableMinutes === null || result.overtimeMinutes === null) return unknown;
    return {
      workedMinutes: Math.round(result.payableMinutes),
      overtimeMinutes: Math.round(result.overtimeMinutes),
    };
  } catch {
    return unknown;
  }
}
