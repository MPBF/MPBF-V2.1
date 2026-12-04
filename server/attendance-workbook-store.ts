import { and, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import { attendance_events, attendance_sessions, company_profile, system_settings, users } from "@shared/schema";
import { db } from "./db";
import { monthRange, riyadhDayKey } from "./hr-report";
import { actions, workbookError, type WorkbookSnapshot } from "./attendance-workbook-excel";

export type AttendanceScope = { month: string; userId?: number; sectionId?: string };
export async function readAttendanceScope(scope: AttendanceScope) {
  const { start, end } = monthRange(scope.month);
  const first = `${scope.month}-01`, last = riyadhDayKey(end);
  const employees = await db.select({
    id: users.id, nameAr: users.display_name_ar, nameEn: users.display_name,
    username: users.username, active: users.status, attendance: users.include_in_attendance,
  }).from(users).where(and(
    eq(users.is_system_user, false),
    eq(users.include_in_attendance, true),
    scope.userId ? eq(users.id, scope.userId) : undefined,
    scope.sectionId ? eq(users.section_id, scope.sectionId) : undefined,
  )).orderBy(users.id);
  if (!employees.length) return { employees: [], snapshots: [] };
  if (employees.length > 1000) workbookError("عدد الموظفين كبير؛ حدد قسمًا للتصدير.");
  const ids = employees.map(user => user.id);
  // Sessions select by accounting date, not event timestamps: retain the next month's checkout.
  const [sessions, events] = await Promise.all([
    db.select().from(attendance_sessions).where(and(inArray(attendance_sessions.user_id, ids),
      gte(attendance_sessions.shift_date, first), lt(attendance_sessions.shift_date, last))),
    db.select({ event: attendance_events, shiftDate: attendance_sessions.shift_date })
      .from(attendance_events).leftJoin(attendance_sessions, eq(attendance_events.session_id, attendance_sessions.id))
      .where(and(inArray(attendance_events.user_id, ids), or(
        and(isNull(attendance_events.session_id), gte(attendance_events.occurred_at, start), lt(attendance_events.occurred_at, end)),
        and(gte(attendance_sessions.shift_date, first), lt(attendance_sessions.shift_date, last)),
      ))).orderBy(attendance_events.id),
  ]);
  const byId = new Map(employees.map(user => [user.id, user]));
  const groups = new Map<string, WorkbookSnapshot>();
  const group = (userId: number, day: string, session: number | null) => {
    const key = `${userId}:${session == null ? day : `s${session}`}`;
    let value = groups.get(key);
    if (!value) {
      const user = byId.get(userId)!;
      value = { version: 1, month: scope.month, user_id: userId, session_id: session,
        shift_date: day, name: user.nameAr || user.nameEn || user.username || `مستخدم ${userId}`, events: [] };
      groups.set(key, value);
    }
    return value;
  };
  sessions.forEach(session => group(session.user_id, session.shift_date, session.id));
  for (const { event, shiftDate } of events) {
    if (!actions.includes(event.action as typeof actions[number])) workbookError("توجد حركة غير معروفة؛ راجع سجل التدقيق قبل التصدير.");
    const value = group(event.user_id, shiftDate || riyadhDayKey(event.occurred_at), event.session_id);
    value.events.push({ id: event.id, action: event.action as typeof actions[number],
      occurred_at: event.occurred_at.toISOString(), updated_at: event.updated_at.toISOString() });
    if (value.events.length > 100) workbookError("توجد وردية بأكثر من 100 حركة؛ راجع سجلها يدويًا قبل التصدير.");
  }
  const historical = new Set([...groups.values()].map(value => value.user_id));
  const eligible = employees.filter(user => (user.active === "active" && user.attendance) || historical.has(user.id));
  const occupied = new Set([...groups.values()].map(value => `${value.user_id}:${value.shift_date}`));
  for (const user of eligible) {
    for (let date = start; date < end; date = new Date(date.getTime() + 86400000)) {
      const day = riyadhDayKey(date);
      if (!occupied.has(`${user.id}:${day}`)) group(user.id, day, null);
    }
  }
  const snapshots = [...groups.values()].sort((a, b) => a.user_id - b.user_id || a.shift_date.localeCompare(b.shift_date) || (a.session_id ?? 0) - (b.session_id ?? 0));
  if (snapshots.length > 10000) workbookError("عدد السجلات يتجاوز 10000؛ حدد قسمًا أو موظفًا.");
  return { employees: eligible, snapshots };
}

export async function attendanceWorkbookBranding() {
  const [profiles, settings] = await Promise.all([
    db.select().from(company_profile).limit(1),
    db.select({ value: system_settings.setting_value }).from(system_settings)
      .where(eq(system_settings.setting_key, "company_logo_data_url")).limit(1),
  ]);
  const profile = profiles[0], setting = settings[0]?.value;
  return { nameAr: profile?.name_ar || profile?.name || "MPBF",
    nameEn: profile?.name || "Modern Plastic Bag Factory",
    logo: typeof setting === "string" && setting.trim() ? setting.trim() : profile?.logo_url || "" };
}
