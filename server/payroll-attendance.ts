import type { PayrollEntry } from "@shared/payroll";
import { emptyDay, monthDays } from "./payroll-engine";
import { calculateAttendanceSession, isAttendanceFriday, type AttendancePolicy } from "../shared/attendance-calculation";

export type PayEmployee = { id: number; serviceStart: string | null; createdAt: Date | null };
export type PayAssignment = { userId: number; start: string; end: string; assignedAt: Date; unassignedAt: Date | null; grace: number };
export type PaySession = { id: number; userId: number; date: string; checkIn: Date; checkOut: Date | null; windowEnd: Date;
  policy?: AttendancePolicy | null; sessionStatus?: string };
export type PayEvent = { id: number; userId: number; sessionId: number | null; action: string; at: Date };
export type PayLeave = { userId: number; start: string | null; end: string | null; exception?: boolean };
const localDay = (at: Date) => new Date(at.getTime() + 10800000).toISOString().slice(0, 10);

/** Strict timeline validation: never turn an unverified interval into payable hours. */
export function verifiedMinutes(events: PayEvent[], now: Date) {
  const ordered = events.slice().sort((a, b) => +a.at - +b.at || a.id - b.id);
  let state = "start", since = 0, minutes = 0, breaks = 0;
  const intervals: [number, number][] = [];
  for (let i = 0; i < ordered.length; i++) {
    const event = ordered[i], at = +event.at;
    if (!Number.isFinite(at) || at > +now || (i > 0 && at < +ordered[i - 1].at)) return null;
    if (state === "start" && event.action === "check_in") { state = "work"; since = at; }
    else if (state === "work" && (event.action === "break_start" || event.action === "check_out")) {
      intervals.push([since, at]);
      minutes += Math.round((at - since) / 60000);
      if (event.action === "break_start") { if (++breaks > 1) return null; state = "break"; }
      else state = "closed";
    } else if (state === "break" && event.action === "break_end") { since = at; state = "work"; }
    else return null;
  }
  if (state !== "closed" || +ordered[ordered.length - 1].at - +ordered[0].at > 86400000) return null;
  return { minutes, intervals, start: +ordered[0].at, end: +ordered[ordered.length - 1].at };
}

export function attendancePayroll(
  month: string, employees: PayEmployee[], _assignments: PayAssignment[], sessions: PaySession[],
  events: PayEvent[], leaves: PayLeave[], previous: PayrollEntry[], now = new Date(),
): PayrollEntry[] {
  const dates = monthDays(month);
  return employees.map(employee => {
    const old = previous.find(entry => entry.userId === employee.id);
    const ownLeaves = leaves.filter(a => a.userId === employee.id);
    const undated = ownLeaves.some(leave => !leave.start || !leave.end || leave.start > leave.end);
    const ownEvents = events.filter(event => event.userId === employee.id);
    const groups = new Map<string, { events: PayEvent[]; session?: PaySession }[]>();
    const put = (date: string, group: { events: PayEvent[]; session?: PaySession }) => groups.set(date, [...(groups.get(date) ?? []), group]);
    for (const session of sessions.filter(s => s.userId === employee.id)) {
      put(session.date, { session, events: ownEvents.filter(event => event.sessionId === session.id) });
    }
    // Legacy events: pair complete timelines across midnight by actual check-in day.
    let legacy: PayEvent[] = [];
    for (const event of ownEvents.filter(e => e.sessionId === null).sort((a, b) => +a.at - +b.at || a.id - b.id)) {
      if (event.action === "check_in" && legacy.length) { put(localDay(legacy[0].at), { events: legacy }); legacy = []; }
      legacy.push(event);
      if (event.action === "check_out") { put(localDay(legacy[0].at), { events: legacy }); legacy = []; }
    }
    if (legacy.length) put(localDay(legacy[0].at), { events: legacy });
    const spans = [...groups.entries()].flatMap(([date, entries]) => entries.flatMap(group => {
      const result = verifiedMinutes(group.events, now);
      return result ? [{ date, start: result.start, end: result.end }] : [];
    })).sort((a, b) => a.start - b.start);
    const conflictingDays = new Set<string>();
    for (let i = 0; i < spans.length; i++) for (let j = i + 1; j < spans.length && spans[j].start < spans[i].end; j++) {
      conflictingDays.add(spans[i].date); conflictingDays.add(spans[j].date);
    }
    return {
      userId: employee.id, salary: old?.salary ?? "0.00", food: old?.food ?? "0.00", other: old?.other ?? "0.00",
      days: dates.map(date => {
        const hired = employee.serviceStart || (employee.createdAt ? localDay(employee.createdAt) : null);
        if (hired && date < hired) return emptyDay(date, "rest", "Before employment");
        if (date > localDay(now)) return emptyDay(date, "pending", "Future day");
        const dayGroups = groups.get(date) ?? [];
        if (dayGroups.length) {
          if (conflictingDays.has(date)) return emptyDay(date, "pending", "Overlapping attendance sessions");
          const results = dayGroups.map(group => {
            if (group.session && !group.session.checkOut) return null;
            const result = verifiedMinutes(group.events, now);
            if (result && group.session && (result.start !== +group.session.checkIn || result.end !== +group.session.checkOut!)) return null;
            return result;
          });
          if (results.some(value => value === null)) {
            return emptyDay(date, "pending", "Incomplete or ongoing attendance; review required");
          }
          const valid = results.filter((result): result is NonNullable<typeof result> => result !== null);
          const spans = valid.map(result => [result.start, result.end]).sort((a, b) => a[0] - b[0]);
          if (spans.some((span, i) => i > 0 && span[0] < spans[i - 1][1])) return emptyDay(date, "pending", "Overlapping attendance sessions");
          const minutes = valid.reduce((sum, result) => sum + result.minutes, 0);
          if (minutes > 1440) return emptyDay(date, "pending", "Conflicting daily duration");
          if (dayGroups.length !== 1) return emptyDay(date, "pending", "Multiple daily sessions require review");
          const group = dayGroups[0];
          const calculation = calculateAttendanceSession(group.events.map(event => ({
            id: event.id, action: event.action, at: event.at,
          })), now, group.session?.policy ?? undefined,
          group.session?.sessionStatus === "missing_checkout");
          if (calculation.state !== "completed" || calculation.accountingDay !== date)
            return emptyDay(date, "pending", "Incomplete or invalid attendance session");
          return { ...emptyDay(date, "worked", "Verified daily session"), minutes: Math.round(calculation.payableMinutes!),
            scheduled: !calculation.friday,
            attendanceTotals: { basicMinutes: calculation.basicMinutes!, overtimeMinutes: calculation.overtimeMinutes!,
              shortfallMinutes: calculation.shortfallMinutes!, basicTargetMinutes: calculation.basicTargetMinutes } };
        }
        if (isAttendanceFriday(date)) return emptyDay(date, "rest", "Friday weekly rest");
        if (ownLeaves.some(leave => leave.exception && leave.start && leave.end && leave.start <= date && leave.end >= date))
          return emptyDay(date, "rest", "Approved administrative attendance exception");
        if (ownLeaves.some(leave => leave.start && leave.end && leave.start <= date && leave.end >= date)) {
          return emptyDay(date, "pending", "Approved leave: choose paid or unpaid");
        }
        if (date >= localDay(now)) return emptyDay(date, "pending", "Accounting day has not ended");
        if (undated) return emptyDay(date, "pending", "Approved leave has no reliable date range");
        return emptyDay(date, "absent", "Workday ended without attendance");
      }),
    };
  });
}
