import { createHash } from "node:crypto";
import { z } from "zod";
import { httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { ATTENDANCE_KINDS } from "../../shared/attendance-notifications";
import { normalizeWhatsAppPhone } from "../integrations/security";
import { bridgeSecret, primaryUrl } from "./bridge-config";

type Environment = "production" | "development";
export const attendanceAuthorityInput = z.object({
  action: z.enum(["reserve","attempt","reject"]),
  waba_id: z.string().regex(/^\d{1,40}$/),
  phone_number_id: z.string().regex(/^\d{1,40}$/),
  occurrence_key: z.string().regex(/^[a-f0-9]{64}$/),
  attempt_token: z.string().uuid().optional(),
}).strict().refine(v => v.action === "reserve" ? !v.attempt_token : !!v.attempt_token);
export type AttendanceAuthorityInput = z.infer<typeof attendanceAuthorityInput>;
const decision = z.object({ allowed:z.boolean(), reason:z.enum(["ALLOWED","NOT_PRIMARY","ALREADY_ATTEMPTED"]) }).strict();
type Decision = z.infer<typeof decision>;

/** Database IDs, template/settings revisions and mutable punch times are not identities. */
export function attendanceOccurrenceKey(channel: {phone_number_id:string}, phone: string, c: {start_at:string;kind:string;daily_session?:boolean;shift_date?:string}) {
  const recipient = normalizeWhatsAppPhone(phone);
  if (!recipient || !(ATTENDANCE_KINDS as readonly string[]).includes(c.kind) || !Number.isFinite(Date.parse(c.start_at)))
    throw new Error("Invalid attendance occurrence");
  if (c.daily_session && !/^\d{4}-\d{2}-\d{2}$/.test(c.shift_date ?? "")) throw new Error("Invalid attendance accounting day");
  return createHash("sha256").update(JSON.stringify([
    c.daily_session ? "attendance:daily" : "attendance:v1",channel.phone_number_id,recipient,
    c.daily_session ? c.shift_date : new Date(c.start_at).toISOString(),c.kind,
  ])).digest("hex");
}
function unavailable() {
  return httpError(503,"تعذّر التحقق من حماية إشعارات الحضور؛ توقف الإرسال الآلي احترازيًا",
    "Attendance sending protection is unavailable; automated sending is paused");
}

/** Must run inside a transaction on the PRODUCTION authority, never on a mirror. */
export async function applyAttendanceAuthority(tx: Queryable, raw: AttendanceAuthorityInput, environment: Environment): Promise<Decision> {
  const input = attendanceAuthorityInput.parse(raw);
  const ready = (await tx.query(`SELECT to_regclass('notification_attendance_authority') IS NOT NULL
    AND to_regclass('notification_attendance_claims') IS NOT NULL AS ready`)).rows[0]?.ready;
  if (!ready) throw unavailable();
  const policy = (await tx.query("SELECT primary_environment FROM notification_attendance_authority WHERE id=1 FOR SHARE")).rows[0];
  if (!policy) throw unavailable();
  // A definitive rejection can arrive after a handover. Token matching still
  // permits releasing only that exact attempt, never a later successful one.
  if (input.action === "reject") {
    const { rows } = await tx.query(`UPDATE notification_attendance_claims SET state='reserved',attempt_token=NULL,updated_at=clock_timestamp()
      WHERE occurrence_key=$1 AND owner_environment=$2 AND state='attempted' AND attempt_token=$3 RETURNING occurrence_key`,
    [input.occurrence_key,environment,input.attempt_token]);
    return {allowed:!!rows.length,reason:rows.length ? "ALLOWED" : "ALREADY_ATTEMPTED"};
  }
  if (policy.primary_environment !== environment) return {allowed:false,reason:"NOT_PRIMARY"};
  // Conflict row locking makes reserve/takeover atomic across both databases.
  if (input.action === "reserve") {
    const { rows } = await tx.query(`INSERT INTO notification_attendance_claims(occurrence_key,owner_environment,state)
      VALUES($1,$2,'reserved') ON CONFLICT(occurrence_key) DO UPDATE
      SET owner_environment=EXCLUDED.owner_environment,updated_at=clock_timestamp()
      WHERE notification_attendance_claims.state='reserved' RETURNING occurrence_key`,
    [input.occurrence_key,environment]);
    return {allowed:!!rows.length,reason:rows.length ? "ALLOWED" : "ALREADY_ATTEMPTED"};
  }
  // One-use permission. Even replaying the same token never returns permission
  // again: a lost response is safer to suppress than to send twice.
  const { rows } = await tx.query(`UPDATE notification_attendance_claims
    SET state='attempted',attempt_token=$3,updated_at=clock_timestamp()
    WHERE occurrence_key=$1 AND owner_environment=$2 AND state='reserved' RETURNING occurrence_key`,
  [input.occurrence_key,environment,input.attempt_token]);
  return {allowed:!!rows.length,reason:rows.length ? "ALLOWED" : "ALREADY_ATTEMPTED"};
}

export type AttendanceAuthorityCall = (tx: Queryable, input: AttendanceAuthorityInput) => Promise<Decision>;
/** Development always calls production, even if its database is a production clone. */
export async function callAttendanceAuthority(tx: Queryable, input: AttendanceAuthorityInput, fetcher: typeof fetch = fetch): Promise<Decision> {
  if (process.env.NODE_ENV === "production") return applyAttendanceAuthority(tx,input,"production");
  return requestAttendanceAuthority(input,fetcher);
}
export async function requestAttendanceAuthority(input: AttendanceAuthorityInput, fetcher: typeof fetch = fetch): Promise<Decision> {
  const url = primaryUrl(), secret = bridgeSecret();
  if (!url || !secret) throw unavailable();
  try {
    const r = await fetcher(`${url}/api/notifications/bridge/attendance/claim`,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(3000),
      headers:{Authorization:`Bearer ${secret}`,"Content-Type":"application/json"},body:JSON.stringify(input),
    });
    if (!r.ok) throw unavailable();
    const text = await r.text();
    if (text.length > 1024) throw unavailable();
    return decision.parse(JSON.parse(text));
  } catch { throw unavailable(); }
}

/** Use a fresh, short transaction when no local queue transaction is active. */
export function attendanceAuthorityTransaction(db: Database, input: AttendanceAuthorityInput, call: AttendanceAuthorityCall) {
  return transaction(db,tx => call(tx,input));
}
