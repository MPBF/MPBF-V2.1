import { ATTENDANCE_KINDS, type AttendanceReadiness, type AttendanceReason } from "../../shared/attendance-notifications";
import type { Queryable } from "../integrations/common";
import { normalizeWhatsAppPhone } from "../integrations/security";
import { attendanceBatchId, evaluateAttendanceEligibility, readAttendanceEligibilityAssignments, readAttendanceSettings, shiftBounds, type AttendanceCandidate } from "./attendance";
import { readSettings } from "./service";
import { hasAppSecret } from "./app-secret";
import { hasVerifyToken } from "./verify-token";

/** SELECTs only: no queue creation, provider access, audit writes or settings changes. */
export async function readAttendanceReadiness(
  db: Queryable, date: string, limit: number, offset: number, search: string, now = new Date(),
): Promise<AttendanceReadiness> {
  const settings = await readAttendanceSettings(db);
  const channel = await readSettings(db);
  const globalReasons: AttendanceReason[] = [];
  if (!channel.enabled || !channel.waba_id || !channel.phone_number_id || !hasAppSecret(channel) || !hasVerifyToken(channel))
    globalReasons.push("channel_not_ready");
  const actors = await db.query(`SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
    WHERE u.id=$1 AND u.status='active' AND r.permissions::jsonb ?| ARRAY['admin','manage_whatsapp']`, [settings.updated_by]);
  if (!actors.rows.length) globalReasons.push("issuer_not_authorized");
  const templates = (await db.query("SELECT id,status,supported,category,parameter_count FROM notification_templates")).rows;
  const filter = "($1='' OR concat_ws(' ',u.display_name,u.display_name_ar,u.username) ILIKE $2)";
  const args = [search, `%${search}%`];
  const total = (await db.query(`SELECT count(*)::int AS count FROM users u WHERE ${filter}`,args)).rows[0].count;
  const users = (await db.query(`SELECT u.id,COALESCE(u.display_name,u.username,u.id::text) AS name,u.display_name_ar AS name_ar,
    u.phone,c.consented,c.phone AS consent_phone FROM users u LEFT JOIN notification_consents c ON c.user_id=u.id
    WHERE ${filter} ORDER BY u.id LIMIT $3 OFFSET $4`,[...args,limit,offset])).rows;
  const rows: AttendanceReadiness["rows"] = [];
  if (!users.length) return {rows,total,date,evaluated_at:now.toISOString()};
  const assignments = (await db.query(`SELECT a.id,a.user_id,d.start_time,d.end_time FROM user_shift_assignments a
    JOIN shift_definitions d ON d.id=a.shift_id WHERE a.user_id=ANY($1::int[]) AND a.assigned_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Riyadh'
    AND (a.unassigned_at IS NULL OR a.unassigned_at >= $2::date::timestamp AT TIME ZONE 'Asia/Riyadh') ORDER BY a.id`,
  [users.map(u => u.id),date])).rows;
  const assignmentsByUser = new Map<number, typeof assignments>();
  for (const a of assignments) {
    const group = assignmentsByUser.get(a.user_id) ?? [];
    group.push(a);
    assignmentsByUser.set(a.user_id,group);
  }
  // Include both the report day and the current definition's occurrence. The latter
  // preserves eligibility lookups even for a session saved under a different date.
  const sessions = assignments.length ? (await db.query(`SELECT s.user_id,s.shift_assignment_id,s.shift_date::text,
    s.shift_start_at,s.shift_end_at,s.check_in_at,s.check_out_at FROM attendance_sessions s
    JOIN jsonb_to_recordset($1::jsonb) AS a(user_id int,assignment_id int,start_at timestamptz)
      ON s.user_id=a.user_id AND s.shift_assignment_id=a.assignment_id
    WHERE s.shift_date=$2::date OR s.shift_start_at=a.start_at ORDER BY s.shift_start_at`,
  [JSON.stringify(assignments.map(a => ({user_id:a.user_id,assignment_id:a.id,start_at:shiftBounds(date,a.start_time,a.end_time).start_at}))),date])).rows : [];
  const sessionsByAssignment = new Map<string, typeof sessions>();
  const sessionsByStart = new Map<string, typeof sessions[number]>();
  const assignmentKey = (user: number, assignment: number) => `${user}:${assignment}`;
  const occurrenceKey = (user: number, assignment: number, start: string | Date) =>
    `${assignmentKey(user,assignment)}:${new Date(start).toISOString()}`;
  for (const s of sessions) {
    const key = assignmentKey(s.user_id,s.shift_assignment_id);
    if (s.shift_date === date) {
      const group = sessionsByAssignment.get(key) ?? [];
      group.push(s);
      sessionsByAssignment.set(key,group);
    }
    const occurrence = occurrenceKey(s.user_id,s.shift_assignment_id,s.shift_start_at);
    if (!sessionsByStart.has(occurrence)) sessionsByStart.set(occurrence,s);
  }
  const candidates: AttendanceCandidate[] = [];
  const candidateRows: AttendanceReadiness["rows"] = [];
  for (const user of users) {
    const recipientReasons: AttendanceReason[] = [...globalReasons];
    const phone = normalizeWhatsAppPhone(user.phone);
    if (!phone) recipientReasons.push("phone_invalid");
    if (!user.consented) recipientReasons.push("consent_missing");
    else if (phone && user.consent_phone !== phone) recipientReasons.push("phone_changed");
    const userAssignments = assignmentsByUser.get(user.id) ?? [];
    for (const assignment of userAssignments.length ? userAssignments : [null]) {
      const bounds = assignment ? shiftBounds(date,assignment.start_time,assignment.end_time) : null;
      const sessions = assignment ? sessionsByAssignment.get(assignmentKey(user.id,assignment.id)) ?? [] : [];
      for (const kind of ATTENDANCE_KINDS) {
        // Confirmations refer to the committed session, even if the shift definition was later edited.
        const occurrences = (kind === "check_in" || kind === "check_out") && sessions.length ? sessions : [null];
        for (const session of occurrences) {
        const template = templates.find(t => t.id === settings[`${kind}_template`]);
        const reasons: AttendanceReason[] = [...recipientReasons];
        if (!template || template.status !== "APPROVED" || !template.supported || template.category !== "UTILITY" || template.parameter_count !== 3)
          reasons.push("template_not_ready");
        const stamp = kind === "start" ? bounds?.start_at : kind === "end" ? bounds?.end_at : session?.[`${kind}_at`];
        const eventAt = stamp ? new Date(stamp).toISOString() : null;
        if (bounds) {
          const occurrenceBounds = session ? {start_at:new Date(session.shift_start_at).toISOString(),end_at:new Date(session.shift_end_at).toISOString()} : bounds;
          const candidate: AttendanceCandidate = {user_id:user.id,assignment_id:assignment.id,shift_date:date,...occurrenceBounds,kind,event_at:eventAt || occurrenceBounds.start_at};
          candidates.push(candidate);
        } else {
          reasons.push("assignment_ineligible");
          if (!settings.enabled) reasons.push("automation_disabled");
          if (!(kind === "start" || kind === "end" ? settings.reminders : settings.confirmations)) reasons.push("kind_disabled");
        }
        const row = {user_id:user.id,name:user.name,name_ar:user.name_ar ?? null,assignment_id:assignment?.id ?? null,
          shift_date:date,kind,event_at:eventAt,reasons:[...new Set(reasons)],message_status:null};
        rows.push(row);
        if (bounds) candidateRows.push(row);
        }
      }
    }
  }
  if (candidates.length) {
    const eligibleAssignments = await readAttendanceEligibilityAssignments(db,candidates,now);
    const batchIds = candidates.map(attendanceBatchId);
    const messages = (await db.query(`SELECT DISTINCT ON (batch_id) batch_id,status FROM notification_messages
      WHERE batch_id=ANY($1::uuid[]) ORDER BY batch_id,id DESC`,[[...new Set(batchIds)]])).rows;
    const statuses = new Map<string, string>(messages.map(m => [m.batch_id,m.status]));
    candidates.forEach((candidate,index) => {
      const row = candidateRows[index];
      row.reasons = [...new Set([...row.reasons,...evaluateAttendanceEligibility(candidate,settings,now,
        eligibleAssignments.get(index),sessionsByStart.get(occurrenceKey(candidate.user_id,candidate.assignment_id,candidate.start_at)))])];
      row.message_status = statuses.get(batchIds[index]) ?? null;
    });
  }
  return {rows,total,date,evaluated_at:now.toISOString()};
}
