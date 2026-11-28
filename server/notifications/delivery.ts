import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { endpoint, httpError, transaction, type Database } from "../integrations/common";
import { normalizeWhatsAppPhone, safeEqual } from "../integrations/security";
import { graphCall, GraphError, type GraphCall } from "./provider";
import { readSettings } from "./service";
import { attendanceDispatchAllowed } from "./attendance";
import { resolveAppSecret } from "./app-secret";
import { resolveVerifyToken } from "./verify-token";
import { recordWebhook } from "./archive";
import { verifyWebhookSignature } from "./signature";
import { applyDeliveryEvent } from "./delivery-status";
import { attendanceOccurrenceKey, attendanceAuthorityTransaction, callAttendanceAuthority,
  type AttendanceAuthorityCall, type AttendanceAuthorityInput } from "./attendance-authority";
export { verifyWebhookSignature } from "./signature";
export { applyDeliveryEvent } from "./delivery-status";

export function createWhatsAppWebhook(db: Database) {
  const router = Router();
  router.get("/", endpoint(async (req, res) => {
    const s = await readSettings(db);
    const configuredToken = resolveVerifyToken(s);
    const token = req.query["hub.verify_token"];
    if (req.query["hub.mode"] !== "subscribe" || typeof token !== "string" || !configuredToken
      || !safeEqual(token, configuredToken))
      throw httpError(403, "تعذر التحقق من الربط", "Webhook verification failed");
    const challenge = z.string().max(500).parse(req.query["hub.challenge"]);
    res.type("text/plain").send(challenge);
  }));
  router.post("/", endpoint(async (req, res) => {
    const s = await readSettings(db);
    const appSecret = resolveAppSecret(s);
    if (!Buffer.isBuffer(req.body) || !appSecret ||
      !verifyWebhookSignature(req.body, String(req.headers["x-hub-signature-256"] ?? ""),
        appSecret))
      throw httpError(403, "توقيع إشعار التسليم غير صالح", "Invalid delivery webhook signature");
    let body: any;
    try { body = JSON.parse(req.body.toString("utf8")); }
    catch { throw httpError(400, "بيانات إشعار غير صالحة", "Invalid webhook JSON"); }
    await recordWebhook(db, body);
    res.json({ received: true });
  }));
  return router;
}

