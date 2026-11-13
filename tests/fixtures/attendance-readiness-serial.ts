// Serial reference for result/order parity. Keep deliberately independent of
// readiness's batched loaders; eligibility policy still belongs to attendance.ts.
import { ATTENDANCE_KINDS, type AttendanceReadiness, type AttendanceReason } from "../../shared/attendance-notifications";
import type { Queryable } from "../../server/integrations/common";
import { normalizeWhatsAppPhone } from "../../server/integrations/security";
import { attendanceBatchId, attendanceEligibilityReasons, readAttendanceSettings, shiftBounds, type AttendanceCandidate } from "../../server/notifications/attendance";
import { readSettings } from "../../server/notifications/service";

export async function serialReadiness(
  db: Queryable, date: string, limit: number, offset: number, search: string, now: Date,
): Promise<AttendanceReadiness> {
  const settings = await readAttendanceSettings(db);
  const channel = await readSettings(db);
  const globalReasons: AttendanceReason[] = [];
  if (!channel.enabled || !channel.waba_id || !channel.phone_number_id || !channel.app_secret_ciphertext || !channel.verify_token_ciphertext)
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
  for (const user of users) {
    const recipientReasons: AttendanceReason[] = [...globalReasons];
    const phone = normalizeWhatsAppPhone(user.phone);
    if (!phone) recipientReasons.push("phone_invalid");
    if (!user.consented) recipientReasons.push("consent_missing");
    else if (phone && user.consent_phone !== phone) recipientReasons.push("phone_changed");
    const assignments = (await db.query(`SELECT a.id,d.start_time,d.end_time FROM user_shift_assignments a
      JOIN shift_definitions d ON d.id=a.shift_id WHERE a.user_id=$1 AND a.assigned_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Riyadh'
      AND (a.unassigned_at IS NULL OR a.unassigned_at >= $2::date::timestamp AT TIME ZONE 'Asia/Riyadh') ORDER BY a.id`,
    [user.id,date])).rows;
    for (const assignment of assignments.length ? assignments : [null]) {
      const bounds = assignment ? shiftBounds(date,assignment.start_time,assignment.end_time) : null;
      const sessions = bounds ? (await db.query(`SELECT shift_start_at,shift_end_at,check_in_at,check_out_at FROM attendance_sessions
        WHERE user_id=$1 AND shift_assignment_id=$2 AND shift_date=$3 ORDER BY shift_start_at`,
      [user.id,assignment.id,date])).rows : [];
      for (const kind of ATTENDANCE_KINDS) {
        const occurrences = (kind === "check_in" || kind === "check_out") && sessions.length ? sessions : [null];
        for (const session of occurrences) {
          const template = templates.find(t => t.id === settings[`${kind}_template`]);
          const reasons: AttendanceReason[] = [...recipientReasons];
          if (!template || template.status !== "APPROVED" || !template.supported || template.category !== "UTILITY" || template.parameter_count !== 3)
            reasons.push("template_not_ready");
          const stamp = kind === "start" ? bounds?.start_at : kind === "end" ? bounds?.end_at : session?.[`${kind}_at`];
          const eventAt = stamp ? new Date(stamp).toISOString() : null;
          let messageStatus: string | null = null;
          if (bounds) {
            const occurrenceBounds = session ? {start_at:new Date(session.shift_start_at).toISOString(),end_at:new Date(session.shift_end_at).toISOString()} : bounds;
            const candidate: AttendanceCandidate = {user_id:user.id,assignment_id:assignment.id,shift_date:date,...occurrenceBounds,kind,event_at:eventAt || occurrenceBounds.start_at};
            reasons.push(...await attendanceEligibilityReasons(db,candidate,settings,now));
            const messages = await db.query("SELECT status FROM notification_messages WHERE batch_id=$1 ORDER BY id DESC LIMIT 1",[attendanceBatchId(candidate)]);
            messageStatus = messages.rows[0]?.status ?? null;
          } else {
            reasons.push("assignment_ineligible");
            if (!settings.enabled) reasons.push("automation_disabled");
            if (!(kind === "start" || kind === "end" ? settings.reminders : settings.confirmations)) reasons.push("kind_disabled");
          }
          rows.push({user_id:user.id,name:user.name,name_ar:user.name_ar ?? null,assignment_id:assignment?.id ?? null,
            shift_date:date,kind,event_at:eventAt,reasons:[...new Set(reasons)],message_status:messageStatus});
        }
      }
    }
  }
  return {rows,total,date,evaluated_at:now.toISOString()};
}
