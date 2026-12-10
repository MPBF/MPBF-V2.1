import { and, eq, gte, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { attendance_correction_logs, attendance_events, attendance_sessions, users } from "@shared/schema";
import { db } from "./db";
import { dayRange } from "./hr-report";
import { dailyBreakScope } from "./hr-single-break";
import { correctionSessionOverlap } from "./hr-correction-overlap";
import { readScheduledShift } from "./scheduled-attendance";
import { type AttendancePolicy, attendanceDay, attendanceDeadline, calculateAttendanceSession, calculateLegacyAttendanceSession } from "../shared/attendance-calculation";
import { readAttendanceEffectiveDate, readAttendancePolicy } from "./attendance-policy";
import { readApprovedOfficialHolidays } from "./official-holidays";
import { findOfficialHolidayForDay } from "../shared/official-holidays";

const action = z.enum(["check_in", "break_start", "break_end", "check_out"]);
const correctionBaseSchema = z.object({
  session_id: z.number().int().positive().nullable(),
  user_id: z.number().int().positive(),
  shift_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(1, "سبب التصحيح مطلوب").max(1000, "سبب التصحيح طويل جدًا"),
  expected_events: z.array(z.object({
    id: z.number().int().positive(),
    updated_at: z.string().datetime({ offset: true }),
  }).strict()).max(500),
  events: z.array(z.object({
    id: z.number().int().positive().optional(),
    action,
    occurred_at: z.string().datetime({ offset: true }),
  }).strict()).min(1).max(500),
}).strict();

const validShiftDate = (shiftDate: string) => {
  const date = new Date(`${shiftDate}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === shiftDate;
};

export const correctionInput = correctionBaseSchema
  .refine(input => input.session_id == null || input.expected_events.length > 0, {
    message: "جلسة الحضور تتطلب الحركات الأصلية للتحقق من التعارض",
  })
  .refine(input => validShiftDate(input.shift_date), { message: "تاريخ السجل غير صالح" });

export type Correction = z.infer<typeof correctionInput>;

const bulkItemInput = correctionBaseSchema.extend({
  reason: z.string().trim().min(1).max(1000).optional(),
}).strict()
  .refine(input => input.session_id == null || input.expected_events.length > 0, {
    message: "جلسة الحضور تتطلب الحركات الأصلية للتحقق من التعارض",
  })
  .refine(input => validShiftDate(input.shift_date), { message: "تاريخ السجل غير صالح" });

export const bulkCorrectionInput = z.object({
  reason: z.string().trim().min(1, "سبب التصحيح مطلوب").max(1000).optional(),
  corrections: z.array(bulkItemInput).min(1).max(100),
}).strict().superRefine(({ reason, corrections }, ctx) => {
  const keys = corrections.map((entry) => `${entry.user_id}:${entry.session_id == null ? entry.shift_date : `session:${entry.session_id}`}`);
  if (new Set(keys).size !== keys.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["corrections"], message: "لا يمكن تكرار السجل ضمن التصحيح الجماعي" });
  }
  if (corrections.some((entry) => !(entry.reason?.trim() || reason?.trim()))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reason"], message: "سبب التصحيح مطلوب" });
  }
});
type CorrectionTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type StoredEvent = { id: number; action: string; occurred_at: Date; updated_at: Date };
const conflict = (message: string): never => { throw Object.assign(new Error(message), { status: 409 }); };

/** Validate the entire replacement timeline before writing anything. No original event is deleted. */
export function validateCorrection(input: Correction, current: StoredEvent[], now = new Date()) {
  const expected = new Map(input.expected_events.map((event) => [event.id, event.updated_at]));
  const existing = new Map(current.map((event) => [event.id, event]));
  if (expected.size !== input.expected_events.length || expected.size !== current.length ||
    current.some((event) => expected.get(event.id) !== event.updated_at.toISOString())) {
    conflict("تغير سجل الحضور أثناء التصحيح؛ حدّث الصفحة ثم أعد المحاولة");
  }
  const seen = new Set<number>();
  for (const event of input.events) {
    if (event.id != null) {
      if (seen.has(event.id) || !existing.has(event.id) || existing.get(event.id)!.action !== event.action) {
        conflict("لا يمكن تغيير نوع الحركة أو تعديل حركة خارج هذا السجل");
      }
      seen.add(event.id);
    }
    if (new Date(event.occurred_at) > now) conflict("لا يمكن تسجيل حركة حضور بتاريخ مستقبلي");
  }
  if (seen.size !== current.length) conflict("يجب الحفاظ على جميع حركات السجل أثناء التصحيح");
  if (input.events.filter((event) => event.action === "break_start").length > 1 ||
    input.events.filter((event) => event.action === "break_end").length > 1) {
    conflict("يسمح باستراحة واحدة فقط في اليوم");
  }
  const timeline = input.events.slice().sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
  let state: "start" | "working" | "break" | "closed" = "start";
  for (let index = 0; index < timeline.length; index++) {
    const event = timeline[index];
    if (index && Date.parse(event.occurred_at) <= Date.parse(timeline[index - 1].occurred_at)) {
      conflict("يجب أن تكون أوقات الحركات متتابعة وغير متساوية");
    }
    if (state === "start" && event.action === "check_in") state = "working";
    else if (state === "working" && event.action === "break_start") state = "break";
    else if (state === "break" && event.action === "break_end") state = "working";
    else if (state === "working" && event.action === "check_out") state = "closed";
    else conflict("ترتيب الحركات غير صالح: حضور ثم استراحة وعودة ثم انصراف");
  }
  if (state === "start") conflict("يجب إدخال وقت الحضور على الأقل");
  return timeline;
}

export async function correctAttendance(input: Correction, actorId: number) {
  return db.transaction((tx) => correctAttendanceInTransaction(tx, input, actorId, false, "manual"));
}

/** Lock every employee in a stable order; any rejected record rolls back the whole batch. */
export async function correctAttendanceBulk(input: z.infer<typeof bulkCorrectionInput>, actorId: number) {
  return db.transaction(async (tx) => {
    const userIds = [...new Set(input.corrections.map((entry) => entry.user_id))].sort((a, b) => a - b);
    for (const userId of userIds) await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${userId})`);
    for (const correction of input.corrections) {
      try {
        await correctAttendanceInTransaction(tx, {
          ...correction,
          reason: (correction.reason?.trim() || input.reason?.trim() || ""),
        }, actorId, false, "bulk");
      } catch (error) {
        const cause = error as Error & { status?: number };
        throw Object.assign(new Error(`الموظف ${correction.user_id} · ${correction.shift_date}: ${cause.message}`), { status: cause.status ?? 500 });
      }
    }
    return { success: true, corrected: input.corrections.length };
  });
}