/** Durable claim; sending/unknown records are never automatically retried. */
export async function dispatchOne(db: Database, graph: GraphCall = graphCall, now = new Date(), authority: AttendanceAuthorityCall = callAttendanceAuthority) {
  // Reconcile the inbox as well as handling webhooks immediately: an early
  // webhook and the provider acknowledgement may commit in either order.
  await db.query(`WITH candidate AS (
    SELECT DISTINCT ON(m.id) m.id,m.provider_id,e.status,e.error_code
    FROM notification_messages m JOIN notification_delivery_events e ON e.provider_id=m.provider_id
    WHERE (e.status='read' AND m.status IN('sending','accepted','sent','delivered','unknown','failed'))
       OR (e.status='delivered' AND m.status IN('sending','accepted','sent','unknown','failed'))
       OR (e.status='failed' AND m.status IN('sending','accepted','sent','unknown'))
       OR (e.status='sent' AND m.status IN('sending','accepted','unknown'))
    ORDER BY m.id,CASE e.status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'failed' THEN 2 ELSE 1 END DESC
    LIMIT 500
  ) UPDATE notification_messages m SET status=c.status,
    error_code=CASE WHEN c.status='failed' THEN c.error_code ELSE NULL END,
    retryable=(c.status='failed'),updated_at=clock_timestamp()
    FROM candidate c WHERE m.id=c.id AND m.provider_id=c.provider_id
      AND m.status NOT IN('read','cancelled','queued')
      AND (m.status<>'delivered' OR c.status='read')`);
  await db.query(`UPDATE notification_messages SET status='unknown',error_code='INTERRUPTED_OUTCOME_UNKNOWN',
    retryable=false,updated_at=clock_timestamp() WHERE status='sending'
    AND attempt_started_at<clock_timestamp()-interval '5 minutes'`);
  const claimed = await transaction(db, async tx => {
    const s = await readSettings(tx, true);
    if (!s.enabled) return null;
    // Manual, explicitly confirmed work must not be starved by an unavailable
    // automation authority. JSON access also works before attendance migration.
    const { rows } = await tx.query(`SELECT m.* FROM notification_messages m
      JOIN notification_batches b ON b.id=m.batch_id WHERE m.status='queued'
      ORDER BY CASE WHEN to_jsonb(b)->>'attendance_context' IS NULL THEN 0 ELSE 1 END,m.id
      LIMIT 1 FOR UPDATE OF m SKIP LOCKED`);
    const message = rows[0];
    if (!message) return null;
    if (!await attendanceDispatchAllowed(tx, message.batch_id, now)) {
      await tx.query(`UPDATE notification_messages SET status='cancelled',error_code='ATTENDANCE_NO_LONGER_ELIGIBLE',
        retryable=false,updated_at=clock_timestamp() WHERE id=$1`, [message.id]);
      return null;
    }
    const { rows: recipients } = await tx.query(`SELECT u.phone,u.status,c.consented,c.phone AS consent_phone,
      EXISTS(SELECT 1 FROM users actor JOIN roles r ON r.id=actor.role_id
        JOIN notification_batches b ON b.created_by=actor.id WHERE b.id=$2 AND actor.status='active'
        AND (r.permissions::jsonb ?| ARRAY['admin','manage_whatsapp','send_notifications'])) AS sender_authorized
      FROM users u LEFT JOIN notification_consents c ON c.user_id=u.id WHERE u.id=$1`, [message.user_id, message.batch_id]);
    const recipient = recipients[0];
    if (!recipient || recipient.status !== "active" || !recipient.consented || !recipient.sender_authorized
      || normalizeWhatsAppPhone(recipient.phone) !== message.phone || recipient.consent_phone !== message.phone) {
      await tx.query(`UPDATE notification_messages SET status='failed',error_code='RECIPIENT_OR_PERMISSION_CHANGED',
        retryable=false,updated_at=clock_timestamp() WHERE id=$1`, [message.id]);
      return null;
    }
    const { rows: batches } = await tx.query(`SELECT to_jsonb(b)->'attendance_context' AS context
      FROM notification_batches b WHERE id=$1`,[message.batch_id]);
    const context = batches[0]?.context;
    const attendanceClaim: AttendanceAuthorityInput | null = context ? {
      action:"attempt",waba_id:s.waba_id,phone_number_id:s.phone_number_id,
      occurrence_key:attendanceOccurrenceKey(s,message.phone,context),attempt_token:randomUUID(),
    } : null;
    await tx.query(`UPDATE notification_messages SET status='sending',attempts=attempts+1,attempt_started_at=clock_timestamp(),
      updated_at=clock_timestamp(),retryable=false WHERE id=$1`, [message.id]);
    return { message, settings: s, attendanceClaim };
  });
  if (!claimed) return false;
  const { message, settings: s, attendanceClaim } = claimed;
  if (attendanceClaim) {
    try {
      // Legacy queued attendance also reserves before consuming. No Graph call
      // is allowed without a committed one-use permit from production.
      const reserved = await attendanceAuthorityTransaction(db,{...attendanceClaim,action:"reserve",attempt_token:undefined},authority);
      const permit = reserved.allowed
        ? await attendanceAuthorityTransaction(db,attendanceClaim,authority) : reserved;
      if (!permit.allowed) {
        await db.query(`UPDATE notification_messages SET status='cancelled',error_code=$2,retryable=false,
          updated_at=clock_timestamp() WHERE id=$1 AND status='sending'`,
        [message.id,`ATTENDANCE_${permit.reason}`]);
        return false;
      }
    } catch (error) {
      // A network failure may hide a committed permit. Requeueing is safe:
      // the next attempt uses a NEW token and cannot consume that permit again.
      await db.query(`UPDATE notification_messages SET status='queued',error_code='ATTENDANCE_AUTHORITY_UNAVAILABLE',
        retryable=false,updated_at=clock_timestamp() WHERE id=$1 AND status='sending'`,[message.id]);
      throw error;
    }
  }
  let providerId: string;
  try {
    const response = await graph(`/${s.graph_version}/${s.phone_number_id}/messages`, { method: "POST", body: {
      messaging_product: "whatsapp", recipient_type: "individual", to: message.phone, type: "template",
      template: { name: message.template_name, language: { code: message.language },
        ...(message.parameters.length ? { components: [{ type: "body", parameters: message.parameters.map((text: string) => ({ type: "text", text })) }] } : {}),
      },
    } });
    providerId = response.messages?.[0]?.id;
    if (typeof providerId !== "string" || !providerId || providerId.length > 300)
      throw new GraphError("PROVIDER_RESPONSE_UNKNOWN", false);
  } catch (error) {
    const definite = error instanceof GraphError && error.definitive;
    let retryable = definite;
    if (definite && attendanceClaim) {
      // Release only a definite provider rejection, never timeouts/unknowns.
      // If release fails, suppress retry rather than guess about shared state.
      try { retryable = (await attendanceAuthorityTransaction(db,{...attendanceClaim,action:"reject"},authority)).allowed; }
      catch { retryable = false; }
    }
    await db.query(`UPDATE notification_messages SET status=$2,error_code=$3,retryable=$4,updated_at=clock_timestamp()
      WHERE id=$1 AND status='sending'`, [message.id, definite ? "failed" : "unknown",
      error instanceof GraphError ? error.code : "PROVIDER_OUTCOME_UNKNOWN", retryable]);
    return true;
  }
  // A database failure after Meta accepted must not cause another send.
  await transaction(db, async tx => {
    await tx.query(`UPDATE notification_messages SET provider_id=$2,status='accepted',error_code=NULL,
      updated_at=clock_timestamp() WHERE id=$1 AND status IN('sending','unknown')`, [message.id, providerId]);
    const { rows } = await tx.query(`SELECT status,error_code FROM notification_delivery_events
      WHERE provider_id=$1 ORDER BY created_at,event_key`, [providerId]);
    for (const event of rows) await applyDeliveryEvent(tx, providerId, event.status, event.error_code);
  });
  return true;
}
export function startNotificationWorker(db: Database) {
  let running = false, warned = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void dispatchOne(db).then(() => { warned = false; }).catch(() => {
      if (!warned) console.error("Notification queue unavailable; no automatic resend of uncertain messages.");
      warned = true;
    }).finally(() => { running = false; });
  }, 6500);
  timer.unref();
  return () => clearInterval(timer);
}
