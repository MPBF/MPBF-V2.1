import { Router } from "express";
import { z } from "zod";
import { audit, endpoint, httpError, type Database } from "../integrations/common";
import { normalizeWhatsAppPhone, safeEqual } from "../integrations/security";

export const SMS_WEBHOOK_PATH = "/api/notifications/sms/webhook";
export const WHATSAPP_WEBHOOK_PATH = "/api/notifications/webhook";
const PRODUCTION_ORIGIN = (process.env.PRODUCTION_ORIGIN || "https://v2.mpbf.net").replace(/\/+$/, "");

function taqnyatApiKey(): string | null {
  const key = (process.env.TAQNYAT_API_KEY || process.env.Taqnyat_API_TEXT_KEY || "").trim();
  return key.length > 0 ? key : null;
}

function taqnyatSenderName(): string {
  return (process.env.TAQNYAT_SENDER_NAME || "MPBF").trim() || "MPBF";
}

function smsWebhookToken(): string | null {
  const token = (process.env.TAQNYAT_WEBHOOK_TOKEN || "").trim();
  return token.length >= 12 ? token : null;
}

function developmentOrigin(): string | null {
  const domain = (process.env.REPLIT_DEV_DOMAIN || "").trim();
  if (!domain) return null;
  return domain.startsWith("http") ? domain.replace(/\/+$/, "") : `https://${domain.replace(/\/+$/, "")}`;
}

export async function smsSchemaReady(db: Database): Promise<boolean> {
  const { rows } = await db.query("SELECT to_regclass('public.notification_sms_messages') IS NOT NULL AS ready");
  return Boolean(rows[0]?.ready);
}

export async function readSmsStatus(db: Database) {
  const ready = await smsSchemaReady(db);
  const devOrigin = developmentOrigin();
  const isProd = process.env.NODE_ENV === "production";
  const lastRow = ready
    ? (await db.query("SELECT created_at FROM notification_sms_messages WHERE direction='inbound' ORDER BY id DESC LIMIT 1")).rows[0]
    : null;
  return {
    environment: isProd ? "production" : "development",
    provider: "taqnyat" as const,
    has_api_key: Boolean(taqnyatApiKey()),
    sender_name: taqnyatSenderName(),
    has_webhook_token: Boolean(smsWebhookToken()),
    schema_ready: ready,
    last_inbound_at: lastRow?.created_at ?? null,
    webhooks: {
      whatsapp: {
        path: WHATSAPP_WEBHOOK_PATH,
        production_url: `${PRODUCTION_ORIGIN}${WHATSAPP_WEBHOOK_PATH}`,
        development_url: devOrigin ? `${devOrigin}${WHATSAPP_WEBHOOK_PATH}` : null,
      },
      sms: {
        path: SMS_WEBHOOK_PATH,
        production_url: `${PRODUCTION_ORIGIN}${SMS_WEBHOOK_PATH}`,
        development_url: devOrigin ? `${devOrigin}${SMS_WEBHOOK_PATH}` : null,
      },
    },
  };
}