export async function correctAttendanceInTransaction(
  tx: CorrectionTransaction,
  input: Omit<Correction, "reason"> & { reason?: string },
  actorId: number,
  validateOnly = false,
  source: "manual" | "bulk" | "workbook" = "manual",
) {
  const range = dayRange(input.shift_date);
    // Same per-employee lock as self-attendance and the existing checkout correction.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${input.user_id})`);
    const [employee] = await tx.select({ id: users.id }).from(users).where(and(
      eq(users.id, input.user_id), eq(users.include_in_attendance, true), eq(users.is_system_user, false),
    )).limit(1);
    if (!employee) conflict("الموظف غير موجود أو غير مشمول بالحضور");
    let [session] = input.session_id == null ? [] : await tx.select()
      .from(attendance_sessions).where(and(
        eq(attendance_sessions.id, input.session_id),
        eq(attendance_sessions.user_id, input.user_id),
      )).limit(1);
    if (input.session_id != null && !session) {
      throw Object.assign(new Error("جلسة الحضور غير موجودة"), { status: 404 });
    }
    if (session && session.shift_date !== input.shift_date) conflict("تاريخ احتساب الوردية لا يطابق السجل");
    const scope = and(
      eq(attendance_events.user_id, input.user_id),
      input.session_id == null ? and(
        isNull(attendance_events.session_id),
        gte(attendance_events.occurred_at, range.start),
        lt(attendance_events.occurred_at, range.end),
      ) : eq(attendance_events.session_id, input.session_id),
    );
    const current = await tx.select().from(attendance_events).where(scope).orderBy(attendance_events.id);
    const reasonText = (input.reason ?? "").trim();
    if (!validateOnly && source !== "workbook" && !reasonText) {
      throw Object.assign(new Error("سبب التصحيح مطلوب"), { status: 400 });
    }
    const timeline = validateCorrection({ ...input, reason: reasonText || "workbook" }, current);
    const checkIn = new Date(timeline[0].occurred_at);
    const lastEvent = timeline[timeline.length - 1];
    const hasCheckOut = lastEvent.action === "check_out";
    const checkOut = hasCheckOut ? new Date(lastEvent.occurred_at) : null;
    const lastEventAt = new Date(lastEvent.occurred_at);
    const effectiveDate = await readAttendanceEffectiveDate(tx);
    const legacy = session ? !session.policy_snapshot : effectiveDate !== undefined && input.shift_date < effectiveDate;
    const configuration = !legacy && !session ? await readAttendancePolicy(tx) : undefined;
    const approvedHolidays = !legacy && !session ? await readApprovedOfficialHolidays(tx) : undefined;
    const matchedHoliday = approvedHolidays ? findOfficialHolidayForDay(input.shift_date, approvedHolidays.holidays) : null;
    const scheduled = configuration?.scheduledAttendance
      ? await readScheduledShift(tx, input.user_id, checkIn, input.shift_date) : undefined;
    const occurrence = scheduled?.canCheckIn ? scheduled : undefined;
    const dailySnapshot: AttendancePolicy | null = configuration ? {
      maxSessionMinutes: configuration.maxSessionMinutes,
      basicWindowMinutes: configuration.basicWindowMinutes,
      basicBreakMinutes: configuration.basicBreakMinutes,
      ...(matchedHoliday ? {
        officialHoliday: true,
        officialHolidayNameAr: matchedHoliday.nameAr,
        officialHolidayNameEn: matchedHoliday.nameEn,
        officialHolidayType: matchedHoliday.type,
        officialHolidayWorkedRule: "all_hours_overtime" as const,
      } : {}),
    } : null;
    const policy: AttendancePolicy | null = session?.policy_snapshot ?? occurrence?.policy ?? dailySnapshot ?? null;
    const snapshot = occurrence?.policy ?? dailySnapshot;
    if (attendanceDay(checkIn) !== input.shift_date) conflict("يجب أن يطابق يوم الحضور التاريخ المحاسبي للسجل");
    const movements = timeline.map(event => ({ action: event.action, at: event.occurred_at }));
    const now = new Date();
    const calculation = policy ? calculateAttendanceSession(movements, now, policy)
      : calculateLegacyAttendanceSession(movements, now, session?.expected_minutes ?? 0);
    if (hasCheckOut && calculation.state !== "completed") {
      conflict("جلسة التصحيح غير مكتملة أو تتجاوز الحد الأقصى المسموح");
    }
    const defaultShiftEnd = policy
      ? new Date(+checkIn + policy.basicWindowMinutes * 60_000)
      : new Date(+checkIn + 8 * 60 * 60_000);
    const computedShiftStart = occurrence?.start ?? checkIn;
    const computedShiftEnd = occurrence?.end ?? (checkOut && checkOut > computedShiftStart ? checkOut : defaultShiftEnd);
    const computedWindowStart = occurrence?.checkInStart ?? (computedShiftStart <= checkIn ? computedShiftStart : checkIn);
    const baseWindowEnd = occurrence?.checkoutEnd ?? (policy ? attendanceDeadline(checkIn, policy) : (checkOut ?? computedShiftEnd));
    const computedWindowEnd = new Date(Math.max(+baseWindowEnd, +computedShiftEnd, +lastEventAt));
    const overlapEnd = checkOut ?? computedWindowEnd;

    const resolveIncompleteStatus = async (excludeSessionId?: number): Promise<"open" | "missing_checkout"> => {
      if (computedWindowEnd < now) return "missing_checkout";
      const otherOpen = await tx.select({ id: attendance_sessions.id }).from(attendance_sessions)
        .where(and(
          eq(attendance_sessions.user_id, input.user_id),
          eq(attendance_sessions.session_status, "open"),
          isNull(attendance_sessions.check_out_at),
          excludeSessionId == null ? undefined : sql`${attendance_sessions.id} <> ${excludeSessionId}`,
        )).limit(1);
      return otherOpen.length ? "missing_checkout" : "open";
    };

    const creatingDay = input.session_id == null && input.expected_events.length === 0;
    if (creatingDay) {
      if (checkIn < range.start || checkIn >= range.end) conflict("وقت الحضور لا يطابق تاريخ السجل");
      // An empty calendar row is an optimistic snapshot too. Check all sessions,
      // including those without events, while holding the same employee lock.
      const recorded = await tx.select({ id: attendance_events.id }).from(attendance_events)
        .leftJoin(attendance_sessions, eq(attendance_events.session_id, attendance_sessions.id))
        .where(and(eq(attendance_events.user_id, input.user_id), or(
          eq(attendance_sessions.shift_date, input.shift_date),
          and(isNull(attendance_events.session_id), gte(attendance_events.occurred_at, range.start), lt(attendance_events.occurred_at, range.end)),
        ))).limit(1);
      const recordedSessions = await tx.select({ id: attendance_sessions.id }).from(attendance_sessions)
        .where(and(eq(attendance_sessions.user_id, input.user_id), eq(attendance_sessions.shift_date, input.shift_date))).limit(1);
      if (recorded.length || recordedSessions.length) conflict("تغير سجل الحضور أثناء التصحيح؛ حدّث الصفحة ثم أعد المحاولة");
      const overlapping = await tx.select({ id: attendance_sessions.id }).from(attendance_sessions)
        .where(correctionSessionOverlap(input.user_id, checkIn, overlapEnd)).limit(1);
      if (overlapping.length) conflict("أوقات التصحيح تتداخل مع وردية أخرى");
      const otherEvents = await tx.select({ id: attendance_events.id }).from(attendance_events)
        .where(and(eq(attendance_events.user_id, input.user_id),
          gte(attendance_events.occurred_at, checkIn), lte(attendance_events.occurred_at, overlapEnd),
        )).limit(1);
      if (otherEvents.length) conflict("أوقات التصحيح تتداخل مع حركات حضور أخرى");
      const initialStatus = hasCheckOut ? "completed" : await resolveIncompleteStatus();
      if (!validateOnly) [session] = await tx.insert(attendance_sessions).values({
        user_id: input.user_id, shift_assignment_id: occurrence?.assignmentId ?? null, shift_id: occurrence?.id ?? "daily-session",
        shift_date: input.shift_date, shift_start_at: computedShiftStart,
        shift_end_at: computedShiftEnd,
        window_start_at: computedWindowStart,
        window_end_at: computedWindowEnd,
        expected_minutes: calculation.basicTargetMinutes,
        check_in_at: checkIn,
        check_out_at: checkOut,
        session_status: initialStatus,
        closed_at: initialStatus === "open" ? null : now,
        policy_snapshot: snapshot,
      }).returning();
    }
    if (session) {
      const sameDaySession = await tx.select({ id: attendance_sessions.id }).from(attendance_sessions)
        .where(and(eq(attendance_sessions.user_id, input.user_id),
          eq(attendance_sessions.shift_date, input.shift_date),
          sql`${attendance_sessions.id} <> ${session.id}`)).limit(1);
      if (sameDaySession.length) conflict("توجد جلسة أخرى لهذا اليوم المحاسبي");
      const overlapping = await tx.select({ id: attendance_sessions.id }).from(attendance_sessions)
        .where(correctionSessionOverlap(input.user_id, checkIn, overlapEnd, session.id)).limit(1);
      if (overlapping.length) conflict("أوقات التصحيح تتداخل مع وردية أخرى");
    }
    if (timeline.some((event) => event.action === "break_start")) {
      const otherBreaks = await tx.select({ id: attendance_events.id }).from(attendance_events)
        .leftJoin(attendance_sessions, eq(attendance_events.session_id, attendance_sessions.id))
        .where(and(
          dailyBreakScope(input.user_id, input.shift_date),
          notInArray(attendance_events.id, current.map((event) => event.id)),
        )).limit(1);
      if (otherBreaks.length) conflict("يسمح باستراحة واحدة فقط في اليوم");
    }
    if (validateOnly) return { success: true };
    const originalSnapshot = current.map((event) => ({
      id: event.id,
      action: event.action,
      occurred_at: event.occurred_at.toISOString(),
      source: event.source,
      site_id: event.site_id ?? null,
      site_name: event.site_name ?? null,
    }));
    const correctedSnapshot: { id?: number; action: string; occurred_at: string; source?: string }[] = [];
    for (const event of timeline) {
      if (event.id != null) {
        await tx.update(attendance_events).set({
          occurred_at: new Date(event.occurred_at), updated_by: actorId, updated_at: now,
        }).where(and(eq(attendance_events.id, event.id), eq(attendance_events.user_id, input.user_id)));
        correctedSnapshot.push({ id: event.id, action: event.action, occurred_at: new Date(event.occurred_at).toISOString(), source: "manual" });
      } else {
        const [inserted] = await tx.insert(attendance_events).values({
          user_id: input.user_id,
          session_id: session?.id ?? input.session_id,
          shift_assignment_id: session?.shift_assignment_id ?? null,
          action: event.action,
          occurred_at: new Date(event.occurred_at),
          source: "manual", latitude: "0", longitude: "0", accuracy: "0",
          created_by: actorId, updated_by: actorId, updated_at: now,
        }).returning({ id: attendance_events.id });
        correctedSnapshot.push({ id: inserted?.id, action: event.action, occurred_at: new Date(event.occurred_at).toISOString(), source: "manual" });
      }
    }
    if (session) {
      const nextStatus = hasCheckOut ? "completed" : await resolveIncompleteStatus(session.id);
      await tx.update(attendance_sessions).set({
        check_in_at: checkIn,
        check_out_at: checkOut,
        ...(policy && policy.creditRule !== "eight_hours" ? {
          shift_start_at: checkIn,
          shift_end_at: new Date(+checkIn + policy.basicWindowMinutes * 60_000),
          window_start_at: checkIn,
          window_end_at: attendanceDeadline(checkIn, policy),
          expected_minutes: policy.basicWindowMinutes - policy.basicBreakMinutes,
        } : {}),
        session_status: nextStatus,
        closed_at: nextStatus === "open" ? null : now,
      }).where(eq(attendance_sessions.id, session.id));
    }
    await tx.insert(attendance_correction_logs).values({
      user_id: input.user_id,
      session_id: session?.id ?? input.session_id,
      shift_date: input.shift_date,
      actor_id: actorId,
      reason: reasonText || "استيراد تصحيحات كشف الحضور (Excel)",
      original_events: originalSnapshot,
      corrected_events: correctedSnapshot,
      source,
      created_at: now,
    });
    return { success: true };
}
