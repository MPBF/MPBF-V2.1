import { Router } from "express";
import { z } from "zod";
import { requireAnyPermission } from "../auth";
import { pool } from "../db";
import { audit, endpoint, httpError, transaction, type Database } from "../integrations/common";
import { encryptCredential, normalizeWhatsAppPhone } from "../integrations/security";
import { MESSAGE_STATUSES } from "../../shared/notifications";
import { WHATSAPP_PERMISSIONS } from "../../shared/internal-notifications";
import { createInternalNotificationsRouter } from "./internal";
import { graphCall, providerError, type GraphCall } from "./provider";
import { enqueueMessages, messageProjection, previewMessage, readSettings, requireConfigured, saveTemplate, sendInput, settingsView, syncTemplates } from "./service";
import { environmentAppSecret, hasAppSecret } from "./app-secret";
import { environmentVerifyToken, hasVerifyToken } from "./verify-token";
import { readAttendanceSettings, saveAttendanceSettings } from "./attendance";
import { readAttendanceReadiness } from "./attendance-readiness";
import { readArchive, archiveOutbound } from "./archive";
import { readPrimaryMedia, requireArchiveSchema, synchronizeWhatsAppArchive, whatsappRuntimeStatus } from "./bridge";
import { mediaPolicy, readStoredMedia, sendMedia, type PrivateMediaStore } from "./media";
import { saveVariableMapping, templateMappings, variableOptions } from "./template-variables";
import { invalidateBindings, listTemplates, reconcileBindings, saveBinding } from "./template-bindings";

