import { createHash, createHmac } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { endpoint, httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { normalizeWhatsAppPhone, safeEqual } from "../integrations/security";
import { graphCall, GraphError, type GraphCall } from "./provider";
import { readSettings } from "./service";
import { attendanceDispatchAllowed } from "./attendance";
import { resolveAppSecret } from "./app-secret";
import { resolveVerifyToken } from "./verify-token";

export async function applyDeliveryEvent(db: Queryable, providerId: string, status: string, code: string | null) {
  const predecessor: Record<string, string[]> = {
    sent: ["sending", "accepted", "unknown"],
    delivered: ["sending", "accepted", "sent", "unknown", "failed"],
    read: ["sending", "accepted", "sent", "delivered", "unknown", "failed"],
    failed: ["sending", "accepted", "sent", "unknown"],
  };
  if (!predecessor[status]) return;
  await db.query(`UPDATE notification_messages SET status=$2,error_code=$3,retryable=$4,updated_at=clock_timestamp()
    WHERE provider_id=$1 AND status=ANY($5::text[])`, [providerId, status, status === "failed" ? code : null,
    status === "failed", predecessor[status]]);
}
export function verifyWebhookSignature(body: Buffer, signature: string, secret: string) {
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  return safeEqual(signature, `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
}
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
    if (body.object !== "whatsapp_business_account") return res.json({ received: true });
    const events: { key: string; id: string; status: string; code: string | null }[] = [];
    for (const entry of Array.isArray(body.entry) ? body.entry : []) {
      if (String(entry.id) !== s.waba_id) continue;
      for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
        if (change.field !== "messages" || String(change.value?.metadata?.phone_number_id) !== s.phone_number_id) continue;
        for (const status of Array.isArray(change.value?.statuses) ? change.value.statuses : []) {
          if (typeof status.id !== "string" || status.id.length > 300 || !["sent", "delivered", "read", "failed"].includes(status.status)) continue;
          const key = createHash("sha256").update(JSON.stringify([status.id, status.status, status.timestamp])).digest("hex");
          events.push({ key, id: status.id, status: status.status,
            code: status.status === "failed" ? String(status.errors?.[0]?.code ?? "DELIVERY_FAILED").slice(0, 80) : null });
        }
      }
    }
    await transaction(db, async tx => {
      for (const event of events) {
        await tx.query(`INSERT INTO notification_delivery_events(event_key,provider_id,status,error_code)
          VALUES($1,$2,$3,$4) ON CONFLICT(event_key) DO NOTHING`, [event.key, event.id, event.status, event.code]);
        await applyDeliveryEvent(tx, event.id, event.status, event.code);
      }
    });
    res.json({ received: true });
  }));
  return router;
}

/** Durable claim; sending/unknown records are never automatically retried. */
export async function dispatchOne(db: Database, graph: GraphCall = graphCall, now = new Date()) {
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
    const { rows } = await tx.query(`SELECT * FROM notification_messages WHERE status='queued'
      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`);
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
    await tx.query(`UPDATE notification_messages SET status='sending',attempts=attempts+1,attempt_started_at=clock_timestamp(),
      updated_at=clock_timestamp(),retryable=false WHERE id=$1`, [message.id]);
    return { message, settings: s };
  });
  if (!claimed) return false;
  const { message, settings: s } = claimed;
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
    await db.query(`UPDATE notification_messages SET status=$2,error_code=$3,retryable=$4,updated_at=clock_timestamp()
      WHERE id=$1 AND status='sending'`, [message.id, definite ? "failed" : "unknown",
      error instanceof GraphError ? error.code : "PROVIDER_OUTCOME_UNKNOWN", definite]);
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
