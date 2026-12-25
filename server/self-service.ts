import { emitWebhookEvent } from "./integrations/events";
import {
  administrative_requests,
  attendance_events,
  attendance_day_exceptions,
  attendance_sessions,
  internal_messages,
  shift_definitions,
  user_shift_assignments,
  user_violations,
  users,
} from "@shared/schema";
import { aliasedTable, and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";

import { requireAuth, requirePermission } from "./auth";
import { db } from "./db";
import { readScheduledShift, readWeeklyRestDay, shiftAllowsAction } from "./scheduled-attendance";
import { dailyBreakScope } from "./hr-single-break";
import { effectiveFactorySites, readAttendanceEffectiveDate, readAttendancePolicy, enforceAttendanceLocation, resolveShiftAllowedSites, sessionGpsAccuracyPolicy } from "./attendance-policy";
import { readApprovedOfficialHolidays } from "./official-holidays";
import { findOfficialHolidayForDay, isOfficialHolidayDay } from "../shared/official-holidays";
import { expireAttendanceForUser, reconcileAttendanceSessions } from "./attendance-session-expiry";
import { attendanceDay, attendanceDeadline, isAttendanceRestDay } from "../shared/attendance-calculation";
import type { CorrectionAction } from "../shared/attendance-correction-time";
import {
  applyCorrectionRequestInTransaction,
  CORRECTION_ACTION_LABELS_AR,
  notifyEmployeeOfCorrectionDecision,
  notifyManagersOfCorrectionRequest,
} from "./attendance-correction-requests";
import { requestInput, reviewInput } from "./self-service-inputs";
import { monthlyAttendanceStatuses, riyadhCalendarDay } from "./self-attendance-history";
import { readOwnPayrollPayslip, readOwnPayrollPayslips } from "./payroll-store";
import { arabicPayrollError } from "./payroll-errors";
import {
  attendanceSessionSummary,
  canRecordAttendance,
  completedSessionDaysInMonth,
  isPriorIncompleteSession,
  sessionEventState,
} from "./self-service-rules";

const router = Router();
const admin = requirePermission("admin");

function httpError(message: string, status: number, code?: string): Error & { status: number; code?: string } {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

function handle(
  fn: (req: Request, res: Response) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

const idParam = z.string().regex(/^[1-9]\d*$/, "المعرّف غير صالح")
  .transform(Number).refine(Number.isSafeInteger, "المعرّف غير صالح");
const MAX_STORED_ACCURACY = 10000;
const attendanceInput = z.object({
  action: z.enum(["check_in", "break_start", "break_end", "check_out"]),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  accuracy: z.number().finite().min(0).nullable().optional(),
}).strict();
const messageInput = z.object({
  recipient_id: z.number().int().positive(),
  body: z.string().trim().min(1, "محتوى الرسالة مطلوب").max(4000, "الرسالة طويلة جدًا"),
  reply_to_id: z.number().int().positive().optional(),
}).strict();
const violationInput = z.object({
  user_id: z.number().int().positive(),
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().min(1).max(10000),
}).strict();

function currentRiyadhMonth() {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const monthNumber = Number(parts.find((part) => part.type === "month")?.value);
  const month = `${year}-${String(monthNumber).padStart(2, "0")}`;
  // Riyadh uses UTC+03:00. Database timestamps are stored as instants.
  const start = new Date(Date.UTC(year, monthNumber - 1, 1) - 3 * 60 * 60 * 1000);
  const end = new Date(Date.UTC(year, monthNumber, 1) - 3 * 60 * 60 * 1000);
  return { month, start, end };
}

function monthForOffset(month: string, offset: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  const target = new Date(Date.UTC(year, monthNumber - 1 + offset, 1));
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

router.use(requireAuth);

router.get("/attendance", handle(async (req, res) => {
  const userId = req.user!.id;
  await reconcileAttendanceSessions(userId);
  const [policy, effectiveDate, approvedHolidays] = await Promise.all([
    readAttendancePolicy(),
    readAttendanceEffectiveDate(),
    readApprovedOfficialHolidays(),
  ]);
  const { month, start, end } = currentRiyadhMonth();
  const serverNow = new Date();
  const shiftDateStart = month + "-01";
  const nextMonth = monthForOffset(month, 1);
  const [events, sessionRows, approvedLeaves, profiles, exceptions, historicalAssignments, shiftDefinitions, userAssignments] = await Promise.all([
    db.select({
      id: attendance_events.id,
      session_id: attendance_events.session_id,
      shift_date: attendance_sessions.shift_date,
      action: attendance_events.action,
      occurred_at: attendance_events.occurred_at,
      latitude: attendance_events.latitude,
      longitude: attendance_events.longitude,
      accuracy: attendance_events.accuracy,
      site_id: attendance_events.site_id,
      site_name: attendance_events.site_name,
      site_distance_meters: attendance_events.site_distance_meters,
    })
      .from(attendance_events)
      .leftJoin(attendance_sessions, eq(attendance_events.session_id, attendance_sessions.id))
      .where(and(
        eq(attendance_events.user_id, userId),
        or(
          and(
            isNull(attendance_events.session_id),
            sql`${attendance_events.occurred_at} >= ${start}`,
            sql`${attendance_events.occurred_at} < ${end}`,
          ),
          and(
            sql`${attendance_sessions.shift_date} >= ${shiftDateStart}`,
            sql`${attendance_sessions.shift_date} < ${nextMonth}`,
          ),
        ),
      ))
      .orderBy(attendance_events.occurred_at, attendance_events.id),
    db.select().from(attendance_sessions)
      .where(and(
        eq(attendance_sessions.user_id, userId),
        or(
          and(
            sql`${attendance_sessions.shift_date} >= ${shiftDateStart}`,
            sql`${attendance_sessions.shift_date} < ${nextMonth}`,
          ),
          and(
            sql`${attendance_sessions.window_start_at} <= ${serverNow}`,
            sql`${attendance_sessions.window_end_at} >= ${serverNow}`,
          ),
          isNull(attendance_sessions.check_out_at),
        ),
      ))
      .orderBy(desc(attendance_sessions.shift_start_at)),
    db.select({ start: administrative_requests.leave_start_date, end: administrative_requests.leave_end_date })
      .from(administrative_requests).where(and(
        eq(administrative_requests.user_id, userId),
        eq(administrative_requests.type, "leave"),
        eq(administrative_requests.status, "approved"),
        or(
          isNull(administrative_requests.leave_start_date),
          isNull(administrative_requests.leave_end_date),
          and(sql`${administrative_requests.leave_start_date} < ${nextMonth}`, sql`${administrative_requests.leave_end_date} >= ${shiftDateStart}`),
        ),
      )),
    db.select({
      serviceStartDate: users.service_start_date,
      createdAt: users.created_at,
      included: users.include_in_attendance,
      systemUser: users.is_system_user,
      status: users.status,
    }).from(users).where(eq(users.id, userId)).limit(1),
    db.select({ day: attendance_day_exceptions.accounting_date }).from(attendance_day_exceptions)
      .where(eq(attendance_day_exceptions.user_id, userId)),
    effectiveDate && shiftDateStart < effectiveDate ? db.select({
      assignedAt: user_shift_assignments.assigned_at,
      unassignedAt: user_shift_assignments.unassigned_at,
      shift: {
        id: shift_definitions.id, startTime: shift_definitions.start_time, endTime: shift_definitions.end_time,
        nextDayCheckinTime: shift_definitions.next_day_checkin_time,
        earlyCheckinMinutes: shift_definitions.early_checkin_minutes,
        lateCheckoutMinutes: shift_definitions.late_checkout_minutes, breakMinutes: shift_definitions.break_minutes,
        geofenceEnabled: shift_definitions.geofence_enabled,
      },
    }).from(user_shift_assignments).innerJoin(shift_definitions, eq(user_shift_assignments.shift_id, shift_definitions.id))
      .where(and(eq(user_shift_assignments.user_id, userId), sql`${user_shift_assignments.assigned_at} < ${end}`,
        or(isNull(user_shift_assignments.unassigned_at), sql`${user_shift_assignments.unassigned_at} >= ${start}`),
        or(eq(shift_definitions.is_active, true), sql`${user_shift_assignments.unassigned_at} IS NOT NULL`))) : [],
    db.select({
      id: shift_definitions.id,
      nameAr: shift_definitions.name_ar,
      nameEn: shift_definitions.name_en,
    }).from(shift_definitions),
    db.select({
      shiftId: user_shift_assignments.shift_id,
      effectiveDate: user_shift_assignments.effective_date,
      assignedAt: user_shift_assignments.assigned_at,
      unassignedAt: user_shift_assignments.unassigned_at,
    })
      .from(user_shift_assignments)
      .where(eq(user_shift_assignments.user_id, userId))
      .orderBy(desc(user_shift_assignments.assigned_at)),
  ]);
  const currentSession = sessionRows.find(session =>
    session.session_status === "open" && !session.check_out_at && session.window_end_at >= serverNow,
  ) ?? sessionRows.find(session => session.shift_date === attendanceDay(serverNow));
  const currentEvents = currentSession
    ? await db.select({ action: attendance_events.action, occurred_at: attendance_events.occurred_at })
      .from(attendance_events)
      .where(and(
        eq(attendance_events.user_id, userId),
        eq(attendance_events.session_id, currentSession.id),
      ))
      .orderBy(attendance_events.occurred_at, attendance_events.id)
    : [];
  const status = currentSession && currentSession.session_status === "open"
    ? sessionEventState(currentEvents, currentSession.check_out_at) : "out";
  const session = attendanceSessionSummary(currentEvents, serverNow);
  const daysPresent = completedSessionDaysInMonth(sessionRows, month);
  const unresolvedIncompleteSession = sessionRows.find((row) => isPriorIncompleteSession(row, serverNow));
  const scheduled = policy.scheduledAttendance ? await readScheduledShift(db, userId, serverNow) : undefined;
  const profile = profiles[0];
  const eligible = Boolean(profile?.included && !profile.systemUser && profile.status === "active" && policy.configured);
  const allowedActions = !eligible ? [] : currentSession?.session_status === "open" && !currentSession.check_out_at
    ? (["break_start", "break_end", "check_out"] as const).filter(action =>
      shiftAllowsAction(currentSession.policy_snapshot, action, serverNow) &&
      canRecordAttendance(action, currentEvents.at(-1)?.action) &&
      (action !== "break_start" || !currentEvents.some(event => event.action === "break_start")))
    : (!policy.scheduledAttendance || scheduled?.canCheckIn) &&
      !sessionRows.some(row => row.shift_date === (scheduled?.day ?? attendanceDay(serverNow))) ? ["check_in"] : [];
  const withinShiftWindow = allowedActions.length > 0;
  const targetDay = scheduled?.day ?? attendanceDay(serverNow);
  const hasSessionForTargetDay = sessionRows.some(row => row.shift_date === targetDay);
  const checkInBlockReason: { code: string; messageAr: string; messageEn: string } | null = (() => {
    if (allowedActions.length > 0) return null;
    if (!policy.configured) {
      return {
        code: "POLICY_NOT_CONFIGURED",
        messageAr: "لا يمكن تسجيل الحضور الآن: لم يتم اعتماد إعدادات الحضور في إعدادات المصنع بعد.",
        messageEn: "Check-in unavailable: attendance settings have not been configured in Factory Settings yet.",
      };
    }
    if (!profile?.included || profile.systemUser || profile.status !== "active") {
      return {
        code: "NOT_INCLUDED_IN_ATTENDANCE",
        messageAr: "لا يمكن تسجيل الحضور: حسابك غير مشمول في نظام الحضور أو غير نشط.",
        messageEn: "Check-in unavailable: your account is not included in attendance or is inactive.",
      };
    }
    if (currentSession?.session_status === "open" && !currentSession.check_out_at) {
      return {
        code: "NO_ACTION_IN_OPEN_SESSION",
        messageAr: "جلسة الحضور مفتوحة حاليًا، ولا توجد حركة متاحة في هذا التوقيت ضمن نافذة الاستراحة أو الانصراف.",
        messageEn: "Your attendance session is open, and no break or checkout action is available at this time.",
      };
    }
    if (currentSession?.session_status === "missing_checkout") {
      return {
        code: "MISSING_CHECKOUT",
        messageAr: "تعذّر تسجيل حركة جديدة: توجد جلسة بانصراف مفقود تحتاج مراجعة من الموارد البشرية.",
        messageEn: "Action unavailable: a session has a missing checkout and requires HR review.",
      };
    }
    if (currentSession?.session_status === "completed" || hasSessionForTargetDay) {
      return {
        code: "SESSION_ALREADY_COMPLETED",
        messageAr: "اكتملت جلسة اليوم بالفعل. لا يمكن تسجيل جلسة حضور ثانية في اليوم المحاسبي نفسه.",
        messageEn: "Today’s session is already complete. A second check-in cannot be recorded on the same accounting day.",
      };
    }
    if (policy.scheduledAttendance && scheduled && !scheduled.canCheckIn) {
      const windowTextAr = scheduled.checkInWindowStart && scheduled.checkInWindowEnd
        ? `نافذة الحضور المتاحة من ${scheduled.checkInWindowStart} إلى ${scheduled.checkInWindowEnd} (مهلة تأخير الحضور ${scheduled.lateCheckinMinutes} دقيقة).`
        : `مهلة تأخير الحضور المحددة للوردية هي ${scheduled.lateCheckinMinutes} دقيقة.`;
      const windowTextEn = scheduled.checkInWindowStart && scheduled.checkInWindowEnd
        ? `Allowed check-in window is ${scheduled.checkInWindowStart}–${scheduled.checkInWindowEnd} (${scheduled.lateCheckinMinutes}-minute late check-in allowance).`
        : `Late check-in allowance for this shift is ${scheduled.lateCheckinMinutes} minutes.`;
      return {
        code: "OUTSIDE_CHECKIN_WINDOW",
        messageAr: `لا يمكن تسجيل الحضور الآن: الوقت الحالي خارج نافذة حضور الوردية (${scheduled.name} ${scheduled.startTime}–${scheduled.endTime}). ${windowTextAr}`,
        messageEn: `Check-in unavailable: current time is outside the shift check-in window (${scheduled.name} ${scheduled.startTime}–${scheduled.endTime}). ${windowTextEn}`,
      };
    }
    return {
      code: "ACTION_UNAVAILABLE",
      messageAr: "لا توجد حركة حضور متاحة حاليًا.",
      messageEn: "No attendance action is available right now.",
    };
  })();
  const weeklyRestDay = await readWeeklyRestDay(db);
  const dayHistory = monthlyAttendanceStatuses({
    month, now: serverNow,
    assignments: historicalAssignments,
    effectiveDate,
    weeklyRestDay: policy.scheduledAttendance ? weeklyRestDay : undefined,
    officialHolidays: approvedHolidays.holidays,
    recordedDays: [
      ...events.map((event) => event.shift_date ?? riyadhCalendarDay(event.occurred_at)),
      ...sessionRows.map((row) => row.shift_date),
    ],
    approvedLeaves,
    serviceStartDate: profile?.serviceStartDate ?? (profile?.createdAt ? riyadhCalendarDay(profile.createdAt) : null),
    included: Boolean(profile?.included && !profile?.systemUser),
    exceptions: exceptions.map(exception => exception.day),
  });
  const todayDay = riyadhCalendarDay(serverNow);
  const offDays: string[] = [];
  const allMonthDays = new Set<string>([
    ...events.map((event) => event.shift_date ?? riyadhCalendarDay(event.occurred_at)),
    ...(dayHistory.dayStatuses ?? []).map((entry) => entry.day),
  ]);
  for (let dayNum = 1; dayNum <= 31; dayNum++) {
    const day = `${month}-${String(dayNum).padStart(2, "0")}`;
    const parsed = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) break;
    if (day > todayDay) break;
    allMonthDays.add(day);
    const isApprovedLeave = approvedLeaves.some(
      (leave) => leave.start && leave.end && leave.start <= day && day <= leave.end,
    );
    if (
      isApprovedLeave
      || isAttendanceRestDay(day, weeklyRestDay)
      || isOfficialHolidayDay(day, approvedHolidays.holidays)
    ) {
      offDays.push(day);
    }
  }
  const shiftNameById = new Map(shiftDefinitions.map((def) => [def.id, { nameAr: def.nameAr, nameEn: def.nameEn }]));
  const resolveShiftLabel = (shiftId: string | null | undefined) => {
    if (!shiftId) return null;
    if (shiftId === "daily-session") return { nameAr: "جلسة يومية", nameEn: "Daily session" };
    return shiftNameById.get(shiftId) ?? null;
  };
  const assignmentShiftForDay = (day: string) => {
    const matched = userAssignments.find((assignment) => {
      const startDay = assignment.effectiveDate ?? riyadhCalendarDay(assignment.assignedAt);
      const endDay = assignment.unassignedAt ? riyadhCalendarDay(assignment.unassignedAt) : null;
      return startDay <= day && (!endDay || day <= endDay);
    });
    return resolveShiftLabel(matched?.shiftId);
  };
  const dayShifts: Record<string, { nameAr: string; nameEn: string | null }> = {};
  for (const row of sessionRows) {
    const label = resolveShiftLabel(row.shift_id);
    if (label && !dayShifts[row.shift_date]) dayShifts[row.shift_date] = label;
  }
  for (const day of allMonthDays) {
    if (!dayShifts[day]) {
      const assigned = assignmentShiftForDay(day);
      if (assigned) dayShifts[day] = assigned;
    }
  }

  const currentSessionAccuracy = currentSession
    ? sessionGpsAccuracyPolicy(currentSession, policy)
    : null;
  res.json({
    ...dayHistory,
    offDays,
    dayShifts,
    events: events.map((event) => ({
      ...event,
      latitude: Number(event.latitude),
      longitude: Number(event.longitude),
      accuracy: Number(event.accuracy),
    })),
    status,
    month,
    daysPresent,
    activeShift: { id: scheduled?.id ?? "daily-session", name: scheduled?.name ?? "جلسة الحضور", startTime: scheduled?.startTime ?? "", endTime: scheduled?.endTime ?? "",
      cutoffTime: scheduled?.cutoffTime ?? null,
      geofenceStatus: !policy.configured ? "invalid" : policy.geofenceEnabled ? "enabled" : "disabled",
      radiusMeters: policy.geofenceEnabled ? policy.radiusMeters : null },
    policy,
    allowedActions,
    withinShiftWindow,
    checkInBlockReason,
    serverNow,
    currentSession: currentSession ? {
      id: currentSession.id,
      shiftId: currentSession.shift_id,
      shiftDate: currentSession.shift_date,
      checkInAt: currentSession.check_in_at,
      checkOutAt: currentSession.check_out_at,
      incomplete: currentSession.check_out_at === null,
      sessionStatus: currentSession.session_status,
      windowEndAt: currentSession.window_end_at,
      geofenceEnabled: currentSession.policy_snapshot?.geofenceEnabled
        ?? Boolean(currentSession.policy_snapshot?.allowedSites?.length || currentSession.policy_snapshot?.shiftLocation || policy.geofenceEnabled),
      gpsAccuracyEnforced: currentSessionAccuracy!.enforceAccuracy,
      gpsAccuracyThresholdMeters: currentSessionAccuracy!.accuracyThresholdMeters,
    } : null,
    unresolvedIncompleteSession: unresolvedIncompleteSession ? {
      id: unresolvedIncompleteSession.id,
      shiftId: unresolvedIncompleteSession.shift_id,
      shiftDate: unresolvedIncompleteSession.shift_date,
      checkInAt: unresolvedIncompleteSession.check_in_at,
      windowEndAt: unresolvedIncompleteSession.window_end_at,
    } : null,
    workedSeconds: session.workedSeconds,
    sessionStartedAt: session.startedAt,
    actionTimes: Object.fromEntries(Object.entries(session.actionTimes).map(([action, time]) => [action, time.toISOString()])),
  });
}));

router.post("/attendance", handle(async (req, res) => {
  const input = attendanceInput.parse(req.body);
  const storedLatitude = String(input.latitude ?? 0);
  const storedLongitude = String(input.longitude ?? 0);
  const storedAccuracy = String(Math.min(Math.round((input.accuracy ?? 0) * 100) / 100, MAX_STORED_ACCURACY));
  const userId = req.user!.id;
  let recorded: { session_id: number; occurred_at: Date } | undefined;
  await db.transaction(async (tx) => {
    // Serialize actions per employee so simultaneous requests cannot skip a state.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${userId})`);
    const now = new Date();
    const [employee] = await tx.select({ included: users.include_in_attendance, status: users.status,
      systemUser: users.is_system_user }).from(users).where(eq(users.id, userId)).limit(1);
    if (!employee?.included || employee.status !== "active" || employee.systemUser)
      throw httpError("هذا المستخدم غير مشمول بالحضور", 403);
    const policy = await readAttendancePolicy(tx);
    await expireAttendanceForUser(tx, userId, now);
    if (input.action === "check_in") {
      const scheduled = policy.scheduledAttendance ? await readScheduledShift(tx, userId, now) : undefined;
      if (policy.scheduledAttendance && !scheduled?.canCheckIn) {
        const windowHint = scheduled?.checkInWindowStart && scheduled?.checkInWindowEnd
          ? ` (${scheduled.checkInWindowStart}–${scheduled.checkInWindowEnd})`
          : "";
        throw httpError(`التسجيل خارج نافذة حضور الوردية${windowHint}`, 409, "OUTSIDE_CHECKIN_WINDOW");
      }
      const occurrence = scheduled?.canCheckIn ? scheduled : undefined;
      const shiftAllowedSites = occurrence ? await resolveShiftAllowedSites(tx, occurrence.id, policy) : undefined;
      const gpsAccuracyEnforced = (policy.gpsAccuracyEnforced ?? true)
        && Boolean(shiftAllowedSites || policy.geofenceEnabled);
      const matchedSite = enforceAttendanceLocation(policy, input, shiftAllowedSites, undefined, gpsAccuracyEnforced);
      const shiftDate = occurrence?.day ?? attendanceDay(now);
      const approvedHolidays = await readApprovedOfficialHolidays(tx);
      const matchedHoliday = findOfficialHolidayForDay(shiftDate, approvedHolidays.holidays);
      const existing = await tx.select({ id: attendance_sessions.id })
        .from(attendance_sessions)
        .where(and(
          eq(attendance_sessions.user_id, userId),
          or(
            eq(attendance_sessions.shift_date, shiftDate),
            and(eq(attendance_sessions.session_status, "open"), isNull(attendance_sessions.check_out_at)),
            and(sql`${attendance_sessions.check_in_at} <= ${now}`, sql`${attendance_sessions.check_out_at} > ${now}`),
          ),
        ))
        .limit(1);
      if (existing[0]) throw httpError("توجد جلسة نشطة أو تم تسجيل حضور هذا اليوم مسبقًا", 409, "SESSION_ALREADY_EXISTS");

      const frozenSites = shiftAllowedSites
        ?? (policy.geofenceEnabled ? effectiveFactorySites(policy) : []);
      const [created] = await tx.insert(attendance_sessions).values({
        user_id: userId,
        shift_assignment_id: occurrence?.assignmentId ?? null,
        shift_id: occurrence?.id ?? "daily-session",
        shift_date: shiftDate,
        shift_start_at: occurrence?.start ?? now,
        shift_end_at: occurrence?.end ?? new Date(+now + policy.basicWindowMinutes * 60_000),
        window_start_at: occurrence?.checkInStart ?? now,
        window_end_at: occurrence?.checkoutEnd ?? attendanceDeadline(now, policy),
        expected_minutes: occurrence
          ? ((occurrence.policy.weeklyRest || occurrence.policy.officialHoliday) ? 0 : occurrence.policy.basicWindowMinutes)
          : (matchedHoliday ? 0 : policy.basicWindowMinutes - policy.basicBreakMinutes),
        check_in_at: now,
        session_status: "open",
        policy_snapshot: occurrence ? {
          ...occurrence.policy,
          geofenceEnabled: policy.geofenceEnabled,
          gpsAccuracyThresholdMeters: policy.gpsAccuracyThresholdMeters,
          gpsAccuracyEnforced,
          ...(frozenSites.length ? { allowedSites: frozenSites } : {}),
        } : {
          maxSessionMinutes: policy.maxSessionMinutes,
          basicWindowMinutes: policy.basicWindowMinutes,
          basicBreakMinutes: policy.basicBreakMinutes,
          geofenceEnabled: policy.geofenceEnabled,
          gpsAccuracyThresholdMeters: policy.gpsAccuracyThresholdMeters,
          gpsAccuracyEnforced,
          ...(frozenSites.length ? { allowedSites: frozenSites } : {}),
          ...(matchedHoliday ? {
            officialHoliday: true,
            officialHolidayNameAr: matchedHoliday.nameAr,
            officialHolidayNameEn: matchedHoliday.nameEn,
            officialHolidayType: matchedHoliday.type,
            officialHolidayWorkedRule: "all_hours_overtime" as const,
          } : {}),
        },
      }).returning({ id: attendance_sessions.id, check_in_at: attendance_sessions.check_in_at });
      await tx.insert(attendance_events).values({
        user_id: userId,
        shift_assignment_id: occurrence?.assignmentId ?? null,
        session_id: created.id,
        action: "check_in",
        occurred_at: created.check_in_at,
        latitude: storedLatitude,
        longitude: storedLongitude,
        accuracy: storedAccuracy,
        site_id: matchedSite?.id ?? null,
        site_name: matchedSite?.name ?? null,
        site_distance_meters: matchedSite?.distanceMeters ?? null,
      });
      recorded = { session_id: created.id, occurred_at: created.check_in_at };
      return;
    }

    const openSessions = await tx.select()
      .from(attendance_sessions)
      .where(and(eq(attendance_sessions.user_id, userId), isNull(attendance_sessions.check_out_at),
        eq(attendance_sessions.session_status, "open")))
      .orderBy(desc(attendance_sessions.shift_start_at));
    const eligibleSessions = openSessions.filter((candidate) =>
      candidate.window_start_at <= now && candidate.window_end_at >= now,
    );
    if (eligibleSessions.length > 1) {
      throw httpError("توجد أكثر من جلسة حضور مفتوحة ضمن النافذة الحالية", 409, "AMBIGUOUS_OPEN_SESSION");
    }
    const session = eligibleSessions[0];
    if (!session) {
      throw httpError("لا توجد جلسة حضور نشطة. الانصراف المفقود يحتاج تصحيحًا إداريًا", 409, "NO_OPEN_SESSION");
    }

    const sessionAccuracy = sessionGpsAccuracyPolicy(session, policy);
    const matchedSite = enforceAttendanceLocation(
      policy,
      input,
      session.policy_snapshot?.allowedSites ?? session.policy_snapshot?.shiftLocation,
      sessionAccuracy.accuracyThresholdMeters,
      sessionAccuracy.enforceAccuracy,
      session.policy_snapshot?.geofenceEnabled,
    );

    const sessionEvents = await tx.select({ id: attendance_events.id, action: attendance_events.action })
      .from(attendance_events)
      .where(and(
        eq(attendance_events.user_id, userId),
        eq(attendance_events.session_id, session.id),
      ))
      .orderBy(desc(attendance_events.id));
    if (!shiftAllowsAction(session.policy_snapshot, input.action, now))
      throw httpError("هذا الإجراء خارج النافذة المحددة للوردية", 409, "OUTSIDE_SHIFT_ACTION_WINDOW");
    const lastAction = sessionEvents[0]?.action;
    if (!canRecordAttendance(input.action, lastAction)) {
      throw httpError("هذا الإجراء غير متاح حسب حالة جلسة الحضور الحالية", 409, "INVALID_SESSION_ACTION");
    }
    if (input.action === "break_start") {
      const priorBreaks = await tx.select({ id: attendance_events.id }).from(attendance_events)
        .leftJoin(attendance_sessions, eq(attendance_events.session_id, attendance_sessions.id))
        .where(dailyBreakScope(userId, session.shift_date)).limit(1);
      if (priorBreaks.length) {
        throw httpError("يسمح باستراحة واحدة فقط في اليوم", 409, "DAILY_BREAK_ALREADY_TAKEN");
      }
    }
    if (input.action === "check_out") {
      const [closed] = await tx.update(attendance_sessions)
        .set({ check_out_at: now, session_status: "completed", closed_at: now })
        .where(and(
          eq(attendance_sessions.id, session.id),
          isNull(attendance_sessions.check_out_at),
        ))
        .returning({ check_out_at: attendance_sessions.check_out_at });
      if (!closed) throw httpError("تم إغلاق جلسة الحضور بالفعل", 409, "SESSION_ALREADY_CLOSED");
      await tx.insert(attendance_events).values({
        user_id: userId,
        shift_assignment_id: session.shift_assignment_id,
        session_id: session.id,
        action: input.action,
        occurred_at: closed.check_out_at!,
        latitude: storedLatitude,
        longitude: storedLongitude,
        accuracy: storedAccuracy,
        site_id: matchedSite?.id ?? null,
        site_name: matchedSite?.name ?? null,
        site_distance_meters: matchedSite?.distanceMeters ?? null,
      });
      recorded = { session_id: session.id, occurred_at: closed.check_out_at! };
      return;
    }
    await tx.insert(attendance_events).values({
      user_id: userId,
      shift_assignment_id: session.shift_assignment_id,
      session_id: session.id,
      action: input.action,
      occurred_at: now,
      latitude: storedLatitude,
      longitude: storedLongitude,
      accuracy: storedAccuracy,
      site_id: matchedSite?.id ?? null,
      site_name: matchedSite?.name ?? null,
      site_distance_meters: matchedSite?.distanceMeters ?? null,
    });
  });
  if (recorded) emitWebhookEvent(input.action === "check_in" ? "attendance.checked_in" : "attendance.checked_out",
    { user_id: userId, ...recorded, source: "self" });
  res.json({ success: true });
}));

router.get("/recipients", handle(async (req, res) => {
  const recipients = await db.select({
    id: users.id,
    display_name: users.display_name,
    display_name_ar: users.display_name_ar,
  })
    .from(users)
    .where(and(eq(users.status, "active"), ne(users.id, req.user!.id)))
    .orderBy(users.display_name_ar, users.display_name, users.id);
  res.json(recipients);
}));

router.get("/messages", handle(async (req, res) => {
  const userId = req.user!.id;
  const sender = aliasedTable(users, "message_sender");
  const recipient = aliasedTable(users, "message_recipient");
  const rows = await db.select({
    id: internal_messages.id,
    sender_id: internal_messages.sender_id,
    recipient_id: internal_messages.recipient_id,
    sender_name: sql<string>`COALESCE(${sender.display_name_ar}, ${sender.display_name}, ${sender.username}, 'مستخدم')`,
    recipient_name: sql<string>`COALESCE(${recipient.display_name_ar}, ${recipient.display_name}, ${recipient.username}, 'مستخدم')`,
    body: internal_messages.body,
    reply_to_id: internal_messages.reply_to_id,
    created_at: internal_messages.created_at,
    read_at: internal_messages.read_at,
  })
    .from(internal_messages)
    .innerJoin(sender, eq(internal_messages.sender_id, sender.id))
    .innerJoin(recipient, eq(internal_messages.recipient_id, recipient.id))
    .where(or(
      eq(internal_messages.sender_id, userId),
      eq(internal_messages.recipient_id, userId),
    ))
    .orderBy(desc(internal_messages.created_at), desc(internal_messages.id))
    .limit(200);
  res.json(rows);
}));

router.post("/messages", handle(async (req, res) => {
  const input = messageInput.parse(req.body);
  const senderId = req.user!.id;
  if (input.recipient_id === senderId) {
    throw httpError("لا يمكن إرسال رسالة إلى حسابك", 400);
  }
  const recipient = await db.select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, input.recipient_id), eq(users.status, "active")))
    .limit(1);
  if (!recipient[0]) throw httpError("المستخدم المستلِم غير موجود أو غير نشط", 404);
  if (input.reply_to_id) {
    const parent = await db.select({
      sender_id: internal_messages.sender_id,
      recipient_id: internal_messages.recipient_id,
    })
      .from(internal_messages)
      .where(eq(internal_messages.id, input.reply_to_id))
      .limit(1);
    const message = parent[0];
    const samePair = message && (
      (message.sender_id === senderId && message.recipient_id === input.recipient_id) ||
      (message.sender_id === input.recipient_id && message.recipient_id === senderId)
    );
    if (!samePair) throw httpError("لا يمكن الرد إلا على رسالة بين هذين المستخدمين", 400);
  }
  const [created] = await db.insert(internal_messages).values({
    sender_id: senderId,
    recipient_id: input.recipient_id,
    body: input.body,
    reply_to_id: input.reply_to_id ?? null,
  }).returning({
    id: internal_messages.id,
    sender_id: internal_messages.sender_id,
    recipient_id: internal_messages.recipient_id,
    body: internal_messages.body,
    reply_to_id: internal_messages.reply_to_id,
    created_at: internal_messages.created_at,
    read_at: internal_messages.read_at,
  });
  res.status(201).json(created);
}));

