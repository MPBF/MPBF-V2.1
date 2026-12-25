import { emitWebhookEvent } from "./integrations/events";
import { administrative_requests, attendance_correction_logs, attendance_day_exceptions, attendance_events, attendance_sessions, sections, shift_definitions, system_settings, user_shift_assignments, user_violations, users } from "@shared/schema";
import { and, desc, eq, gt, gte, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { requireAnyPermission } from "./auth";
import { db } from "./db";
import { dayRange, monthRange } from "./hr-report";
import { correctAttendance, correctionInput, correctAttendanceBulk, bulkCorrectionInput } from "./hr-correction";
import attendanceWorkbookRouter from "./attendance-workbook";
import { ATTENDANCE_POLICY_KEY, ATTENDANCE_SETTINGS_LOCK, attendancePolicyInput, effectiveFactorySites, readAttendanceEffectiveDate, readAttendancePolicy, WEEKLY_REST_DAYS } from "./attendance-policy";
import { readApprovedOfficialHolidays } from "./official-holidays";
import { reconcileAttendanceSessions } from "./attendance-session-expiry";
import { aggregatePeriodSummary, computeDailyAttendanceRange, filterDailyAttendanceRows, summarizeDailyCounts } from "./hr-daily-attendance";
import { parseTimeMinutes } from "./shift-geofence";
import { isCalendarDate } from "./self-service-inputs";
import type { CorrectionAction } from "../shared/attendance-correction-time";
import {
  applyCorrectionRequestInTransaction,
  notifyEmployeeOfCorrectionDecision,
} from "./attendance-correction-requests";
import { attendanceDay, calculateAttendanceSession, calculateLegacyAttendanceSession } from "../shared/attendance-calculation";

const router = Router();
const hrAdmin = requireAnyPermission("manage_hr", "manage_attendance", "admin");
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

const shiftFields = z.object({
  id: z.string().trim().min(1).max(80),
  name_ar: z.string().trim().min(1).max(120),
  name_en: z.string().trim().max(120).nullable().optional(),
  start_time: z.string().regex(timePattern, "وقت بداية الوردية غير صالح"),
  end_time: z.string().regex(timePattern, "وقت نهاية الوردية غير صالح"),
  next_day_checkin_time: z.string().regex(timePattern, "وقت دخول اليوم التالي غير صالح").default("06:00"),
  early_checkin_minutes: z.number().int().min(0).max(240).default(60),
  late_checkin_minutes: z.number().int().min(0).max(720).default(120),
  late_checkout_minutes: z.number().int().min(0).max(720).default(240),
  break_minutes: z.number().int().min(0).max(240).default(60),
  break_window_start: z.string().regex(timePattern).nullable().optional(),
  break_window_end: z.string().regex(timePattern).nullable().optional(),
  allowed_site_ids: z.array(z.string().trim().min(1).max(80)).max(30).nullable().optional(),
  cutoff_time: z.string().regex(timePattern, "وقت إغلاق الدورة غير صالح").nullable().optional(),
  expected_checkout_time: z.string().regex(timePattern, "وقت الانصراف المتوقع غير صالح").nullable().optional(),
  break_mode: z.enum(["paid_within_limit", "unpaid_deducted", "fixed_deducted"]).default("paid_within_limit"),
  overtime_enabled: z.boolean().default(true),
  overtime_max_minutes: z.number().int().min(0).max(720).nullable().optional(),
  overtime_multiplier: z.number().finite().min(1).max(3).nullable().optional(),
  geofence_enabled: z.boolean().default(false),
  geofence_center_lat: z.number().finite().min(-90).max(90).nullable().optional(),
  geofence_center_lng: z.number().finite().min(-180).max(180).nullable().optional(),
  geofence_radius_meters: z.number().int().min(20).max(5000).default(300),
  is_active: z.boolean().default(true),
}).strict();
const validateGeofence = (value: {
  start_time: string;
  end_time: string;
  break_window_start?: string | null;
  break_window_end?: string | null;
  cutoff_time?: string | null;
  expected_checkout_time?: string | null;
  geofence_enabled: boolean;
  geofence_center_lat?: number | null;
  geofence_center_lng?: number | null;
}, context: z.RefinementCtx) => {
  if (value.start_time === value.end_time) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["end_time"], message: "يجب أن يختلف وقت نهاية الوردية عن وقت بدايتها" });
  }
  const start = parseTimeMinutes(value.start_time);
  const end = parseTimeMinutes(value.end_time);
  const shiftDuration = start !== null && end !== null ? (end - start + 1440) % 1440 : null;
  const breakStart = parseTimeMinutes(value.break_window_start ?? "");
  const breakEnd = parseTimeMinutes(value.break_window_end ?? "");
  if ((breakStart === null) !== (breakEnd === null) ||
      (start !== null && shiftDuration !== null && breakStart !== null && breakEnd !== null &&
        ((breakStart - start + 1440) % 1440 >= (breakEnd - start + 1440) % 1440 ||
          (breakEnd - start + 1440) % 1440 > shiftDuration))) {
    context.addIssue({ code: "custom", path: ["break_window_end"], message: "يجب تحديد نافذة استراحة مرتبة داخل الوردية" });
  }
  const cutoff = parseTimeMinutes(value.cutoff_time ?? "");
  const cutoffOffset = start !== null && cutoff !== null ? (cutoff - start + 1440) % 1440 : null;
  if (cutoff !== null && start !== null && shiftDuration !== null) {
    if (cutoffOffset === 0 || (cutoffOffset !== null && cutoffOffset < shiftDuration)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["cutoff_time"], message: "يجب أن يكون وقت إغلاق الدورة عند نهاية الوردية أو بعدها" });
    }
  }
  const expectedCheckout = parseTimeMinutes(value.expected_checkout_time ?? "");
  const expectedOffset = start !== null && expectedCheckout !== null ? (expectedCheckout - start + 1440) % 1440 : null;
  if (expectedCheckout !== null && start !== null) {
    if (expectedOffset === 0 || (cutoffOffset !== null && cutoffOffset > 0 && expectedOffset !== null && expectedOffset > cutoffOffset)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["expected_checkout_time"], message: "يجب أن يكون وقت الانصراف المتوقع بعد البداية وقبل وقت إغلاق الدورة" });
    }
  }
};
const shiftInput = shiftFields.superRefine(validateGeofence);
const shiftUpdateInput = shiftFields.omit({ id: true }).superRefine(validateGeofence);

const assignmentsInput = z.object({
  user_ids: z.array(z.number().int().positive()).min(1).max(500),
  shift_id: z.string().trim().min(1).max(80).nullable(),
  effective_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "تاريخ السريان غير صالح").optional(),
}).strict();
const attendanceAction = z.enum(["check_in", "break_start", "break_end", "check_out"]);
const attendanceEventInput = z.object({
  user_id: z.number().int().positive(),
  action: attendanceAction,
  occurred_at: z.string().datetime(),
}).strict();
const checkoutInput = z.object({ occurred_at: z.string().datetime(), break_end_at: z.string().datetime().optional() }).strict();
const violationInput = z.object({
  user_id: z.number().int().positive(),
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().min(1).max(5000),
}).strict();

function positiveId(value: unknown, label: string) {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw Object.assign(new Error(`${label} غير صالح`), { status: 400 });
  return parsed;
}

