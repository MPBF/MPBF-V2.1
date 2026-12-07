import { createHash } from "node:crypto";
import { z } from "zod";
import { ATTENDANCE_KINDS, type AttendanceNotificationKind, type AttendanceReason } from "../../shared/attendance-notifications";
import { audit, httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { normalizeWhatsAppPhone } from "../integrations/security";
import { previewMessage, readSettings } from "./service";
import { hasAppSecret } from "./app-secret";
import { hasVerifyToken } from "./verify-token";
import { attendanceOccurrenceKey, callAttendanceAuthority, type AttendanceAuthorityCall } from "./attendance-authority";

export const attendanceSettingsInput = z.object({
  enabled: z.boolean(), confirmations: z.boolean(), reminders: z.boolean(),
  start_minutes: z.number().int().min(1).max(240), end_minutes: z.number().int().min(1).max(240),
  check_in_template: z.number().int().positive().nullable(), check_out_template: z.number().int().positive().nullable(),
  start_template: z.number().int().positive().nullable(), end_template: z.number().int().positive().nullable(),
}).strict();
export async function readAttendanceSettings(db: Queryable, lock = false) {
  let result: Awaited<ReturnType<Queryable["query"]>>;
  try {
    result = await db.query(`SELECT * FROM notification_attendance_settings WHERE id=1${lock ? " FOR UPDATE" : ""}`);
  } catch (error) {
    // Only undefined table/column errors indicate missing schema. Never repair
    // it during a read or expose database driver details to the caller.
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P01" || code === "42703") {
      throw httpError(503,
        "مخطط إعدادات إشعارات الحضور غير مكتمل؛ على مسؤول مخول التحقق من قاعدة البيانات المستهدفة ومراجعة الترحيل المعتمد قبل تطبيقه. لم تتغير حالة أتمتة الحضور",
        "Attendance notification settings schema is incomplete; an authorized administrator must verify the target database and review the approved migration before applying it. Attendance automation state is unchanged");
    }
    throw error;
  }
  const { rows } = result;
  if (!rows[0]) throw httpError(503,
    "صف تهيئة إعدادات إشعارات الحضور مفقود؛ على مسؤول مخول التحقق من قاعدة البيانات المستهدفة ومراجعة خطة تهيئة بيانات معتمدة. لا يُنشأ الصف تلقائيًا ولم تتغير حالة أتمتة الحضور",
    "Attendance notification settings initialization row is missing; an authorized administrator must verify the target database and review an approved data-initialization plan. The row is not created automatically and attendance automation state is unchanged");
  return rows[0];
}
export async function saveAttendanceSettings(db: Database, actor: number, raw: unknown) {
  const input = attendanceSettingsInput.parse(raw);
  return transaction(db, async tx => {
    // Same lock order as dispatch: channel settings, then automation settings.
    const channel = await readSettings(tx, true);
    await readAttendanceSettings(tx, true);
    for (const kind of ATTENDANCE_KINDS) {
      const required = input.enabled && (["check_in", "check_out"].includes(kind) ? input.confirmations : input.reminders);
      const id = input[`${kind}_template`];
      if (!id && !required) continue;
      const { rows } = await tx.query("SELECT * FROM notification_templates WHERE id=$1 FOR SHARE", [id]);
      if (!rows[0] || rows[0].status !== "APPROVED" || !rows[0].supported || rows[0].category !== "UTILITY" || rows[0].parameter_count !== 3)
        throw httpError(400, "اختر لكل رسالة قالب خدمة معتمدًا بثلاثة متغيرات: الاسم، تاريخ الوردية، الوقت", "Select an approved utility template with three parameters: name, shift date, time");
    }
    if (input.enabled && (!channel.enabled || !hasAppSecret(channel) || !hasVerifyToken(channel) || !channel.waba_id || !channel.phone_number_id))
      throw httpError(409, "أكمل تفعيل قناة واتساب أولًا", "Enable and configure WhatsApp first");
    if (input.enabled && !input.confirmations && !input.reminders)
      throw httpError(400, "اختر نوع رسالة واحدًا على الأقل", "Select at least one message type");
    const { rows } = await tx.query(`UPDATE notification_attendance_settings SET enabled=$1,confirmations=$2,reminders=$3,
      start_minutes=$4,end_minutes=$5,check_in_template=$6,check_out_template=$7,start_template=$8,end_template=$9,
      updated_by=$10,activated_at=CASE WHEN $1 THEN clock_timestamp() ELSE NULL END,revision=revision+1 WHERE id=1 RETURNING *`,
    [input.enabled,input.confirmations,input.reminders,input.start_minutes,input.end_minutes,input.check_in_template,
      input.check_out_template,input.start_template,input.end_template,actor]);
    await audit(tx, actor, "whatsapp.attendance_settings_updated", input.enabled ? "attendance:enabled" : "attendance:disabled");
    return rows[0];
  });
}
export type AttendanceCandidate = {
  user_id: number; assignment_id: number; shift_date: string;
  start_at: string; end_at: string; kind: AttendanceNotificationKind; event_at: string;
  daily_session?: boolean;
};
export function attendanceBatchId(c: AttendanceCandidate) {
  // Deliberately independent of settings revision: reactivation never duplicates an occurrence.
  const hex = createHash("sha256").update(JSON.stringify(c.daily_session
    ? ["daily",c.user_id,c.shift_date,c.kind] : [c.user_id,c.assignment_id,c.start_at,c.kind])).digest("hex");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
export function shiftBounds(day: string, start: string, end: string) {
  const startAt = new Date(`${day}T${start}:00+03:00`);
  const endAt = new Date(`${day}T${end}:00+03:00`);
  if (endAt <= startAt) endAt.setUTCDate(endAt.getUTCDate() + 1);
  return { start_at: startAt.toISOString(), end_at: endAt.toISOString() };
}
export function reminderDue(c: AttendanceCandidate, settings: any, now: Date) {
  const target = new Date(c.kind === "start" ? c.start_at : c.end_at).getTime();
  const due = target - settings[`${c.kind}_minutes`] * 60000;
  // No stale catch-up reminders after downtime or after the shift boundary.
  return due >= new Date(settings.activated_at).getTime()
    && now.getTime() >= due && now.getTime() < Math.min(due + 120000, target);
}
export async function attendanceEligible(db: Queryable, c: AttendanceCandidate, settings: any, now: Date, dispatch = false) {
  if (!settings.enabled || !(["start","end"].includes(c.kind) ? settings.reminders : settings.confirmations)) return false;
  return (await attendanceEligibilityReasons(db,c,settings,now,dispatch)).length === 0;
}
/** Shared by scheduling, dispatch and the read-only readiness report. */
export async function attendanceEligibilityReasons(db: Queryable, c: AttendanceCandidate, settings: any, now: Date, dispatch = false): Promise<AttendanceReason[]> {
  const assignments = await readAttendanceEligibilityAssignments(db,[c],now);
  const { rows: sessions } = c.daily_session
    ? await db.query(`SELECT check_in_at,check_out_at FROM attendance_sessions
      WHERE user_id=$1 AND id=$2 AND check_in_at=$3 AND policy_snapshot IS NOT NULL`,
      [c.user_id,-c.assignment_id,c.start_at])
    : await db.query(`SELECT check_in_at,check_out_at FROM attendance_sessions
      WHERE user_id=$1 AND shift_assignment_id=$2 AND shift_start_at=$3`, [c.user_id,c.assignment_id,c.start_at]);
  return evaluateAttendanceEligibility(c,settings,now,assignments.get(0),sessions[0],dispatch);
}
type EligibilityAssignment = { start_time: string; end_time: string; on_leave: boolean };
type EligibilitySession = { check_in_at: string | Date | null; check_out_at: string | Date | null };

/** One read for all occurrences; keep the SQL eligibility gates shared with dispatch. */
export async function readAttendanceEligibilityAssignments(db: Queryable, candidates: AttendanceCandidate[], now: Date) {
  const result = new Map<number, EligibilityAssignment>();
  if (!candidates.length) return result;
  const daily = candidates.map((candidate, ordinal) => ({ ...candidate, ordinal })).filter(c => c.daily_session);
  if (daily.length) {
    const { rows } = await db.query(`SELECT c.ordinal, false AS on_leave, '' AS start_time, '' AS end_time
      FROM jsonb_to_recordset($1::jsonb) AS c(ordinal int,assignment_id int,user_id int,start_at timestamptz,kind text)
      JOIN attendance_sessions s ON s.id=-c.assignment_id AND s.user_id=c.user_id AND s.check_in_at=c.start_at
      JOIN users u ON u.id=s.user_id WHERE s.policy_snapshot IS NOT NULL AND u.status='active'
      AND u.include_in_attendance AND NOT u.is_system_user AND c.kind IN ('check_in','check_out')`,
    [JSON.stringify(daily)]);
    for (const row of rows) result.set(row.ordinal, row);
  }
  if (daily.length === candidates.length) return result;
  const { rows } = await db.query(`SELECT c.ordinal,a.id,d.start_time,d.end_time,
    EXISTS(SELECT 1 FROM administrative_requests l WHERE l.user_id=a.user_id AND l.type='leave'
      AND l.status='approved' AND l.leave_start_date <= c.shift_date::date AND l.leave_end_date >= c.shift_date::date) AS on_leave
    FROM jsonb_to_recordset($1::jsonb) AS c(ordinal int,assignment_id int,user_id int,start_at timestamptz,shift_date text,kind text)
    JOIN user_shift_assignments a ON a.id=c.assignment_id AND a.user_id=c.user_id
    JOIN shift_definitions d ON d.id=a.shift_id JOIN users u ON u.id=a.user_id
    WHERE u.status='active' AND d.is_active
      AND NOT (c.kind IN ('start','end') AND EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='attendance_sessions' AND column_name='policy_snapshot'))
      AND a.assigned_at <= c.start_at AND (a.unassigned_at IS NULL OR a.unassigned_at > GREATEST(c.start_at,$2::timestamptz))`,
  [JSON.stringify(candidates.map((c,ordinal) => ({ordinal,...c})).filter(c => !c.daily_session)),now.toISOString()]);
  for (const row of rows) result.set(row.ordinal,row);
  return result;
}

/** Pure rules: callers may preload facts, but must not implement a second eligibility policy. */
export function evaluateAttendanceEligibility(
  c: AttendanceCandidate, settings: any, now: Date,
  assignment: EligibilityAssignment | undefined, session: EligibilitySession | undefined, dispatch = false,
): AttendanceReason[] {
  const reasons: AttendanceReason[] = [];
  if (!settings.enabled) reasons.push("automation_disabled");
  if (!(["start","end"].includes(c.kind) ? settings.reminders : settings.confirmations)) reasons.push("kind_disabled");
  if (!assignment) reasons.push("assignment_ineligible");
  if (assignment?.on_leave) reasons.push("approved_leave");
  if (assignment && ["start","end"].includes(c.kind)) {
    const current = shiftBounds(c.shift_date,assignment.start_time,assignment.end_time);
    if (current.start_at !== c.start_at || current.end_at !== c.end_at) reasons.push("assignment_ineligible");
  }
  if (c.kind === "start" || c.kind === "end") {
    if (c.kind === "start" && session) reasons.push("already_checked_in");
    if (c.kind === "end" && (!session || session.check_out_at)) reasons.push("no_open_session");
    const target = new Date(c.kind === "start" ? c.start_at : c.end_at).getTime();
    const due = target - settings[`${c.kind}_minutes`] * 60000;
    if (due < new Date(settings.activated_at).getTime()) reasons.push("before_activation");
    if (now.getTime() < due) reasons.push("reminder_not_due");
    else if (now.getTime() >= (dispatch ? target : Math.min(due + 120000,target))) reasons.push("reminder_expired");
  } else {
    const stamp = session?.[c.kind === "check_in" ? "check_in_at" : "check_out_at"];
    if (!stamp || new Date(stamp).getTime() !== new Date(c.event_at).getTime()) reasons.push("event_missing");
    else {
      if (new Date(c.event_at) < new Date(settings.activated_at)) reasons.push("before_activation");
      if (new Date(c.event_at) > now) reasons.push("event_future");
      if (now.getTime() - new Date(c.event_at).getTime() >= 86400000) reasons.push("event_expired");
    }
  }
  return reasons;
}

/** Read committed sessions, never the attendance transaction: failures cannot undo a punch. */
export async function collectAttendanceCandidates(db: Queryable, settings: any, now: Date, userId?: number) {
  const result: AttendanceCandidate[] = [];
  const dailyMode = (await db.query(`SELECT EXISTS(SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='attendance_sessions' AND column_name='policy_snapshot') AS enabled`)).rows[0]?.enabled;
  if (settings.confirmations) {
    const { rows } = await db.query(`SELECT id,user_id,shift_assignment_id AS assignment_id,shift_date::text,
      to_jsonb(attendance_sessions)->'policy_snapshot' AS policy_snapshot,
      shift_start_at,shift_end_at,check_in_at,check_out_at FROM attendance_sessions
      WHERE (shift_assignment_id IS NOT NULL OR to_jsonb(attendance_sessions)->>'policy_snapshot' IS NOT NULL) AND
      (check_in_at >= $1 OR check_out_at >= $1) AND ($2::int IS NULL OR user_id=$2)`,
    [new Date(Math.max(new Date(settings.activated_at).getTime(), now.getTime()-86400000)),userId ?? null]);
    for (const s of rows) for (const kind of ["check_in","check_out"] as const) {
      const stamp = s[`${kind}_at`];
      if (stamp) result.push({user_id:s.user_id,assignment_id:s.policy_snapshot ? -s.id : s.assignment_id,shift_date:s.shift_date,
        ...(s.policy_snapshot ? { daily_session: true } : {}),
        start_at:new Date(s.shift_start_at).toISOString(),end_at:new Date(s.shift_end_at).toISOString(),kind,event_at:new Date(stamp).toISOString()});
    }
  }
  // There is no fixed start/end time to remind against in the daily-session model.
  if (settings.reminders && !dailyMode) {
    const { rows } = await db.query(`SELECT a.id,a.user_id,d.start_time,d.end_time FROM user_shift_assignments a
      JOIN shift_definitions d ON d.id=a.shift_id WHERE a.unassigned_at IS NULL AND d.is_active`);
    for (const a of rows) for (const offset of [-1,0,1]) {
      const day = new Date(now.getTime()+10800000+offset*86400000).toISOString().slice(0,10);
      const bounds = shiftBounds(day,a.start_time,a.end_time);
      for (const kind of ["start","end"] as const) {
        const c: AttendanceCandidate = {user_id:a.user_id,assignment_id:a.id,shift_date:day,...bounds,kind,
          event_at:kind === "start" ? bounds.start_at : bounds.end_at};
        if (reminderDue(c,settings,now)) result.push(c);
      }
    }
  }
  return result;
}
export async function enqueueAttendanceCandidate(db: Database, c: AttendanceCandidate, now: Date, authority: AttendanceAuthorityCall = callAttendanceAuthority) {
  return transaction(db, async tx => {
    const channel = await readSettings(tx, true);
    const settings = await readAttendanceSettings(tx, true);
    if (!channel.enabled || !channel.waba_id || !channel.phone_number_id || !hasAppSecret(channel) || !hasVerifyToken(channel)
      || !await attendanceEligible(tx,c,settings,now)) return false;
    const id = attendanceBatchId(c);
    if ((await tx.query("SELECT id FROM notification_batches WHERE id=$1", [id])).rows.length) return false;
    const { rows: actors } = await tx.query(`SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
      WHERE u.id=$1 AND u.status='active' AND r.permissions::jsonb ?| ARRAY['admin','manage_whatsapp']`, [settings.updated_by]);
    if (!actors.length) return false;
    const { rows: templates } = await tx.query(`SELECT * FROM notification_templates WHERE id=$1 FOR SHARE`, [settings[`${c.kind}_template`]]);
    const template = templates[0];
    if (!template || template.status !== "APPROVED" || !template.supported || template.category !== "UTILITY" || template.parameter_count !== 3) return false;
    const { rows: recipients } = await tx.query(`SELECT u.*,c.consented,c.phone AS consent_phone FROM users u
      LEFT JOIN notification_consents c ON c.user_id=u.id WHERE u.id=$1`, [c.user_id]);
    const u = recipients[0], phone = normalizeWhatsAppPhone(u?.phone);
    if (!phone || !u?.consented || u.consent_phone !== phone) return false;
    const time = new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Riyadh",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(c.event_at));
    const name = template.language.startsWith("ar") ? u.display_name_ar || u.display_name || u.username : u.display_name || u.username;
    const parameters = [name,c.shift_date,time];
    const input = {template_id:template.id,user_ids:[c.user_id],parameters,category:"attendance" as const};
    const preview = await previewMessage(tx,input,true);
    if (preview.recipients.some(r => !r.eligible)) return false;
    const occurrence_key = attendanceOccurrenceKey(channel,phone,c);
    if (!(await authority(tx,{action:"reserve",waba_id:channel.waba_id,phone_number_id:channel.phone_number_id,occurrence_key})).allowed)
      return false;
    await tx.query(`INSERT INTO notification_batches(id,fingerprint,created_by,attendance_context) VALUES($1,$2,$3,$4::jsonb)`,
      [id,createHash("sha256").update(JSON.stringify(input)).digest("hex"),settings.updated_by,JSON.stringify({...c,revision:settings.revision,occurrence_key})]);
    await tx.query(`INSERT INTO notification_messages(batch_id,user_id,recipient_name,phone,template_name,language,parameters,body,category)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,'attendance')`,
    [id,c.user_id,name,phone,template.name,template.language,JSON.stringify(parameters),preview.body]);
    return true;
  });
}
export async function attendanceDispatchAllowed(db: Queryable, batch: string, now = new Date()) {
  // Reading a JSON key keeps ordinary sends compatible with the pre-attendance
  // schema: a missing field is null, not a missing-column query error.
  const { rows } = await db.query(`SELECT to_jsonb(b)->'attendance_context' AS attendance_context
    FROM notification_batches b WHERE b.id=$1`, [batch]);
  const c = rows[0]?.attendance_context;
  if (!c) return true;
  const settings = await readAttendanceSettings(db);
  if (c.revision !== settings.revision || !await attendanceEligible(db,c,settings,now,true)) return false;
  const { rows: templates } = await db.query(`SELECT t.id FROM notification_templates t
    JOIN notification_messages m ON m.batch_id=$2 AND m.template_name=t.name AND m.language=t.language
    WHERE t.id=$1 AND t.status='APPROVED' AND t.supported AND t.category='UTILITY' AND t.parameter_count=3`,
  [settings[`${c.kind as AttendanceNotificationKind}_template`],batch]);
  return !!templates.length;
}
export async function runAttendanceNotifications(db: Database, now = new Date()) {
  const settings = await readAttendanceSettings(db);
  if (!settings.enabled) return 0;
  let queued = 0;
  for (const c of await collectAttendanceCandidates(db,settings,now))
    if (await enqueueAttendanceCandidate(db,c,now)) queued++;
  return queued;
}
export async function enqueueCommittedAttendance(db: Database, userId: number) {
  const settings = await readAttendanceSettings(db);
  if (!settings.enabled || !settings.confirmations) return;
  const now = new Date();
  for (const c of await collectAttendanceCandidates(db,{...settings,reminders:false},now,userId))
    await enqueueAttendanceCandidate(db,c,now);
}
export function startAttendanceNotificationWorker(db: Database) {
  let running = false, warned = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void runAttendanceNotifications(db).then(() => { warned = false; }).catch(() => {
      if (!warned) console.error("[attendance-notifications] Scheduling failed; check schema and configuration");
      warned = true;
    })
      .finally(() => { running = false; });
  },30000);
  timer.unref();
  return () => clearInterval(timer);
}