router.post("/messages/:id/read", handle(async (req, res) => {
  const id = idParam.parse(req.params.id);
  const recipientId = req.user!.id;
  const [updated] = await db.update(internal_messages)
    .set({ read_at: new Date() })
    .where(and(
      eq(internal_messages.id, id),
      eq(internal_messages.recipient_id, recipientId),
      sql`${internal_messages.read_at} IS NULL`,
    ))
    .returning({ id: internal_messages.id });
  if (!updated) {
    const ownMessage = await db.select({ id: internal_messages.id })
      .from(internal_messages)
      .where(and(eq(internal_messages.id, id), eq(internal_messages.recipient_id, recipientId)))
      .limit(1);
    if (!ownMessage[0]) throw httpError("الرسالة غير موجودة", 404);
  }
  res.json({ success: true });
}));

router.get("/requests", handle(async (req, res) => {
  const rows = await db.select({
    id: administrative_requests.id,
    type: administrative_requests.type,
    title: administrative_requests.title,
    details: administrative_requests.details,
    leave_start_date: administrative_requests.leave_start_date,
    leave_end_date: administrative_requests.leave_end_date,
    correction_date: administrative_requests.correction_date,
    correction_action: administrative_requests.correction_action,
    correction_time: administrative_requests.correction_time,
    correction_session_id: administrative_requests.correction_session_id,
    status: administrative_requests.status,
    response: administrative_requests.response,
    created_at: administrative_requests.created_at,
    responded_at: administrative_requests.responded_at,
  })
    .from(administrative_requests)
    .where(eq(administrative_requests.user_id, req.user!.id))
    .orderBy(desc(administrative_requests.created_at), desc(administrative_requests.id))
    .limit(200);
  res.json(rows);
}));

