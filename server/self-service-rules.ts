export type AttendanceAction = "check_in" | "break_start" | "break_end" | "check_out";

export function attendanceStatus(lastAction?: string) {
  if (lastAction === "check_in" || lastAction === "break_end") return "working";
  if (lastAction === "break_start") return "break";
  return "out";
}

export function canRecordAttendance(action: AttendanceAction, lastAction?: string) {
  const status = attendanceStatus(lastAction);
  return (action === "check_in" && status === "out")
    || (action === "break_start" && status === "working")
    || (action === "break_end" && status === "break")
    || (action === "check_out" && status === "working");
}

export function attendanceSessionSummary(
  events: { action: string; occurred_at: Date }[],
  now = new Date(),
) {
  const ordered = [...events].sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime());
  let sessionStartIndex = -1;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    if (ordered[index].action === "check_in") {
      sessionStartIndex = index;
      break;
    }
  }
  if (sessionStartIndex < 0) return { startedAt: null, workedSeconds: 0, actionTimes: {} as Record<string, Date> };
  const session = ordered.slice(sessionStartIndex);
  let workingSince: number | null = null;
  let workedMilliseconds = 0;
  const actionTimes: Record<string, Date> = {};
  for (const event of session) {
    actionTimes[event.action] = event.occurred_at;
    if (event.action === "check_in" || event.action === "break_end") workingSince = event.occurred_at.getTime();
    if ((event.action === "break_start" || event.action === "check_out") && workingSince !== null) {
      workedMilliseconds += Math.max(0, event.occurred_at.getTime() - workingSince);
      workingSince = null;
    }
  }
  if (workingSince !== null) workedMilliseconds += Math.max(0, now.getTime() - workingSince);
  return {
    startedAt: session[0].occurred_at,
    workedSeconds: Math.floor(workedMilliseconds / 1000),
    actionTimes,
  };
}

export function sessionEventState(events: { action: string; occurred_at: Date }[], checkOutAt?: Date | null) {
  if (checkOutAt) return "out";
  const latest = [...events].sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime()).at(-1);
  return attendanceStatus(latest?.action);
}

export function completedSessionDaysInMonth(
  sessions: { shift_date: string; check_out_at: Date | null }[],
  month: string,
) {
  return new Set(
    sessions
      .filter((session) => session.check_out_at !== null && session.shift_date.startsWith(`${month}-`))
      .map((session) => session.shift_date),
  ).size;
}

export function isPriorIncompleteSession(
  session: { check_out_at: Date | null; window_end_at: Date },
  now = new Date(),
) {
  return session.check_out_at === null && session.window_end_at.getTime() < now.getTime();
}