function textFilter(value: unknown, max = 80) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function handle(fn: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) =>
    Promise.resolve(fn(req, res)).catch((error) => {
      if (error instanceof z.ZodError) {
        const message = error.issues[0]?.message || "بيانات الطلب غير صالحة";
        return res.status(400).json({ message });
      }
      return next(error);
    });
}

router.use(hrAdmin);
router.use("/attendance-workbook", attendanceWorkbookRouter);

router.get("/attendance-policy", handle(async (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.json(await readAttendancePolicy());
}));
router.put("/attendance-policy", handle(async (req, res) => {
  const input = attendancePolicyInput.parse(req.body);
  const value = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ATTENDANCE_SETTINGS_LOCK})`);
    const { configured: _configured, ...previous } = await readAttendancePolicy(tx);
    const value = {
      ...previous,
      ...input,
      scheduledAttendance: previous.scheduledAttendance,
      sites: previous.sites,
      gpsAccuracyEnforced: previous.gpsAccuracyEnforced,
      gpsAccuracyThresholdMeters: previous.gpsAccuracyThresholdMeters,
      weeklyRestDay: previous.weeklyRestDay,
      dailyBasicHours: previous.dailyBasicHours,
      overtimeMultiplier: previous.overtimeMultiplier,
      restDayOvertimeEnabled: previous.restDayOvertimeEnabled,
      maxDailyOvertimeHours: previous.maxDailyOvertimeHours,
      shiftOverridePriority: previous.shiftOverridePriority,
      geofenceEnabled: previous.scheduledAttendance || input.geofenceEnabled,
    };
    await tx.insert(system_settings).values({
      setting_key: ATTENDANCE_POLICY_KEY, setting_value: JSON.stringify(value), updated_by: req.user!.id, updated_at: new Date(),
    }).onConflictDoUpdate({ target: system_settings.setting_key, set: {
      setting_value: JSON.stringify(value), updated_by: req.user!.id, updated_at: new Date(),
    } });
    return value;
  });
  res.json({ ...value, configured: true });
}));

router.get("/attendance-exceptions", handle(async (req, res) => {
  const month = textFilter(req.query.month);
  const { end } = monthRange(month);
  const rows = await db.select({
    id: attendance_day_exceptions.id,
    user_id: attendance_day_exceptions.user_id,
    accounting_date: attendance_day_exceptions.accounting_date,
    reason: attendance_day_exceptions.reason,
    created_by: attendance_day_exceptions.created_by,
    created_at: attendance_day_exceptions.created_at,
  }).from(attendance_day_exceptions)
    .innerJoin(users, eq(attendance_day_exceptions.user_id, users.id))
    .where(and(
      eq(users.include_in_attendance, true),
      gte(attendance_day_exceptions.accounting_date, `${month}-01`),
      lt(attendance_day_exceptions.accounting_date, new Date(+end + 10800000).toISOString().slice(0, 10)),
    ))
    .orderBy(attendance_day_exceptions.accounting_date, attendance_day_exceptions.user_id);
  res.json(rows);
}));
router.post("/attendance-exceptions", handle(async (req, res) => {
  const input = z.object({ user_id: z.number().int().positive(),
    accounting_date: z.string(), reason: z.string().trim().min(1).max(1000) }).strict().parse(req.body);
  dayRange(input.accounting_date);
  const [employee] = await db.select({ id: users.id }).from(users).where(and(
    eq(users.id, input.user_id), eq(users.include_in_attendance, true), eq(users.is_system_user, false),
  )).limit(1);
  if (!employee) return res.status(404).json({ message: "الموظف غير موجود أو غير مشمول بالحضور" });
  const [row] = await db.insert(attendance_day_exceptions).values({ ...input, created_by: req.user!.id })
    .onConflictDoUpdate({ target: [attendance_day_exceptions.user_id, attendance_day_exceptions.accounting_date],
      set: { reason: input.reason, created_by: req.user!.id, created_at: new Date() } }).returning();
  res.json(row);
}));
router.delete("/attendance-exceptions/:id", handle(async (req, res) => {
  const id = positiveId(req.params.id, "الاستثناء");
  await db.delete(attendance_day_exceptions).where(eq(attendance_day_exceptions.id, id!));
  res.json({ success: true });
}));

router.get("/data", handle(async (_req, res) => {
  const [shifts, employeeRows, history, factoryPolicy] = await Promise.all([
    db.select().from(shift_definitions).orderBy(shift_definitions.start_time, shift_definitions.name_ar),
    db.select({
      id: users.id,
      username: users.username,
      display_name: users.display_name,
      display_name_ar: users.display_name_ar,
      section_id: users.section_id,
      section_name: sql<string | null>`COALESCE(${sections.name_ar}, ${sections.name})`,
      section_name_ar: sections.name_ar,
      section_name_en: sections.name,
      assignment_id: user_shift_assignments.id,
      shift_id: user_shift_assignments.shift_id,
      effective_date: user_shift_assignments.effective_date,
      assigned_at: user_shift_assignments.assigned_at,
    }).from(users)
      .leftJoin(sections, eq(users.section_id, sections.id))
      .leftJoin(user_shift_assignments, and(
        eq(user_shift_assignments.user_id, users.id),
        isNull(user_shift_assignments.unassigned_at),
      ))
      .where(and(eq(users.status, "active"), eq(users.include_in_attendance, true), eq(users.is_system_user, false)))
      .orderBy(users.display_name_ar, users.display_name, users.username),
    db.select({
      id: user_shift_assignments.id,
      user_id: user_shift_assignments.user_id,
      shift_id: user_shift_assignments.shift_id,
      effective_date: user_shift_assignments.effective_date,
      assigned_at: user_shift_assignments.assigned_at,
      unassigned_at: user_shift_assignments.unassigned_at,
      assigned_by: user_shift_assignments.assigned_by,
    }).from(user_shift_assignments)
      .innerJoin(users, eq(user_shift_assignments.user_id, users.id))
      .where(eq(users.include_in_attendance, true))
      .orderBy(desc(user_shift_assignments.assigned_at), desc(user_shift_assignments.id))
      .limit(300),
    readAttendancePolicy(),
  ]);
  const counts = new Map<string, number>();
  employeeRows.forEach((employee) => {
    if (employee.shift_id) counts.set(employee.shift_id, (counts.get(employee.shift_id) ?? 0) + 1);
  });
  res.json({
    shifts: shifts.map((shift) => ({
      ...shift,
      geofence_center_lat: shift.geofence_center_lat == null ? null : Number(shift.geofence_center_lat),
      geofence_center_lng: shift.geofence_center_lng == null ? null : Number(shift.geofence_center_lng),
      overtime_multiplier: shift.overtime_multiplier == null ? null : Number(shift.overtime_multiplier),
      assigned_users: counts.get(shift.id) ?? 0,
    })),
    users: employeeRows,
    history,
    factorySites: effectiveFactorySites(factoryPolicy),
    factoryPolicy: {
      scheduledAttendance: factoryPolicy.scheduledAttendance ?? false,
      gpsAccuracyEnforced: factoryPolicy.gpsAccuracyEnforced,
      gpsAccuracyThresholdMeters: factoryPolicy.gpsAccuracyThresholdMeters,
      weeklyRestDay: factoryPolicy.weeklyRestDay,
      dailyBasicHours: factoryPolicy.dailyBasicHours,
      overtimeMultiplier: factoryPolicy.overtimeMultiplier,
      restDayOvertimeEnabled: factoryPolicy.restDayOvertimeEnabled,
      maxDailyOvertimeHours: factoryPolicy.maxDailyOvertimeHours,
      shiftOverridePriority: factoryPolicy.shiftOverridePriority,
    },
  });
}));

router.get("/attendance-events", handle(async (req, res) => {
  const month = textFilter(req.query.month);
  const day = textFilter(req.query.day, 10) || new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { start, end } = month ? monthRange(month) : dayRange(day);
  const sessionDateFilter = month
    ? and(
      gte(attendance_sessions.shift_date, `${month}-01`),
      lt(attendance_sessions.shift_date, new Date(end.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10)),
    )
    : eq(attendance_sessions.shift_date, day);
  const userId = positiveId(req.query.user_id, "الموظف");
  const sectionId = textFilter(req.query.section_id, 20);
  const conditions: SQL[] = [eq(users.include_in_attendance, true), or(
    and(isNull(attendance_events.session_id), gte(attendance_events.occurred_at, start), lt(attendance_events.occurred_at, end)),
    sessionDateFilter,
  )!];
  if (userId) conditions.push(eq(attendance_events.user_id, userId));
  if (sectionId) conditions.push(eq(users.section_id, sectionId));
  const rows = await db.select({
    id: attendance_events.id,
    user_id: attendance_events.user_id,
    username: users.username,
    display_name: users.display_name,
    display_name_ar: users.display_name_ar,
    section_id: users.section_id,
    section_name: sql<string | null>`COALESCE(${sections.name_ar}, ${sections.name})`,
    action: attendance_events.action,
    occurred_at: attendance_events.occurred_at,
    shift_date: attendance_sessions.shift_date,
    session_id: attendance_events.session_id,
    shift_id: attendance_sessions.shift_id,
    shift_name_ar: shift_definitions.name_ar,
    shift_name_en: shift_definitions.name_en,
    expected_minutes: attendance_sessions.expected_minutes,
    check_in_at: attendance_sessions.check_in_at,
    check_out_at: attendance_sessions.check_out_at,
    policy_snapshot: attendance_sessions.policy_snapshot,
    session_status: attendance_sessions.session_status,
    site_id: attendance_events.site_id,
    site_name: attendance_events.site_name,
    site_distance_meters: attendance_events.site_distance_meters,
    source: attendance_events.source,
    created_by: attendance_events.created_by,
    updated_by: attendance_events.updated_by,
    updated_at: attendance_events.updated_at,
  }).from(attendance_events)
    .innerJoin(users, eq(attendance_events.user_id, users.id))
    .leftJoin(sections, eq(users.section_id, sections.id))
    .leftJoin(attendance_sessions, eq(attendance_events.session_id, attendance_sessions.id))
    .leftJoin(shift_definitions, eq(attendance_sessions.shift_id, shift_definitions.id))
    .where(and(...conditions))
    .orderBy(desc(attendance_events.occurred_at), desc(attendance_events.id));
  res.json(rows);
}));

router.post("/attendance-events", requireAnyPermission("manage_attendance", "admin"), handle(async (req, res) => {
  const input = attendanceEventInput.parse(req.body);
  if (input.action !== "break_end") {
    return res.status(409).json({ message: "يُسمح يدويًا بإضافة نهاية الاستراحة فقط لجلسة مفتوحة. استخدم تسجيل الانصراف المخصص لإغلاق الجلسة." });
  }
  const occurredAt = new Date(input.occurred_at);
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${input.user_id})`);
    const sessions = await tx.select({
      id: attendance_sessions.id,
      userId: attendance_sessions.user_id,
      assignmentId: attendance_sessions.shift_assignment_id,
      checkInAt: attendance_sessions.check_in_at,
      shiftStartAt: attendance_sessions.shift_start_at,
      windowEndAt: attendance_sessions.window_end_at,
    }).from(attendance_sessions).where(and(
      eq(attendance_sessions.user_id, input.user_id),
      isNull(attendance_sessions.check_out_at),
      lte(attendance_sessions.check_in_at, occurredAt),
    )).orderBy(desc(attendance_sessions.shift_start_at)).limit(1);
    const session = sessions[0];
    if (!session) return { error: { status: 409, message: "لا توجد جلسة حضور غير مكتملة لهذا الموظف والوقت المحدد" } };
    if (occurredAt > session.windowEndAt) {
      return { error: { status: 409, message: "وقت الحركة يتجاوز الحد الأقصى للجلسة" } };
    }
    if (occurredAt > new Date()) {
      return { error: { status: 409, message: "لا يمكن تسجيل نهاية الاستراحة بتاريخ مستقبلي" } };
    }
    const latestRows = await tx.select({
      action: attendance_events.action,
      occurredAt: attendance_events.occurred_at,
    }).from(attendance_events).where(eq(attendance_events.session_id, session.id))
      .orderBy(desc(attendance_events.id)).limit(1);
    const latest = latestRows[0];
    if (!latest || latest.action !== "break_start") {
      return { error: { status: 409, message: "يمكن تسجيل نهاية الاستراحة يدويًا فقط عند وجود استراحة مفتوحة" } };
    }
    if (occurredAt <= latest.occurredAt) {
      return { error: { status: 409, message: "يجب أن يكون وقت نهاية الاستراحة بعد آخر إجراء في الجلسة" } };
    }
    const nextSession = await tx.select({ checkInAt: attendance_sessions.check_in_at })
      .from(attendance_sessions).where(and(
        eq(attendance_sessions.user_id, session.userId),
        gt(attendance_sessions.shift_start_at, session.shiftStartAt),
      )).orderBy(attendance_sessions.shift_start_at).limit(1);
    if (nextSession[0] && occurredAt >= nextSession[0].checkInAt) {
      return { error: { status: 409, message: "وقت نهاية الاستراحة يتداخل مع وردية لاحقة" } };
    }
    const [event] = await tx.insert(attendance_events).values({
      user_id: session.userId,
      shift_assignment_id: session.assignmentId,
      session_id: session.id,
      action: "break_end",
      occurred_at: occurredAt,
      latitude: "0",
      longitude: "0",
      accuracy: "0",
      source: "manual",
      created_by: req.user!.id,
      updated_by: req.user!.id,
    }).returning();
    return { event };
  });
  if (result.error) return res.status(result.error.status).json({ message: result.error.message });
  res.status(201).json(result.event);
}));