router.post("/requests", handle(async (req, res) => {
  const input = requestInput.parse(req.body);
  const userId = req.user!.id;
  const created = await db.transaction(async (tx) => {
    let correctionSessionId: number | null = null;
    let title = input.title;
    let details = input.details;

    if (input.type === "correction" && input.correction_date && input.correction_action && input.correction_time) {
      if (input.correction_session_id != null) {
        const [owned] = await tx
          .select({ id: attendance_sessions.id })
          .from(attendance_sessions)
          .where(and(
            eq(attendance_sessions.id, input.correction_session_id),
            eq(attendance_sessions.user_id, userId),
            eq(attendance_sessions.shift_date, input.correction_date),
          ))
          .limit(1);
        correctionSessionId = owned?.id ?? null;
      }
      if (correctionSessionId == null) {
        const [matched] = await tx
          .select({ id: attendance_sessions.id })
          .from(attendance_sessions)
          .where(and(
            eq(attendance_sessions.user_id, userId),
            eq(attendance_sessions.shift_date, input.correction_date),
          ))
          .limit(1);
        correctionSessionId = matched?.id ?? null;
      }
      const actionLabel = CORRECTION_ACTION_LABELS_AR[input.correction_action as CorrectionAction];
      if (!title) {
        title = `طلب تصحيح حضور · ${input.correction_date} · ${actionLabel} ← ${input.correction_time}`;
      }
      if (!details) {
        details = `طلب تصحيح ${actionLabel} ليوم ${input.correction_date} إلى الساعة ${input.correction_time}`;
      }
    }

    const [row] = await tx.insert(administrative_requests).values({
      user_id: userId,
      type: input.type,
      title,
      details,
      leave_start_date: input.leave_start_date ?? null,
      leave_end_date: input.leave_end_date ?? null,
      correction_date: input.type === "correction" ? input.correction_date ?? null : null,
      correction_action: input.type === "correction" ? input.correction_action ?? null : null,
      correction_time: input.type === "correction" ? input.correction_time ?? null : null,
      correction_session_id: input.type === "correction" ? correctionSessionId : null,
    }).returning({
      id: administrative_requests.id,
      type: administrative_requests.type,
      title: administrative_requests.title,
      details: administrative_requests.details,
      leave_start_date: administrative_requests.leave_start_date,
      leave_end_date: administrative_requests.leave_end_date,
      correction_date: administrative_requests.correction_date,
      correction_action: administrative_requests.correction_action,
      correction_time: administrative_requests.correction_time,
      correction_session_id: administrative_requests.correction_session_id,
      status: administrative_requests.status,
      response: administrative_requests.response,
      created_at: administrative_requests.created_at,
      responded_at: administrative_requests.responded_at,
    });

    if (row.type === "correction" && row.correction_date && row.correction_action && row.correction_time) {
      const [requester] = await tx
        .select({
          display_name_ar: users.display_name_ar,
          display_name: users.display_name,
          username: users.username,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      const requesterName = requester?.display_name_ar || requester?.display_name || requester?.username || `موظف #${userId}`;
      await notifyManagersOfCorrectionRequest(tx, {
        requestId: row.id,
        requesterId: userId,
        requesterName,
        correctionDate: row.correction_date,
        correctionAction: row.correction_action as CorrectionAction,
        correctionTime: row.correction_time,
        details: row.details,
      });
    }

    return row;
  });
  res.status(201).json(created);
}));

router.get("/violations", handle(async (req, res) => {
  const rows = await db.select({
    id: user_violations.id,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  })
    .from(user_violations)
    .where(eq(user_violations.user_id, req.user!.id))
    .orderBy(desc(user_violations.created_at), desc(user_violations.id))
    .limit(200);
  res.json(rows);
}));

router.post("/violations/:id/ack", handle(async (req, res) => {
  const id = idParam.parse(req.params.id);
  const userId = req.user!.id;
  const [updated] = await db.update(user_violations)
    .set({ acknowledged_at: new Date() })
    .where(and(
      eq(user_violations.id, id),
      eq(user_violations.user_id, userId),
      sql`${user_violations.acknowledged_at} IS NULL`,
    ))
    .returning({ id: user_violations.id });
  if (!updated) {
    const ownViolation = await db.select({ id: user_violations.id })
      .from(user_violations)
      .where(and(eq(user_violations.id, id), eq(user_violations.user_id, userId)))
      .limit(1);
    if (!ownViolation[0]) throw httpError("المخالفة غير موجودة", 404);
  }
  res.json({ success: true });
}));

router.get("/admin/requests", admin, handle(async (req, res) => {
  const rows = await db.select({
    id: administrative_requests.id,
    user_id: administrative_requests.user_id,
    user_name: sql<string>`COALESCE(${users.display_name_ar}, ${users.display_name}, ${users.username}, 'مستخدم')`,
    type: administrative_requests.type,
    title: administrative_requests.title,
    details: administrative_requests.details,
    leave_start_date: administrative_requests.leave_start_date,
    leave_end_date: administrative_requests.leave_end_date,
    correction_date: administrative_requests.correction_date,
    correction_action: administrative_requests.correction_action,
    correction_time: administrative_requests.correction_time,
    correction_session_id: administrative_requests.correction_session_id,
    status: administrative_requests.status,
    response: administrative_requests.response,
    created_at: administrative_requests.created_at,
    responded_at: administrative_requests.responded_at,
  })
    .from(administrative_requests)
    .innerJoin(users, eq(administrative_requests.user_id, users.id))
    .where(req.query.missing_leave_dates === "1" ? and(
      eq(users.include_in_attendance, true),
      eq(administrative_requests.type, "leave"),
      eq(administrative_requests.status, "approved"),
      or(isNull(administrative_requests.leave_start_date), isNull(administrative_requests.leave_end_date)),
    ) : eq(users.include_in_attendance, true))
    .orderBy(desc(administrative_requests.created_at), desc(administrative_requests.id))
    .limit(500);
  res.json(rows);
}));

router.patch("/admin/requests/:id", admin, handle(async (req, res) => {
  const id = idParam.parse(req.params.id);
  const input = reviewInput.parse(req.body);
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(administrative_requests)
      .where(eq(administrative_requests.id, id)).limit(1).for("update");
    if (!existing) throw httpError("الطلب غير موجود", 404);
    const datesProvided = input.leave_start_date !== undefined;
    if (datesProvided && existing.type !== "leave") throw httpError("تواريخ الإجازة متاحة لطلبات الإجازة فقط", 400);
    const start = input.leave_start_date ?? existing.leave_start_date;
    const end = input.leave_end_date ?? existing.leave_end_date;
    if (input.status === "approved" && existing.type === "leave" && (!start || !end || start > end)) {
      throw httpError("تاريخ بداية ونهاية الإجازة مطلوبان", 400);
    }
    if (
      existing.type === "correction"
      && input.status === "approved"
      && existing.status !== "approved"
      && !input.skip_apply
    ) {
      await applyCorrectionRequestInTransaction(tx, existing, req.user!.id, input.response);
    }
    const [row] = await tx.update(administrative_requests).set({
      ...(input.status ? { status: input.status, response: input.response || null, responded_at: new Date() } : {}),
      ...(datesProvided ? { leave_start_date: start, leave_end_date: end } : {}),
    }).where(eq(administrative_requests.id, id)).returning({
      id: administrative_requests.id,
      user_id: administrative_requests.user_id,
      status: administrative_requests.status,
      response: administrative_requests.response,
      responded_at: administrative_requests.responded_at,
      leave_start_date: administrative_requests.leave_start_date,
      leave_end_date: administrative_requests.leave_end_date,
      correction_date: administrative_requests.correction_date,
      correction_action: administrative_requests.correction_action,
      correction_time: administrative_requests.correction_time,
      correction_session_id: administrative_requests.correction_session_id,
    });
    if (
      existing.type === "correction"
      && input.status
      && existing.correction_date
      && existing.correction_action
      && existing.correction_time
    ) {
      await notifyEmployeeOfCorrectionDecision(tx, {
        actorId: req.user!.id,
        employeeId: existing.user_id,
        status: input.status,
        correctionDate: existing.correction_date,
        correctionAction: existing.correction_action as CorrectionAction,
        correctionTime: existing.correction_time,
        response: input.response,
      });
    }
    return row;
  });
  res.json(updated);
}));

