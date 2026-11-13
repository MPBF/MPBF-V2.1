import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { normalizeWhatsAppPhone } from "../integrations/security";
import { describeTemplate, type GraphCall } from "./provider";
import { environmentAppSecret, hasAppSecret } from "./app-secret";
import { environmentVerifyToken, hasVerifyToken } from "./verify-token";

export const sendInput = z.object({
  template_id: z.number().int().positive(), user_ids: z.array(z.number().int().positive()).min(1).max(50)
    .refine(v => new Set(v).size === v.length, "Select distinct users"),
  parameters: z.array(z.string().min(1).max(1024).refine(v => !/[\n\r\t]| {5}/.test(v))).max(20),
  category: z.enum(["administrative", "attendance", "account"]),
}).strict();
export const messageProjection = `id,batch_id,user_id,recipient_name,phone,template_name,language,body,category,
  status,error_code,retryable,attempts,created_at,updated_at`;
export async function readSettings(db: Queryable, lock = false) {
  const { rows } = await db.query(`SELECT * FROM notification_settings WHERE id=1${lock ? " FOR UPDATE" : ""}`);
  if (!rows[0]) throw httpError(503, "إعدادات الإشعارات غير جاهزة؛ يلزم تطبيق الترحيل", "Notification schema is not ready; apply the migration");
  return rows[0];
}
export function settingsView(s: any) {
  return {
    waba_id: s.waba_id, phone_number_id: s.phone_number_id, graph_version: s.graph_version, enabled: s.enabled,
    has_app_secret: hasAppSecret(s), has_verify_token: hasVerifyToken(s),
    verify_token_source: environmentVerifyToken() ? "environment" : s.verify_token_ciphertext ? "settings" : null,
    app_secret_source: environmentAppSecret() ? "environment" : s.app_secret_ciphertext ? "settings" : null,
    access_token_source: process.env.META_ACCESS_TOKEN ? "environment" : "connector",
    has_access_token: !!process.env.META_ACCESS_TOKEN,
    webhook_path: "/api/notifications/webhook",
  };
}
export function requireConfigured(s: any) {
  if (!s.waba_id || !s.phone_number_id) throw httpError(409, "أكمل معرف حساب واتساب ومعرف رقم الإرسال", "Configure the WhatsApp account and phone-number IDs");
}
export async function saveTemplate(db: Queryable, template: any) {
  const shape = describeTemplate(template);
  if (!template.id || !template.name || !template.language) throw new Error("Invalid Meta template response");
  await db.query(`INSERT INTO notification_templates(meta_id,name,language,status,category,body,parameter_count,
    supported,unsupported_reason,components) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
    ON CONFLICT(name,language) DO UPDATE SET meta_id=EXCLUDED.meta_id,status=EXCLUDED.status,
    category=EXCLUDED.category,body=EXCLUDED.body,parameter_count=EXCLUDED.parameter_count,
    supported=EXCLUDED.supported,unsupported_reason=EXCLUDED.unsupported_reason,components=EXCLUDED.components,synced_at=clock_timestamp()`,
  [String(template.id), template.name, template.language, template.status ?? "PENDING", template.category ?? "UTILITY",
    shape.body, shape.parameter_count, shape.supported, shape.unsupported_reason, JSON.stringify(template.components ?? [])]);
}
export async function syncTemplates(db: Database, graph: GraphCall) {
  const s = await readSettings(db); requireConfigured(s);
  let cursor = "", pages = 0;
  const templates: any[] = [];
  do {
    const data = await graph(`/${s.graph_version}/${s.waba_id}/message_templates?limit=100&fields=id,name,status,language,category,components,parameter_format${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`);
    if (!Array.isArray(data.data)) throw new Error("Invalid template list");
    templates.push(...data.data);
    cursor = data.paging?.next ? String(data.paging?.cursors?.after ?? "") : "";
    if (data.paging?.next && !cursor) throw new Error("Missing pagination cursor");
    pages++;
    if (pages >= 30 && cursor) throw httpError(409, "عدد القوالب يتجاوز حد المزامنة", "Template synchronization limit exceeded");
  } while (cursor);
  await transaction(db, async tx => {
    // Don't keep a removed or unapproved remote template locally approved.
    await tx.query("UPDATE notification_templates SET status='REMOVED',synced_at=clock_timestamp()");
    for (const template of templates) await saveTemplate(tx, template);
  });
  return templates.length;
}
export async function previewMessage(db: Queryable, input: z.infer<typeof sendInput>, lock = false) {
  const { rows: templates } = await db.query(`SELECT * FROM notification_templates WHERE id=$1${lock ? " FOR SHARE" : ""}`, [input.template_id]);
  const template = templates[0];
  if (!template || template.status !== "APPROVED" || !template.supported)
    throw httpError(409, "اختر قالبًا نصيًا مدعومًا ومعتمدًا من Meta", "Select a supported, Meta-approved text template");
  if (input.parameters.length !== template.parameter_count)
    throw httpError(400, "عدد متغيرات القالب غير صحيح", "Template parameter count does not match");
  const { rows } = await db.query(`SELECT u.id,u.username,u.display_name,u.display_name_ar,u.phone,u.status,
    COALESCE(c.consented,false) AS consented,c.phone AS consent_phone
    FROM users u LEFT JOIN notification_consents c ON c.user_id=u.id
    WHERE u.id=ANY($1::int[]) ORDER BY u.id${lock ? " FOR SHARE OF u" : ""}`, [input.user_ids]);
  const byId = new Map(rows.map(r => [r.id, r]));
  const recipients = input.user_ids.map(id => {
    const user = byId.get(id), phone = normalizeWhatsAppPhone(user?.phone);
    const consented = user?.consented && phone && phone === user.consent_phone;
    const reason = !user ? "USER_NOT_FOUND" : user.status !== "active" ? "USER_INACTIVE"
      : !phone ? "INVALID_PHONE" : !consented ? "CONSENT_REQUIRED" : null;
    return { id, name: user?.display_name ?? user?.username ?? String(id), name_ar: user?.display_name_ar ?? null,
      phone, eligible: !reason, reason };
  });
  const body = String(template.body).replace(/\{\{(\d+)\}\}/g, (_match, n) => input.parameters[Number(n) - 1]);
  return { body, recipients, template_name: template.name, language: template.language };
}
export async function enqueueMessages(db: Database, actorId: number, requestId: string, input: z.infer<typeof sendInput>) {
  const fingerprint = createHash("sha256").update(JSON.stringify({ ...input, user_ids: [...input.user_ids].sort((a, b) => a - b) })).digest("hex");
  return transaction(db, async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`notification-batch:${requestId}`]);
    const { rows: existing } = await tx.query("SELECT fingerprint,created_by FROM notification_batches WHERE id=$1", [requestId]);
    if (existing.length) {
      if (existing[0].fingerprint !== fingerprint || existing[0].created_by !== actorId)
        throw httpError(409, "مفتاح العملية مستخدم لرسالة مختلفة", "This request ID belongs to a different message");
      return { batch_id: requestId, queued: 0, duplicate: true };
    }
    const s = await readSettings(tx, true); requireConfigured(s);
    if (!s.enabled || !hasAppSecret(s) || !hasVerifyToken(s))
      throw httpError(409, "الإرسال غير مفعّل أو لم تكتمل إعدادات إشعارات التسليم", "Sending is disabled or webhook credentials are incomplete");
    const preview = await previewMessage(tx, input, true);
    if (preview.recipients.some(r => !r.eligible))
      throw httpError(409, "يوجد مستلم بلا موافقة صالحة أو رقم صحيح؛ لم تُجدول أي رسالة", "Some recipients lack consent or valid numbers; no messages were queued");
    await tx.query("INSERT INTO notification_batches(id,fingerprint,created_by) VALUES($1,$2,$3)", [requestId, fingerprint, actorId]);
    for (const recipient of preview.recipients) {
      await tx.query(`INSERT INTO notification_messages(batch_id,user_id,recipient_name,phone,template_name,language,parameters,body,category)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`, [requestId, recipient.id, recipient.name, recipient.phone,
        preview.template_name, preview.language, JSON.stringify(input.parameters), preview.body, input.category]);
    }
    await audit(tx, actorId, "whatsapp.batch_queued", `batch:${requestId}`);
    return { batch_id: requestId, queued: preview.recipients.length, duplicate: false };
  });
}