router.put("/attendance-events/:id", requireAnyPermission("manage_attendance", "admin"), handle(async (req, res) => {
  const id = positiveId(req.params.id, "السجل");
  const input = attendanceEventInput.parse(req.body);
  const occurredAt = new Date(input.occurred_at);
  const existing = await db.select({ id: attendance_events.id, sessionId: attendance_events.session_id })
    .from(attendance_events).where(eq(attendance_events.id, id!)).limit(1);
  if (!existing[0]) return res.status(404).json({ message: "سجل الحضور غير موجود" });
  if (existing[0].sessionId != null) {
    return res.status(409).json({ message: "لا يمكن تعديل إجراء مرتبط بجلسة حضور؛ استخدم مسار تصحيح الجلسة المخصص" });
  }
  const employee = await db.select({ id: users.id }).from(users).where(eq(users.id, input.user_id)).limit(1);
  if (!employee[0]) return res.status(404).json({ message: "الموظف غير موجود" });
  const assignment = await db.select({ id: user_shift_assignments.id }).from(user_shift_assignments).where(and(
    eq(user_shift_assignments.user_id, input.user_id),
    lte(user_shift_assignments.assigned_at, occurredAt),
    or(isNull(user_shift_assignments.unassigned_at), gt(user_shift_assignments.unassigned_at, occurredAt)),
  )).orderBy(desc(user_shift_assignments.assigned_at)).limit(1);
  const [updated] = await db.update(attendance_events).set({
    user_id: input.user_id,
    shift_assignment_id: assignment[0]?.id ?? null,
    action: input.action,
    occurred_at: occurredAt,
    updated_by: req.user!.id,
    updated_at: new Date(),
  }).where(eq(attendance_events.id, id!)).returning();
  if (!updated) return res.status(404).json({ message: "سجل الحضور غير موجود" });
  res.json(updated);
}));