router.get("/admin/violations", admin, handle(async (_req, res) => {
  const rows = await db.select({
    id: user_violations.id,
    user_id: user_violations.user_id,
    user_name: sql<string>`COALESCE(${users.display_name_ar}, ${users.display_name}, ${users.username}, 'مستخدم')`,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  })
    .from(user_violations)
    .innerJoin(users, eq(user_violations.user_id, users.id))
    .where(eq(users.include_in_attendance, true))
    .orderBy(desc(user_violations.created_at), desc(user_violations.id))
    .limit(500);
  res.json(rows);
}));

router.post("/admin/violations", admin, handle(async (req, res) => {
  const input = violationInput.parse(req.body);
  const user = await db.select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, input.user_id), eq(users.status, "active"), eq(users.include_in_attendance, true)))
    .limit(1);
  if (!user[0]) throw httpError("المستخدم المحدد غير موجود أو غير مشمول بالحضور", 404);
  const [created] = await db.insert(user_violations).values(input).returning({
    id: user_violations.id,
    user_id: user_violations.user_id,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  });
  res.status(201).json(created);
}));

// Employee self-service payslips: identity comes strictly from the session without granting view_payroll.
function rejectUnexpectedPayslipQuery(req: Request) {
  if (Object.keys(req.query).length === 0) return;
  const english = req.get("Accept-Language")?.startsWith("en");
  throw httpError(
    english ? "Invalid payslip request parameters." : "معاملات طلب قسيمة الراتب غير مسموح بها.",
    400,
  );
}

router.get("/payslips", handle(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  rejectUnexpectedPayslipQuery(req);
  const payslips = await readOwnPayrollPayslips(req.user!.id);
  res.json({ payslips });
}));

router.get("/payslips/:month", handle(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  rejectUnexpectedPayslipQuery(req);
  const english = req.get("Accept-Language")?.startsWith("en");
  let slip;
  try {
    slip = await readOwnPayrollPayslip(req.user!.id, req.params.month);
  } catch (error) {
    const cause = error as Error & { status?: number };
    if (cause.status && cause.status < 500) {
      return res.status(cause.status).json({
        message: english ? cause.message : arabicPayrollError(cause.message),
      });
    }
    throw error;
  }
  if (!slip) {
    return res.status(404).json({
      message: english
        ? "No approved payslip is available for this month."
        : "لا توجد قسيمة راتب معتمدة متاحة لك في هذا الشهر.",
    });
  }
  return res.json(slip);
}));

router.all("/payslips/*", (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const english = req.get("Accept-Language")?.startsWith("en");
  res.status(404).json({
    message: english ? "Payslip endpoint was not found." : "مسار قسيمة الراتب غير موجود.",
  });
});

export default router;