const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  search: z.string().trim().max(100).default(""),
});
const numericId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const manage = requireAnyPermission("manage_whatsapp", "admin");
const send = requireAnyPermission("send_notifications", "manage_whatsapp", "admin");
export function createNotificationsRouter(db: Database = pool as unknown as Database, graph: GraphCall = graphCall,
  mediaStore?: PrivateMediaStore) {
  const router = Router();
  router.use("/internal", createInternalNotificationsRouter(db));
  router.use(requireAnyPermission(...WHATSAPP_PERMISSIONS));
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/overview", endpoint(async (_req, res) => {
    const [messages, consents, templates, settings] = await Promise.all([
      db.query("SELECT status,count(*)::int AS count FROM notification_messages GROUP BY status"),
      db.query(`SELECT count(*)::int AS count FROM notification_consents c JOIN users u ON u.id=c.user_id
        WHERE c.consented AND u.status='active'`),
      db.query("SELECT count(*)::int AS count FROM notification_templates WHERE status='APPROVED' AND supported"),
      readSettings(db),
    ]);
    res.json({ counts: Object.fromEntries(messages.rows.map(r => [r.status, r.count])),
      total: messages.rows.reduce((sum, r) => sum + r.count, 0), opted_in_users: consents.rows[0].count,
      approved_templates: templates.rows[0].count, channels: { whatsapp: settings.enabled, sms: false, internal: true } });
  }));
  router.get("/settings", endpoint(async (_req, res) => res.json(settingsView(await readSettings(db)))));
  router.get("/whatsapp/status", endpoint(async (_req,res) => res.json(await whatsappRuntimeStatus(db))));
  router.get("/whatsapp/media-policy",endpoint(async (_req,res) => res.json(await mediaPolicy(db))));
  router.get("/whatsapp/history/:id/attachment",endpoint(async (req,res) => {
    await requireArchiveSchema(db);
    const id = z.string().regex(/^[1-9]\d{0,17}$/).parse(req.params.id);
    const settings = await readSettings(db);
    const row = (await db.query(`SELECT archive_key FROM notification_whatsapp_archive
      WHERE id=$1 AND superseded_by IS NULL AND phone_number_id=$2`,[id,settings.phone_number_id])).rows[0];
    if (!row) throw httpError(404,"المرفق غير موجود","Attachment not found");
    sendMedia(res,process.env.NODE_ENV === "production"
      ? await readStoredMedia(db,row.archive_key,mediaStore)
      : await readPrimaryMedia(row.archive_key));
  }));
  router.get("/whatsapp/history", endpoint(async (req,res) => {
    await requireArchiveSchema(db);
    const {limit,offset,search} = page.parse(req.query);
    const direction = z.enum(["all","inbound","outbound"]).parse(req.query.direction ?? "all");
    await archiveOutbound(db);
    res.json(await readArchive(db,limit,offset,search,direction));
  }));
  router.post("/whatsapp/sync",manage,endpoint(async (_req,res) => {
    await requireArchiveSchema(db);
    await archiveOutbound(db);
    res.json(await synchronizeWhatsAppArchive(db));
  }));
  router.get("/attendance", endpoint(async (_req, res) => res.json(await readAttendanceSettings(db))));
  router.get("/attendance/readiness", endpoint(async (req, res) => {
    const { limit, offset, search } = page.extend({limit:z.coerce.number().int().min(1).max(25).default(25)}).parse(req.query);
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value =>
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value
    ).parse(req.query.date ?? new Date(Date.now()+10800000).toISOString().slice(0,10));
    res.json(await readAttendanceReadiness(db,date,limit,offset,search));
  }));
  router.put("/attendance", manage, endpoint(async (req, res) => {
    res.json(await saveAttendanceSettings(db, req.user!.id, req.body));
  }));
  router.put("/settings", manage, endpoint(async (req, res) => {
    const input = z.object({
      waba_id: z.string().regex(/^\d{0,40}$/), phone_number_id: z.string().regex(/^\d{0,40}$/),
      graph_version: z.string().regex(/^v\d{2}\.0$/), enabled: z.boolean(),
      app_secret: z.string().min(16).max(500).optional(), verify_token: z.string().min(16).max(500).optional(),
    }).strict().parse(req.body);
    if (input.app_secret && environmentAppSecret())
      throw httpError(409, "سر التطبيق مُدار من META_APP_SECRET؛ عدّله من أسرار المشروع واترك هذا الحقل فارغًا",
        "The app secret is managed by META_APP_SECRET; update project secrets and leave this field blank");
    if (input.verify_token && environmentVerifyToken())
      throw httpError(409, "رمز التحقق مُدار من META_VERIFY_TOKEN؛ عدّله من أسرار المشروع واترك هذا الحقل فارغًا",
        "The verify token is managed by META_VERIFY_TOKEN; update project secrets and leave this field blank");
    const result = await transaction(db, async tx => {
      const current = await readSettings(tx, true);
      if ((current.phone_number_id !== input.phone_number_id || current.waba_id !== input.waba_id)
        && (await tx.query("SELECT id FROM notification_messages WHERE status IN('queued','sending','unknown') LIMIT 1")).rows.length)
        throw httpError(409, "ألغِ الرسائل المعلقة وراجع الرسائل غير المؤكدة قبل تغيير حساب الإرسال", "Cancel queued messages and review uncertain sends before changing the sender account");
      const appSecret = input.app_secret ? encryptCredential(input.app_secret, "whatsapp:app_secret") : current.app_secret_ciphertext;
      const verifyToken = input.verify_token ? encryptCredential(input.verify_token, "whatsapp:verify_token") : current.verify_token_ciphertext;
      if (input.enabled && (!input.waba_id || !input.phone_number_id || !hasAppSecret({ app_secret_ciphertext: appSecret }) || !hasVerifyToken({ verify_token_ciphertext: verifyToken })))
        throw httpError(400, "أكمل معرفات الحساب وأسرار إشعارات التسليم قبل تفعيل الإرسال", "Configure the account IDs and webhook credentials before enabling sending");
      const { rows } = await tx.query(`UPDATE notification_settings SET waba_id=$1,phone_number_id=$2,graph_version=$3,
        enabled=$4,app_secret_ciphertext=$5,verify_token_ciphertext=$6,updated_at=clock_timestamp() WHERE id=1 RETURNING *`,
      [input.waba_id, input.phone_number_id, input.graph_version, input.enabled, appSecret, verifyToken]);
      if (current.waba_id !== input.waba_id || current.phone_number_id !== input.phone_number_id) {
        await tx.query("UPDATE notification_templates SET status='STALE',synced_at=clock_timestamp()");
        await invalidateBindings(tx);
      }
      await audit(tx, req.user!.id, "whatsapp.settings_updated", "whatsapp");
      return settingsView(rows[0]);
    });
    res.json(result);
  }));
  router.post("/connection/test", manage, endpoint(async (_req, res) => {
    const s = await readSettings(db); requireConfigured(s);
    try {
      const data = await graph(`/${s.graph_version}/${s.waba_id}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`);
      const phone = data.data?.find((p: any) => String(p.id) === s.phone_number_id);
      if (!phone) throw httpError(409, "الرقم لا يتبع حساب واتساب المحدد", "The phone number does not belong to the configured WhatsApp account");
      res.json({ ok: true, phone: { id: phone.id, display_phone_number: phone.display_phone_number, verified_name: phone.verified_name } });
    } catch (error: any) { throw error.status ? error : providerError(error); }
  }));
  router.get("/templates", endpoint(async (_req, res) => {
    res.json({ rows: await templateMappings(db, await listTemplates(db)) });
  }));
  router.put("/templates/:id/binding", manage, endpoint(async (req, res) => {
    res.json(await saveBinding(db, req.user!.id, numericId.parse(req.params.id), req.body));
  }));
  router.put("/templates/:id/variables", manage, endpoint(async (req, res) =>
    res.json(await saveVariableMapping(db, req.user!.id, numericId.parse(req.params.id), req.body))));
  router.get("/variables/options", send, endpoint(async (req, res) => {
    const input = z.object({
      kind: z.enum(["customer", "order", "production"]), search: z.string().trim().max(100).default(""),
      language: z.enum(["ar", "en"]).default("ar"),
    }).strict().parse(req.query);
    res.json(await variableOptions(db, input.kind, input.search, input.language, req.user!.permissions || []));
  }));
  router.post("/templates/sync", manage, endpoint(async (req, res) => {
    let count: number;
    try { count = await syncTemplates(db, graph); } catch (error: any) { throw error.status ? error : providerError(error); }
    await audit(db, req.user!.id, "whatsapp.templates_synced", "whatsapp");
    res.json({ count });
  }));
  router.post("/templates", manage, endpoint(async (req, res) => {
    const input = z.object({
      name: z.string().regex(/^[a-z0-9_]{1,100}$/), language: z.string().regex(/^[a-z]{2}(?:_[A-Z]{2})?$/),
      category: z.enum(["UTILITY", "MARKETING"]), body: z.string().trim().min(1).max(1024),
    }).strict().parse(req.body);
    const parameters = [...new Set([...input.body.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1])))].sort((a, b) => a - b);
    if (parameters.some((v, i) => v !== i + 1) || parameters.length > 20 || /^\{\{|\}\}$/.test(input.body)
      || /\{\{[^\d}]/.test(input.body))
      throw httpError(400, "استخدم متغيرات رقمية متسلسلة داخل نص ثابت", "Use sequential numeric parameters surrounded by fixed text");
    const s = await readSettings(db); requireConfigured(s);
    const components = [{ type: "BODY", text: input.body, ...(parameters.length
      ? { example: { body_text: [parameters.map(n => `Example ${n}`)] } } : {}) }];
    let data: any;
    try { data = await graph(`/${s.graph_version}/${s.waba_id}/message_templates`, { method: "POST", body: { ...input, body: undefined, components } }); }
    catch (error) { throw providerError(error); }
    await transaction(db, async tx => {
      await saveTemplate(tx, { ...input, id: data.id, status: data.status ?? "PENDING", components });
      await reconcileBindings(tx);
    });
    await audit(db, req.user!.id, "whatsapp.template_submitted", `template:${input.name}`);
    res.status(201).json({ id: data.id, status: data.status ?? "PENDING" });
  }));
  router.get("/sections", endpoint(async (_req, res) => {
    res.json({ rows: (await db.query("SELECT id,name,name_ar FROM sections ORDER BY name LIMIT 500")).rows });
  }));
  router.get("/recipients", endpoint(async (req, res) => {
    const { limit, offset, search } = page.parse(req.query);
    const section = z.string().max(30).optional().parse(req.query.section_id);
    const conditions = `u.status='active' AND ($1='' OR concat_ws(' ',u.display_name,u.display_name_ar,u.username,u.phone) ILIKE $2)
      AND ($3::text IS NULL OR u.section_id=$3)`;
    const args = [search, `%${search}%`, section || null];
    const { rows } = await db.query(`SELECT u.id,COALESCE(u.display_name,u.username,u.id::text) AS name,
      u.display_name_ar AS name_ar,u.username,u.phone,u.section_id,s.name AS section_name,s.name_ar AS section_name_ar,
      COALESCE(c.consented,false) AS consented,c.consented_at,c.phone AS consent_phone
      FROM users u LEFT JOIN sections s ON s.id=u.section_id LEFT JOIN notification_consents c ON c.user_id=u.id
      WHERE ${conditions} ORDER BY u.id LIMIT $4 OFFSET $5`, [...args, limit, offset]);
    const total = (await db.query(`SELECT count(*)::int AS count FROM users u WHERE ${conditions}`, args)).rows[0].count;
    res.json({ rows: rows.map(r => ({ ...r, consented: r.consented && !!normalizeWhatsAppPhone(r.phone)
      && r.consent_phone === normalizeWhatsAppPhone(r.phone), consent_phone: undefined })), total });
  }));
  router.patch("/recipients/:id/consent", manage, endpoint(async (req, res) => {
    const userId = numericId.parse(req.params.id), input = z.object({ consented: z.boolean() }).strict().parse(req.body);
    await transaction(db, async tx => {
      const { rows } = await tx.query("SELECT phone FROM users WHERE id=$1 AND status='active' FOR SHARE", [userId]);
      if (!rows.length) throw httpError(404, "المستخدم غير موجود", "User not found");
      const phone = normalizeWhatsAppPhone(rows[0].phone);
      if (input.consented && !phone) throw httpError(400, "أضف رقم هاتف صالحًا للمستخدم أولًا", "Set a valid user phone number first");
      await tx.query(`INSERT INTO notification_consents(user_id,consented,phone,consented_at,recorded_by)
        VALUES($1,$2,$3,CASE WHEN $2 THEN clock_timestamp() ELSE NULL END,$4)
        ON CONFLICT(user_id) DO UPDATE SET consented=EXCLUDED.consented,phone=EXCLUDED.phone,
        consented_at=EXCLUDED.consented_at,recorded_by=EXCLUDED.recorded_by,updated_at=clock_timestamp()`,
      [userId, input.consented, phone, req.user!.id]);
      await audit(tx, req.user!.id, input.consented ? "whatsapp.consent_recorded" : "whatsapp.consent_withdrawn", `user:${userId}`);
    });
    res.json({ success: true });
  }));
  router.post("/messages/preview", send, endpoint(async (req, res) => res.json(await previewMessage(db, sendInput.parse(req.body), false,
    { id: req.user!.id, permissions: req.user!.permissions || [] }))));
  router.post("/messages", send, endpoint(async (req, res) => {
    const input = sendInput.extend({ request_id: z.string().uuid(), confirmed: z.literal(true) }).parse(req.body);
    const { request_id, confirmed, ...message } = input;
    try {
      res.status(202).json(await enqueueMessages(db, req.user!.id, request_id, message, req.user!.permissions || []));
    } catch (error: any) {
      if (!error.previewRequired) throw error;
      res.status(409).json({ code: "PREVIEW_REQUIRED",
        message: "تغيرت بيانات المعاينة أو انتهت صلاحيتها؛ لم تُجدول أي رسالة. أعد المعاينة ثم أكد الإرسال.",
        message_en: "Preview data changed or expired; no messages were queued. Preview again before confirming send." });
    }
  }));
  router.get("/messages", endpoint(async (req, res) => {
    const { limit, offset, search } = page.parse(req.query);
    const status = z.enum(MESSAGE_STATUSES).optional().parse(req.query.status || undefined);
    const where = "($1::text IS NULL OR status=$1) AND ($2='' OR concat_ws(' ',recipient_name,phone,template_name) ILIKE $3)";
    const args = [status ?? null, search, `%${search}%`];
    const rows = (await db.query(`SELECT ${messageProjection} FROM notification_messages WHERE ${where} ORDER BY id DESC LIMIT $4 OFFSET $5`, [...args, limit, offset])).rows;
    const total = (await db.query(`SELECT count(*)::int AS count FROM notification_messages WHERE ${where}`, args)).rows[0].count;
    res.json({ rows, total });
  }));
  for (const action of ["retry", "cancel"] as const) router.post(`/messages/:id/${action}`, send, endpoint(async (req, res) => {
    const messageId = numericId.parse(req.params.id);
    await transaction(db, async tx => {
      const condition = action === "retry" ? "status='failed' AND retryable" : "status='queued'";
      const { rows } = await tx.query(`UPDATE notification_messages SET status=$2::varchar,error_code=NULL,retryable=false,
        provider_id=CASE WHEN $2::varchar='queued' THEN NULL ELSE provider_id END,updated_at=clock_timestamp()
        WHERE id=$1 AND ${condition} RETURNING id`, [messageId, action === "retry" ? "queued" : "cancelled"]);
      if (!rows.length) throw httpError(409, "حالة الرسالة لا تسمح بهذا الإجراء", "The message state does not allow this action");
      await audit(tx, req.user!.id, `whatsapp.message_${action}`, `message:${messageId}`);
    });
    res.json({ success: true });
  }));
  return router;
}