export async function listSmsMessages(
  db: Database,
  limit: number,
  offset: number,
  search: string,
  direction: "all" | "outbound" | "inbound",
) {
  if (!(await smsSchemaReady(db))) return { rows: [], total: 0, schema_ready: false };
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (direction !== "all") {
    params.push(direction);
    conditions.push(`direction = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(phone ILIKE $${params.length} OR COALESCE(recipient_name,'') ILIKE $${params.length} OR body ILIKE $${params.length})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const countRes = await db.query(`SELECT count(*)::int AS count FROM notification_sms_messages ${where}`, params);
  params.push(limit, offset);
  const rowsRes = await db.query(
    `SELECT id, direction, provider, provider_id, sender_name, user_id, recipient_name, phone, body, status, error_code, created_at, updated_at
     FROM notification_sms_messages ${where}
     ORDER BY id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { rows: rowsRes.rows, total: Number(countRes.rows[0]?.count || 0), schema_ready: true };
}

export const sendSmsSchema = z
  .object({
    user_ids: z.array(z.number().int().positive()).max(50).default([]),
    manual_phones: z.array(z.string().trim().min(7).max(30)).max(20).default([]),
    body: z.string().trim().min(1).max(1000),
    sender: z.string().trim().min(1).max(20).optional(),
    confirmed: z.literal(true),
  })
  .strict();

export async function sendTaqnyatSms(
  db: Database,
  actorId: number,
  rawInput: unknown,
  fetcher: typeof fetch = fetch,
) {
  const input = sendSmsSchema.parse(rawInput);
  if (!input.user_ids.length && !input.manual_phones.length) {
    throw httpError(400, "اختر مستلماً واحداً على الأقل أو أدخل رقم هاتف صحيحاً.", "Select at least one recipient or enter a phone number.");
  }
  const apiKey = taqnyatApiKey();
  if (!apiKey) {
    throw httpError(503, "مفتاح TAQNYAT_API_KEY غير مهيأ في أسرار المشروع.", "TAQNYAT_API_KEY is not configured in project Secrets.");
  }
  if (!(await smsSchemaReady(db))) {
    throw httpError(503, "جدول الرسائل النصية غير مهيأ في قاعدة البيانات بعد.", "SMS messages table is not installed yet.");
  }

  const targets: { userId: number | null; name: string | null; phone: string }[] = [];
  const seenPhones = new Set<string>();

  if (input.user_ids.length) {
    const { rows } = await db.query(
      `SELECT id, COALESCE(display_name_ar, display_name, username) AS name, phone
       FROM users WHERE id = ANY($1::int[]) AND status = 'active'`,
      [input.user_ids],
    );
    for (const row of rows) {
      const normalized = normalizeWhatsAppPhone(row.phone || "");
      if (!normalized || seenPhones.has(normalized)) continue;
      seenPhones.add(normalized);
      targets.push({ userId: Number(row.id), name: row.name || null, phone: normalized });
    }
  }

  for (const rawPhone of input.manual_phones) {
    const normalized = normalizeWhatsAppPhone(rawPhone);
    if (!normalized || seenPhones.has(normalized)) continue;
    seenPhones.add(normalized);
    targets.push({ userId: null, name: null, phone: normalized });
  }

  if (!targets.length) {
    throw httpError(400, "لا توجد أرقام هواتف صالحة بين المستلمين المحددين.", "No valid phone numbers found among selected recipients.");
  }

  const sender = input.sender || taqnyatSenderName();
  const results: { phone: string; status: string; provider_id: string | null; error_code: string | null }[] = [];

  for (const target of targets) {
    let status = "failed";
    let providerId: string | null = null;
    let errorCode: string | null = null;
    let rawPayload: Record<string, unknown> | null = null;

    try {
      const response = await fetcher("https://api.taqnyat.sa/v1/messages", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          recipients: [target.phone],
          body: input.body,
          sender,
        }),
      });
      const text = await response.text();
      try {
        rawPayload = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        rawPayload = { http_status: response.status };
      }
      if (response.ok) {
        status = "accepted";
        const msgId = rawPayload?.messageId ?? rawPayload?.msgId ?? rawPayload?.id;
        providerId = msgId ? String(msgId) : null;
      } else {
        errorCode = `TAQNYAT_HTTP_${response.status}`;
      }
    } catch {
      errorCode = "TAQNYAT_NETWORK_ERROR";
    }

    await db.query(
      `INSERT INTO notification_sms_messages
         (direction, provider, provider_id, sender_name, user_id, recipient_name, phone, body, status, error_code, raw_payload, created_by)
       VALUES ('outbound', 'taqnyat', $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        providerId,
        sender,
        target.userId,
        target.name,
        target.phone,
        input.body,
        status,
        errorCode,
        rawPayload ? JSON.stringify(rawPayload) : null,
        actorId,
      ],
    );
    results.push({ phone: target.phone, status, provider_id: providerId, error_code: errorCode });
  }

  await audit(db, actorId, "sms.sent", "sms");
  return {
    sent: results.filter((r) => r.status === "accepted").length,
    failed: results.filter((r) => r.status !== "accepted").length,
    results,
  };
}

function verifyOptionalSmsToken(req: { headers: Record<string, unknown>; query: Record<string, unknown> }) {
  const configured = smsWebhookToken();
  if (!configured) return;
  const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const headerToken = typeof req.headers["x-webhook-token"] === "string" ? req.headers["x-webhook-token"].trim() : "";
  const queryToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
  const supplied = bearer || headerToken || queryToken;
  if (!supplied || !safeEqual(supplied, configured)) {
    throw httpError(403, "رمز التحقق لرابط Webhook غير صالح", "Invalid SMS webhook verification token");
  }
}

function normalizeTaqnyatStatus(raw: unknown): string {
  const value = String(raw || "").trim().toLowerCase();
  if (["delivered", "delivrd", "sent", "success", "1", "200"].includes(value)) return "delivered";
  if (["failed", "undelivered", "undeliv", "rejected", "expired", "error"].includes(value)) return "failed";
  if (["accepted", "queued", "pending", "enroute"].includes(value)) return "accepted";
  return value ? value.slice(0, 40) : "received";
}

export function createSmsWebhook(db: Database) {
  const router = Router();

  router.get("/", endpoint(async (req, res) => {
    verifyOptionalSmsToken(req);
    const challenge = typeof req.query.challenge === "string" ? req.query.challenge.slice(0, 200) : null;
    if (challenge) {
      res.type("text/plain").send(challenge);
      return;
    }
    res.json({
      ok: true,
      channel: "sms",
      provider: "taqnyat",
      environment: process.env.NODE_ENV === "production" ? "production" : "development",
    });
  }));

  router.post("/", endpoint(async (req, res) => {
    verifyOptionalSmsToken(req);
    const payload: Record<string, unknown> =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};

    if (!(await smsSchemaReady(db))) {
      res.status(202).json({ received: true, stored: false });
      return;
    }

    const providerId = String(payload.messageId ?? payload.msgId ?? payload.id ?? "").trim() || null;
    const rawStatus = payload.status ?? payload.dlrStatus ?? payload.deliveryStatus;
    const rawBody = String(payload.body ?? payload.message ?? payload.text ?? "").trim();
    const rawPhone = String(payload.from ?? payload.sender ?? payload.recipient ?? payload.to ?? payload.phone ?? "").trim();
    const phone = normalizeWhatsAppPhone(rawPhone) || rawPhone.slice(0, 40) || "unknown";
    const errorCode = payload.errorCode ? String(payload.errorCode).slice(0, 60) : null;

    // Delivery status update for an existing outbound SMS
    if (providerId && rawStatus && !rawBody) {
      const normalizedStatus = normalizeTaqnyatStatus(rawStatus);
      const updated = await db.query(
        `UPDATE notification_sms_messages
         SET status = $1, error_code = COALESCE($2, error_code), updated_at = clock_timestamp()
         WHERE provider_id = $3 AND direction = 'outbound'
         RETURNING id`,
        [normalizedStatus, errorCode, providerId],
      );
      if (updated.rows.length > 0) {
        res.json({ received: true, updated: updated.rows.length });
        return;
      }
    }

    // Inbound SMS message (or unmatched DLR stored for audit)
    await db.query(
      `INSERT INTO notification_sms_messages
         (direction, provider, provider_id, sender_name, phone, body, status, error_code, raw_payload)
       VALUES ('inbound', 'taqnyat', $1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        providerId,
        typeof payload.sender === "string" ? payload.sender.slice(0, 40) : null,
        phone,
        rawBody || (rawStatus ? `[DLR] ${String(rawStatus)}` : ""),
        rawBody ? "received" : normalizeTaqnyatStatus(rawStatus),
        errorCode,
        JSON.stringify(payload),
      ],
    );
    res.json({ received: true, stored: true });
  }));

  return router;
}