router.delete("/attendance-events/:id", handle(async (req, res) => {
  const id = positiveId(req.params.id, "السجل");
  const existing = await db.select({ id: attendance_events.id, sessionId: attendance_events.session_id })
    .from(attendance_events).where(eq(attendance_events.id, id!)).limit(1);
  if (!existing[0]) return res.status(404).json({ message: "سجل الحضور غير موجود" });
  if (existing[0].sessionId != null) {
    return res.status(409).json({ message: "لا يمكن حذف إجراء مرتبط بجلسة حضور" });
  }
  const [removed] = await db.delete(attendance_events)
    .where(eq(attendance_events.id, id!))
    .returning({ id: attendance_events.id });
  if (!removed) return res.status(404).json({ message: "سجل الحضور غير موجود" });
  res.json({ success: true, id: removed.id });
}));

router.get("/attendance-calendar", handle(async (req, res) => {
  const month = textFilter(req.query.month, 20);
  const range = monthRange(month);
  const userId = positiveId(req.query.user_id, "الموظف");
  const sectionId = textFilter(req.query.section_id, 20);
  const start = `${month}-01`;
  const end = new Date(range.end.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const conditions: SQL[] = [
    eq(users.include_in_attendance, true),
    eq(administrative_requests.type, "leave"),
    eq(administrative_requests.status, "approved"),
    or(
      isNull(administrative_requests.leave_start_date),
      isNull(administrative_requests.leave_end_date),
      and(lt(administrative_requests.leave_start_date, end), gte(administrative_requests.leave_end_date, start)),
    )!,
  ];
  if (userId) conditions.push(eq(administrative_requests.user_id, userId));
  if (sectionId) conditions.push(eq(users.section_id, sectionId));
  const leaves = await db.select({
    user_id: administrative_requests.user_id,
    start: administrative_requests.leave_start_date,
    end: administrative_requests.leave_end_date,
  }).from(administrative_requests).innerJoin(users, eq(administrative_requests.user_id, users.id))
    .where(and(...conditions));
  res.set("Cache-Control", "private, no-store");
  res.json({ leaves });
}));

router.get("/attendance-sessions/open", handle(async (req, res) => {
  await reconcileAttendanceSessions();
  const month = textFilter(req.query.month);
  const userId = positiveId(req.query.user_id, "الموظف");
  const sectionId = textFilter(req.query.section_id, 20);
  const conditions: SQL[] = [eq(users.include_in_attendance, true), isNull(attendance_sessions.check_out_at), lt(attendance_sessions.window_end_at, new Date())];
  if (month) {
    const { end } = monthRange(month);
    conditions.push(
      gte(attendance_sessions.shift_date, `${month}-01`),
      lt(attendance_sessions.shift_date, new Date(end.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10)),
    );
  }
  if (userId) conditions.push(eq(attendance_sessions.user_id, userId));
  if (sectionId) conditions.push(eq(users.section_id, sectionId));
  const sessionQuery = db.select({
    id: attendance_sessions.id,
    user_id: attendance_sessions.user_id,
    shift_date: attendance_sessions.shift_date,
    shift_id: attendance_sessions.shift_id,
    check_in_at: attendance_sessions.check_in_at,
    shift_end_at: attendance_sessions.shift_end_at,
    username: users.username,
    display_name: users.display_name,
    display_name_ar: users.display_name_ar,
  }).from(attendance_sessions).innerJoin(users, eq(attendance_sessions.user_id, users.id))
    .where(and(...conditions)).orderBy(desc(attendance_sessions.shift_start_at));
  const rows = await (month ? sessionQuery : sessionQuery.limit(100));
  const actions = rows.length ? await db.select({
    sessionId: attendance_events.session_id,
    action: attendance_events.action,
  }).from(attendance_events).where(inArray(attendance_events.session_id, rows.map((row) => row.id)))
    .orderBy(desc(attendance_events.id)) : [];
  const latest = new Map<number, string>();
  for (const event of actions) {
    if (event.sessionId != null && !latest.has(event.sessionId)) latest.set(event.sessionId, event.action);
  }
  res.json(rows.map((row) => ({ ...row, last_action: latest.get(row.id) ?? null })));
}));

router.post("/attendance-corrections", requireAnyPermission("manage_attendance", "admin"), handle(async (req, res) => {
  res.json(await correctAttendance(correctionInput.parse(req.body), req.user!.id));
}));

router.post("/attendance-corrections/bulk", requireAnyPermission("manage_attendance", "admin"), handle(async (req, res) => {
  res.json(await correctAttendanceBulk(bulkCorrectionInput.parse(req.body), req.user!.id));
}));

const correctionRequestDecisionInput = z.object({
  status: z.enum(["approved", "rejected"]),
  response: z.string().trim().max(4000).optional(),
  skip_apply: z.boolean().optional(),
}).strict();

router.get("/correction-requests", requireAnyPermission("manage_attendance", "admin"), handle(async (req, res) => {
  const userId = positiveId(req.query.user_id, "الموظف");
  const shiftDate = textFilter(req.query.shift_date, 10);
  const requestId = positiveId(req.query.request_id, "الطلب");
  if (shiftDate) dayRange(shiftDate);
  const conditions: SQL[] = [
    eq(administrative_requests.type, "correction"),
    eq(users.include_in_attendance, true),
  ];
  if (userId) conditions.push(eq(administrative_requests.user_id, userId));
  if (shiftDate) conditions.push(eq(administrative_requests.correction_date, shiftDate));
  if (requestId) conditions.push(eq(administrative_requests.id, requestId));
  const rows = await db
    .select({
      id: administrative_requests.id,
      user_id: administrative_requests.user_id,
      title: administrative_requests.title,
      details: administrative_requests.details,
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
    .where(and(...conditions))
    .orderBy(desc(administrative_requests.created_at), desc(administrative_requests.id))
    .limit(20);
  res.json(rows);
}));

router.patch("/correction-requests/:id", requireAnyPermission("manage_attendance", "admin"), handle(async (req, res) => {
  const id = positiveId(req.params.id, "الطلب");
  if (!id) throw Object.assign(new Error("معرّف الطلب غير صالح"), { status: 400 });
  const input = correctionRequestDecisionInput.parse(req.body);
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(administrative_requests)
      .where(and(
        eq(administrative_requests.id, id),
        eq(administrative_requests.type, "correction"),
      ))
      .limit(1)
      .for("update");
    if (!existing) throw Object.assign(new Error("طلب التصحيح غير موجود"), { status: 404 });
    if (input.status === "approved" && existing.status !== "approved" && !input.skip_apply) {
      await applyCorrectionRequestInTransaction(tx, existing, req.user!.id, input.response);
    }
    const [row] = await tx
      .update(administrative_requests)
      .set({
        status: input.status,
        response: input.response || null,
        responded_at: new Date(),
      })
      .where(eq(administrative_requests.id, id))
      .returning({
        id: administrative_requests.id,
        user_id: administrative_requests.user_id,
        status: administrative_requests.status,
        response: administrative_requests.response,
        responded_at: administrative_requests.responded_at,
        correction_date: administrative_requests.correction_date,
        correction_action: administrative_requests.correction_action,
        correction_time: administrative_requests.correction_time,
        correction_session_id: administrative_requests.correction_session_id,
      });
    if (existing.correction_date && existing.correction_action && existing.correction_time) {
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

router.get("/attendance-corrections", handle(async (req, res) => {
  const userId = positiveId(req.query.user_id, "الموظف");
  const shiftDate = textFilter(req.query.shift_date, 10);
  if (shiftDate) dayRange(shiftDate);
  const limitRaw = Number(req.query.limit ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
  const conditions: SQL[] = [
    sql`EXISTS (SELECT 1 FROM users subject_u WHERE subject_u.id = ${attendance_correction_logs.user_id} AND subject_u.include_in_attendance = true)`,
  ];
  if (userId) conditions.push(eq(attendance_correction_logs.user_id, userId));
  if (shiftDate) conditions.push(eq(attendance_correction_logs.shift_date, shiftDate));
  const rows = await db.select({
    id: attendance_correction_logs.id,
    user_id: attendance_correction_logs.user_id,
    session_id: attendance_correction_logs.session_id,
    shift_date: attendance_correction_logs.shift_date,
    actor_id: attendance_correction_logs.actor_id,
    actor_username: users.username,
    actor_name_ar: users.display_name_ar,
    actor_name_en: users.display_name,
    reason: attendance_correction_logs.reason,
    original_events: attendance_correction_logs.original_events,
    corrected_events: attendance_correction_logs.corrected_events,
    source: attendance_correction_logs.source,
    created_at: attendance_correction_logs.created_at,
  }).from(attendance_correction_logs)
    .leftJoin(users, eq(attendance_correction_logs.actor_id, users.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(attendance_correction_logs.created_at), desc(attendance_correction_logs.id))
    .limit(limit);
  res.set("Cache-Control", "private, no-store");
  res.json(rows);
}));

router.post("/attendance-sessions/:id/checkout", handle(async (req, res) => {
  const id = positiveId(req.params.id, "الجلسة");
  const input = checkoutInput.parse(req.body);
  const occurredAt = new Date(input.occurred_at);
  const breakEndAt = input.break_end_at ? new Date(input.break_end_at) : null;
  const created = await db.transaction(async (tx) => {
    const sessionLookup = await tx.select({
      id: attendance_sessions.id,
      userId: attendance_sessions.user_id,
      assignmentId: attendance_sessions.shift_assignment_id,
      checkInAt: attendance_sessions.check_in_at,
      checkOutAt: attendance_sessions.check_out_at,
      shiftStartAt: attendance_sessions.shift_start_at,
      windowEndAt: attendance_sessions.window_end_at,
      policy: attendance_sessions.policy_snapshot,
    }).from(attendance_sessions).where(eq(attendance_sessions.id, id!)).limit(1);
    const session = sessionLookup[0];
    if (!session) return { error: { status: 404, message: "جلسة الحضور غير موجودة" } };
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${session.userId})`);
    const locked = await tx.select({
      id: attendance_sessions.id,
      userId: attendance_sessions.user_id,
      assignmentId: attendance_sessions.shift_assignment_id,
      checkInAt: attendance_sessions.check_in_at,
      checkOutAt: attendance_sessions.check_out_at,
      shiftStartAt: attendance_sessions.shift_start_at,
      windowEndAt: attendance_sessions.window_end_at,
      policy: attendance_sessions.policy_snapshot,
    }).from(attendance_sessions).where(eq(attendance_sessions.id, id!)).limit(1);
    const current = locked[0];
    if (!current) return { error: { status: 404, message: "جلسة الحضور غير موجودة" } };
    if (current.checkOutAt) return { error: { status: 409, message: "تم تسجيل الانصراف لهذه الجلسة مسبقًا" } };
    if (occurredAt > new Date()) return { error: { status: 409, message: "لا يمكن تسجيل انصراف بتاريخ مستقبلي" } };
    if (occurredAt <= current.checkInAt) return { error: { status: 409, message: "يجب أن يكون وقت الانصراف بعد تسجيل الحضور" } };
    if (occurredAt > current.windowEndAt) {
      return { error: { status: 409, message: "وقت الانصراف يتجاوز الحد الأقصى للجلسة" } };
    }
    const latestRows = await tx.select({
      id: attendance_events.id,
      action: attendance_events.action,
      occurredAt: attendance_events.occurred_at,
    }).from(attendance_events).where(and(
      eq(attendance_events.session_id, current.id),
      eq(attendance_events.user_id, current.userId),
    )).orderBy(desc(attendance_events.id)).limit(1);
    const latest = latestRows[0];
    if (!latest) return { error: { status: 409, message: "لا يوجد إجراء دخول مرتبط بالجلسة للتحقق من حالتها" } };
    if (latest && occurredAt <= latest.occurredAt) {
      return { error: { status: 409, message: "يجب أن يكون وقت الانصراف بعد آخر إجراء في الجلسة" } };
    }
    if (latest.occurredAt < current.checkInAt) {
      return { error: { status: 409, message: "آخر إجراء في الجلسة يسبق تسجيل الحضور" } };
    }
    if (latest.action !== "check_in" && latest.action !== "break_end" && latest.action !== "break_start") {
      return { error: { status: 409, message: "حالة الجلسة لا تسمح بتسجيل الانصراف" } };
    }
    const originalEvents = await tx.select({ id: attendance_events.id, action: attendance_events.action,
      at: attendance_events.occurred_at }).from(attendance_events)
      .where(eq(attendance_events.session_id, current.id));
    const movements = [
      ...originalEvents,
      ...(latest.action === "break_start" ? [{ action: "break_end", at: breakEndAt! }] : []),
      { action: "check_out", at: occurredAt },
    ];
    const calculation = current.policy ? calculateAttendanceSession(movements, new Date(), current.policy)
      : calculateLegacyAttendanceSession(movements, new Date(), 0);
    if (calculation.state !== "completed")
      return { error: { status: 409, message: "حركات الجلسة غير صالحة؛ استخدم التصحيح الكامل" } };
    if (latest.action === "break_start") {
      if (!breakEndAt || breakEndAt <= latest.occurredAt || breakEndAt >= occurredAt) {
        return { error: { status: 409, message: "أدخل وقت نهاية الاستراحة بعد بدايتها وقبل الانصراف" } };
      }
    }
    if (latest.action !== "break_start" && breakEndAt) {
      return { error: { status: 409, message: "لا توجد استراحة مفتوحة لهذه الجلسة" } };
    }
    const nextSession = await tx.select({ checkInAt: attendance_sessions.check_in_at })
      .from(attendance_sessions).where(and(
        eq(attendance_sessions.user_id, current.userId),
        gt(attendance_sessions.shift_start_at, current.shiftStartAt),
      )).orderBy(attendance_sessions.shift_start_at).limit(1);
    if (nextSession[0] && occurredAt >= nextSession[0].checkInAt) {
      return { error: { status: 409, message: "وقت الانصراف يتداخل مع وردية لاحقة" } };
    }
    if (latest.action === "break_start") {
      await tx.insert(attendance_events).values({
        user_id: current.userId,
        shift_assignment_id: current.assignmentId,
        session_id: current.id,
        action: "break_end",
        occurred_at: breakEndAt!,
        latitude: "0",
        longitude: "0",
        accuracy: "0",
        source: "manual",
        created_by: req.user!.id,
        updated_by: req.user!.id,
      });
    }
    const [event] = await tx.insert(attendance_events).values({
      user_id: current.userId,
      shift_assignment_id: current.assignmentId,
      session_id: current.id,
      action: "check_out",
      occurred_at: occurredAt,
      latitude: "0",
      longitude: "0",
      accuracy: "0",
      source: "manual",
      created_by: req.user!.id,
      updated_by: req.user!.id,
    }).returning();
    await tx.update(attendance_sessions).set({ check_out_at: occurredAt, session_status: "completed", closed_at: new Date() }).where(and(
      eq(attendance_sessions.id, current.id),
      isNull(attendance_sessions.check_out_at),
    ));
    return { event };
  });
  if (created.error) return res.status(created.error.status).json({ message: created.error.message });
  const { event } = created;
  emitWebhookEvent("attendance.checked_out",
    { user_id: event!.user_id, session_id: event!.session_id, occurred_at: event!.occurred_at, source: "manual" });
  res.status(201).json(created.event);
}));

function addCalendarDays(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

async function loadDailyAttendanceScope(options: {
  from: string;
  to: string;
  userId: number | null;
  sectionId: string;
  now?: Date;
}) {
  const { from, to, userId, sectionId } = options;
  const now = options.now ?? new Date();
  await reconcileAttendanceSessions();

  const rangeStart = dayRange(from).start;
  const rangeEnd = dayRange(to).end;
  if (rangeEnd <= rangeStart || +rangeEnd - +rangeStart > 366 * 86_400_000) {
    throw Object.assign(new Error("اختر فترة حضور صحيحة لا تتجاوز 366 يومًا"), { status: 400 });
  }

  const userConditions: SQL[] = [
    eq(users.status, "active"),
    eq(users.include_in_attendance, true),
    eq(users.is_system_user, false),
  ];
  if (userId) userConditions.push(eq(users.id, userId));
  if (sectionId) userConditions.push(eq(users.section_id, sectionId));

  const sessionFrom = addCalendarDays(from, -2);
  const sessionTo = addCalendarDays(to, 2);

  const [employeeRows, shiftRows, sessionRows, assignmentRows, leaves, exceptions, correctionRows, effectiveDate, policy, approvedHolidays] = await Promise.all([
    db.select({
      id: users.id,
      username: users.username,
      displayName: users.display_name,
      displayNameAr: users.display_name_ar,
      sectionId: users.section_id,
      sectionName: sql<string | null>`COALESCE(${sections.name_ar}, ${sections.name})`,
      serviceStart: users.service_start_date,
      createdAt: users.created_at,
    }).from(users)
      .leftJoin(sections, eq(users.section_id, sections.id))
      .where(and(...userConditions))
      .orderBy(users.display_name_ar, users.display_name, users.username),
    db.select({
      id: shift_definitions.id,
      nameAr: shift_definitions.name_ar,
      nameEn: shift_definitions.name_en,
      startTime: shift_definitions.start_time,
      endTime: shift_definitions.end_time,
      expectedCheckoutTime: shift_definitions.expected_checkout_time,
      cutoffTime: shift_definitions.cutoff_time,
      earlyCheckinMinutes: shift_definitions.early_checkin_minutes,
      lateCheckoutMinutes: shift_definitions.late_checkout_minutes,
      breakMinutes: shift_definitions.break_minutes,
    }).from(shift_definitions),
    db.select({
      id: attendance_sessions.id,
      userId: attendance_sessions.user_id,
      shiftId: attendance_sessions.shift_id,
      shiftDate: attendance_sessions.shift_date,
      shiftStartAt: attendance_sessions.shift_start_at,
      shiftEndAt: attendance_sessions.shift_end_at,
      windowEndAt: attendance_sessions.window_end_at,
      expectedMinutes: attendance_sessions.expected_minutes,
      checkInAt: attendance_sessions.check_in_at,
      checkOutAt: attendance_sessions.check_out_at,
      policy: attendance_sessions.policy_snapshot,
      sessionStatus: attendance_sessions.session_status,
    }).from(attendance_sessions)
      .innerJoin(users, eq(attendance_sessions.user_id, users.id))
      .where(and(
        ...userConditions,
        gte(attendance_sessions.shift_date, sessionFrom),
        lte(attendance_sessions.shift_date, sessionTo),
      )),
    db.select({
      id: user_shift_assignments.id,
      userId: user_shift_assignments.user_id,
      shiftId: user_shift_assignments.shift_id,
      effectiveDate: user_shift_assignments.effective_date,
      assignedAt: user_shift_assignments.assigned_at,
      unassignedAt: user_shift_assignments.unassigned_at,
    }).from(user_shift_assignments)
      .innerJoin(users, eq(user_shift_assignments.user_id, users.id))
      .where(and(
        ...userConditions,
        or(
          lte(user_shift_assignments.effective_date, to),
          and(isNull(user_shift_assignments.effective_date), lt(user_shift_assignments.assigned_at, rangeEnd)),
        ),
        or(isNull(user_shift_assignments.unassigned_at), gt(user_shift_assignments.unassigned_at, rangeStart)),
      )),
    db.select({
      userId: administrative_requests.user_id,
      start: administrative_requests.leave_start_date,
      end: administrative_requests.leave_end_date,
    }).from(administrative_requests)
      .where(and(
        eq(administrative_requests.type, "leave"),
        eq(administrative_requests.status, "approved"),
        or(
          isNull(administrative_requests.leave_start_date),
          isNull(administrative_requests.leave_end_date),
          and(lte(administrative_requests.leave_start_date, to), gte(administrative_requests.leave_end_date, from)),
        ),
      )),
    db.select({
      userId: attendance_day_exceptions.user_id,
      accountingDate: attendance_day_exceptions.accounting_date,
    }).from(attendance_day_exceptions)
      .where(and(
        gte(attendance_day_exceptions.accounting_date, from),
        lte(attendance_day_exceptions.accounting_date, to),
      )),
    db.select({
      userId: attendance_correction_logs.user_id,
      shiftDate: attendance_correction_logs.shift_date,
      count: sql<number>`count(*)::int`,
    }).from(attendance_correction_logs)
      .where(and(
        gte(attendance_correction_logs.shift_date, from),
        lte(attendance_correction_logs.shift_date, to),
      ))
      .groupBy(attendance_correction_logs.user_id, attendance_correction_logs.shift_date),
    readAttendanceEffectiveDate(),
    readAttendancePolicy(),
    readApprovedOfficialHolidays(),
  ]);

  const eventRows = await db.select({
    id: attendance_events.id,
    userId: attendance_events.user_id,
    assignmentId: attendance_events.shift_assignment_id,
    sessionId: attendance_events.session_id,
    action: attendance_events.action,
    occurredAt: attendance_events.occurred_at,
    updatedAt: attendance_events.updated_at,
    source: attendance_events.source,
    siteId: attendance_events.site_id,
    siteName: attendance_events.site_name,
    siteDistanceMeters: attendance_events.site_distance_meters,
  }).from(attendance_events)
    .innerJoin(users, eq(attendance_events.user_id, users.id))
    .where(and(
      ...userConditions,
      or(
        and(
          gte(attendance_events.occurred_at, new Date(rangeStart.getTime() - 48 * 60 * 60 * 1000)),
          lt(attendance_events.occurred_at, new Date(rangeEnd.getTime() + 48 * 60 * 60 * 1000)),
        ),
        sessionRows.length ? inArray(attendance_events.session_id, sessionRows.map((session) => session.id)) : sql`false`,
      ),
    ))
    .orderBy(attendance_events.occurred_at, attendance_events.id);

  const restDayIndex = (WEEKLY_REST_DAYS as readonly string[]).indexOf(policy.weeklyRestDay);
  const weeklyRestDay = restDayIndex < 0 ? 5 : restDayIndex;

  const dailyRows = computeDailyAttendanceRange({
    from,
    to,
    employees: employeeRows,
    shifts: shiftRows,
    assignments: assignmentRows,
    sessions: sessionRows,
    events: eventRows,
    leaves,
    exceptions,
    correctionCounts: correctionRows,
    now,
    effectiveDate,
    weeklyRestDay,
    scheduledAttendance: Boolean(policy.scheduledAttendance),
    officialHolidays: approvedHolidays.holidays,
  });

  return { employees: employeeRows, dailyRows, policy };
}

router.get("/daily-attendance", handle(async (req, res) => {
  const today = attendanceDay(new Date());
  const fromParam = textFilter(req.query.from, 10);
  const toParam = textFilter(req.query.to, 10);
  const dateParam = textFilter(req.query.date, 10) || today;
  const from = fromParam || dateParam;
  const to = toParam || (fromParam ? fromParam : dateParam);
  dayRange(from);
  dayRange(to);

  const userId = positiveId(req.query.user_id, "الموظف");
  const sectionId = textFilter(req.query.section_id, 20);
  const shiftId = textFilter(req.query.shift_id, 80);
  const status = textFilter(req.query.status, 32);
  const siteId = textFilter(req.query.site_id, 80);
  const search = textFilter(req.query.search, 120);

  const { dailyRows } = await loadDailyAttendanceScope({ from, to, userId, sectionId });
  const preStatusRows = filterDailyAttendanceRows(dailyRows, { search, shiftId, siteId });
  const counts = summarizeDailyCounts(preStatusRows);
  const rows = status ? filterDailyAttendanceRows(preStatusRows, { status }) : preStatusRows;

  res.set("Cache-Control", "private, no-store");
  res.json({ date: from === to ? from : null, from, to, counts, rows });
}));

router.get("/attendance-summary", handle(async (req, res) => {
  const month = textFilter(req.query.month, 7) || attendanceDay(new Date()).slice(0, 7);
  const fromParam = textFilter(req.query.from, 12);
  const toParam = textFilter(req.query.to, 12);
  let from: string;
  let to: string;
  if (fromParam || toParam) {
    from = fromParam || toParam;
    to = toParam || fromParam;
    dayRange(from);
    dayRange(to);
  } else {
    const range = monthRange(month);
    from = attendanceDay(range.start);
    to = attendanceDay(new Date(range.end.getTime() - 1));
  }

  const userId = positiveId(req.query.user_id, "الموظف");
  const sectionId = textFilter(req.query.section_id, 20);
  const shiftId = textFilter(req.query.shift_id, 80);
  const siteId = textFilter(req.query.site_id, 80);
  const search = textFilter(req.query.search, 120);

  const { employees, dailyRows } = await loadDailyAttendanceScope({ from, to, userId, sectionId });
  const filteredRows = filterDailyAttendanceRows(dailyRows, { search, shiftId, siteId });
  let matchingEmployees = employees;
  if (search) {
    const term = search.toLowerCase();
    matchingEmployees = matchingEmployees.filter((employee) => {
      const haystack = `${employee.displayNameAr ?? ""} ${employee.displayName ?? ""} ${employee.username ?? ""} ${employee.sectionName ?? ""}`.toLowerCase();
      return haystack.includes(term);
    });
  }
  if (shiftId || siteId) {
    const allowedUserIds = new Set(filteredRows.map((row) => row.userId));
    matchingEmployees = matchingEmployees.filter((employee) => allowedUserIds.has(employee.id));
  }

  const rows = aggregatePeriodSummary(matchingEmployees, filteredRows);
  res.set("Cache-Control", "private, no-store");
  res.json({ month, from, to, rows });
}));

router.get("/violations", handle(async (req, res) => {
  const userId = positiveId(req.query.user_id, "الموظف");
  const sectionId = textFilter(req.query.section_id, 20);
  const conditions: SQL[] = [eq(users.include_in_attendance, true)];
  if (userId) conditions.push(eq(user_violations.user_id, userId));
  if (sectionId) conditions.push(eq(users.section_id, sectionId));
  const rows = await db.select({
    id: user_violations.id,
    user_id: user_violations.user_id,
    username: users.username,
    display_name: users.display_name,
    display_name_ar: users.display_name_ar,
    section_id: users.section_id,
    section_name: sql<string | null>`COALESCE(${sections.name_ar}, ${sections.name})`,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  }).from(user_violations)
    .innerJoin(users, eq(user_violations.user_id, users.id))
    .leftJoin(sections, eq(users.section_id, sections.id))
    .where(and(...conditions))
    .orderBy(desc(user_violations.created_at), desc(user_violations.id));
  res.json(rows);
}));

router.post("/violations", handle(async (req, res) => {
  const input = violationInput.parse(req.body);
  const employee = await db.select({ id: users.id }).from(users).where(and(
    eq(users.id, input.user_id),
    eq(users.include_in_attendance, true),
  )).limit(1);
  if (!employee[0]) return res.status(404).json({ message: "الموظف غير موجود أو غير مشمول بالحضور" });
  const [created] = await db.insert(user_violations).values(input).returning();
  res.status(201).json(created);
}));

router.post("/shifts", handle(async (req, res) => {
  const input = shiftInput.parse(req.body);
  const created = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ATTENDANCE_SETTINGS_LOCK})`);
    const [row] = await tx.insert(shift_definitions).values({
      ...input,
      name_en: input.name_en || null,
      allowed_site_ids: null,
      cutoff_time: input.cutoff_time || null,
      expected_checkout_time: input.expected_checkout_time || null,
      overtime_max_minutes: input.overtime_max_minutes ?? null,
      overtime_multiplier: input.overtime_multiplier == null ? null : input.overtime_multiplier.toFixed(2),
      geofence_enabled: false,
      geofence_center_lat: null,
      geofence_center_lng: null,
      geofence_radius_meters: 300,
    }).returning();
    return row;
  });
  res.status(201).json(created);
}));

router.put("/shifts/:id", handle(async (req, res) => {
  const id = String(req.params.id);
  const { id: _bodyId, assigned_users: _assignedUsers, created_at: _createdAt, updated_at: _updatedAt, ...editable } = req.body ?? {};
  const input = shiftUpdateInput.parse(editable);
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ATTENDANCE_SETTINGS_LOCK})`);
    const assignedUsers = await tx.select({ userId: user_shift_assignments.user_id }).from(user_shift_assignments)
      .where(and(eq(user_shift_assignments.shift_id, id), isNull(user_shift_assignments.unassigned_at)))
      .orderBy(user_shift_assignments.user_id);
    for (const assigned of assignedUsers) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${assigned.userId})`);
    }
    const openSessions = await tx.select({ id: attendance_sessions.id }).from(attendance_sessions).where(and(
      eq(attendance_sessions.shift_id, id),
      isNull(attendance_sessions.check_out_at),
      gt(attendance_sessions.window_end_at, new Date()),
    )).limit(1);
    if (openSessions[0]) return { conflict: true as const };
    const [updated] = await tx.update(shift_definitions).set({
      ...input,
      name_en: input.name_en || null,
      allowed_site_ids: null,
      cutoff_time: input.cutoff_time || null,
      expected_checkout_time: input.expected_checkout_time || null,
      overtime_max_minutes: input.overtime_max_minutes ?? null,
      overtime_multiplier: input.overtime_multiplier == null ? null : input.overtime_multiplier.toFixed(2),
      geofence_enabled: false,
      geofence_center_lat: null,
      geofence_center_lng: null,
      geofence_radius_meters: 300,
      updated_at: new Date(),
    }).where(eq(shift_definitions.id, id)).returning();
    return { updated };
  });
  if ("conflict" in result) return res.status(409).json({ message: "لا يمكن تعديل الوردية مع وجود جلسة حضور غير مكتملة مرتبطة بها" });
  const updated = result.updated;
  if (!updated) return res.status(404).json({ message: "الوردية غير موجودة" });
  res.json(updated);
}));

router.patch("/shifts/:id/active", handle(async (req, res) => {
  const id = String(req.params.id);
  const { is_active } = z.object({ is_active: z.boolean() }).strict().parse(req.body);
  const [updated] = await db.update(shift_definitions)
    .set({ is_active, updated_at: new Date() })
    .where(eq(shift_definitions.id, id))
    .returning();
  if (!updated) return res.status(404).json({ message: "الوردية غير موجودة" });
  res.json(updated);
}));

router.delete("/shifts/:id", handle(async (req, res) => {
  const id = String(req.params.id);
  const openSessions = await db.select({ id: attendance_sessions.id }).from(attendance_sessions).where(and(
    eq(attendance_sessions.shift_id, id),
    isNull(attendance_sessions.check_out_at),
    gt(attendance_sessions.window_end_at, new Date()),
  )).limit(1);
  if (openSessions[0]) return res.status(409).json({ message: "لا يمكن حذف الوردية مع وجود جلسة حضور غير مكتملة مرتبطة بها" });
  const active = await db.select({ id: user_shift_assignments.id }).from(user_shift_assignments)
    .where(and(eq(user_shift_assignments.shift_id, id), isNull(user_shift_assignments.unassigned_at))).limit(1);
  if (active[0]) return res.status(409).json({ message: "انقل المستخدمين من الوردية قبل حذفها" });
  const [removed] = await db.delete(shift_definitions).where(eq(shift_definitions.id, id)).returning({ id: shift_definitions.id });
  if (!removed) return res.status(404).json({ message: "الوردية غير موجودة" });
  res.json({ success: true, id: removed.id });
}));

router.post("/assignments", handle(async (req, res) => {
  const input = assignmentsInput.parse(req.body);
  if (input.effective_date && !isCalendarDate(input.effective_date)) {
    return res.status(400).json({ message: "تاريخ السريان غير صالح" });
  }
  const now = new Date();
  const today = attendanceDay(now);
  const effectiveDateStr = input.effective_date ?? today;
  const effectiveAt = !input.effective_date || input.effective_date === today
    ? now
    : new Date(`${input.effective_date}T00:00:00+03:00`);

  const userIds = Array.from(new Set(input.user_ids)).sort((a, b) => a - b);
  const validUsers = await db.select({ id: users.id }).from(users).where(and(
    inArray(users.id, userIds),
    eq(users.status, "active"),
    eq(users.include_in_attendance, true),
  ));
  if (validUsers.length !== userIds.length) return res.status(400).json({ message: "تتضمن القائمة مستخدمًا غير نشط أو غير مخصص للحضور" });
  if (input.shift_id) {
    const shift = await db.select({ id: shift_definitions.id }).from(shift_definitions)
      .where(and(eq(shift_definitions.id, input.shift_id), eq(shift_definitions.is_active, true))).limit(1);
    if (!shift[0]) return res.status(404).json({ message: "الوردية المحددة غير موجودة أو غير نشطة" });
  }

  const changed = await db.transaction(async (tx) => {
    let count = 0;
    for (const userId of userIds) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${userId})`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${29831}, ${userId})`);
      const current = await tx.select({
        id: user_shift_assignments.id,
        shift_id: user_shift_assignments.shift_id,
        effective_date: user_shift_assignments.effective_date,
        assigned_at: user_shift_assignments.assigned_at,
      })
        .from(user_shift_assignments)
        .where(and(eq(user_shift_assignments.user_id, userId), isNull(user_shift_assignments.unassigned_at)))
        .limit(1);
      if (current[0]?.shift_id === input.shift_id && (current[0]?.effective_date ?? today) === effectiveDateStr) continue;
      if (effectiveAt <= now) {
        const openSession = await tx.select({ id: attendance_sessions.id }).from(attendance_sessions).where(and(
          eq(attendance_sessions.user_id, userId),
          isNull(attendance_sessions.check_out_at),
          gt(attendance_sessions.window_end_at, now),
        )).limit(1);
        if (openSession[0]) {
          throw Object.assign(new Error("لا يمكن تغيير الوردية أثناء وجود جلسة حضور غير مكتملة؛ حاول بعد إغلاق الجلسة"), { status: 409 });
        }
      }
      if (current[0]) {
        const closeAt = effectiveAt > current[0].assigned_at ? effectiveAt : now;
        await tx.update(user_shift_assignments).set({ unassigned_at: closeAt })
          .where(eq(user_shift_assignments.id, current[0].id));
      }
      if (input.shift_id) {
        await tx.insert(user_shift_assignments).values({
          user_id: userId,
          shift_id: input.shift_id,
          effective_date: effectiveDateStr,
          assigned_at: effectiveAt,
          assigned_by: req.user!.id,
        });
      }
      count += 1;
    }
    return count;
  });
  res.json({ success: true, changed, effective_date: effectiveDateStr });
}));

export default router;
