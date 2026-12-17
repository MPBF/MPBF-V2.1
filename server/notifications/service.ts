import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { normalizeWhatsAppPhone } from "../integrations/security";
import { describeTemplate, providerError, type GraphCall } from "./provider";
import { environmentAppSecret, hasAppSecret } from "./app-secret";
import { environmentVerifyToken, hasVerifyToken } from "./verify-token";
import { NOTIFICATION_PARAMETER_SOURCES } from "../../shared/notifications";
import { dateValue, parameterText, templateMappings, variableValue } from "./template-variables";
import { resolveVariableValues } from "./variable-resolver";
import { confirmVariablePreview, readVariablePreview } from "./variable-preview";
import { reconcileBindings, templateRevision } from "./template-bindings";

export const sendInput = z.object({
  template_revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  template_id: z.number().int().positive(), user_ids: z.array(z.number().int().positive()).min(1).max(50)
    .refine(v => new Set(v).size === v.length, "Select distinct users"),
  // Literal values remain supported for existing attendance automation callers.
  // Field references are resolved from authoritative recipient records, never client data.
  parameters: z.array(z.union([parameterText,
    z.object({ source: z.enum(NOTIFICATION_PARAMETER_SOURCES) }).strict()])).max(20),
  variable_values: z.array(variableValue).max(20).optional(),
  mapping_revision: z.string().uuid().optional(),
  attendance_date: dateValue.optional(),
  preview_token: z.string().max(2048).optional(),
  category: z.enum(["administrative", "attendance", "account"]),
}).strict();
export const messageProjection = `id,batch_id,user_id,recipient_name,phone,template_name,language,body,category,
  status,error_code,retryable,attempts,created_at,updated_at`;
export async function readSettings(db: Queryable, lock = false) {
  let result: Awaited<ReturnType<Queryable["query"]>>;
  try {
    result = await db.query(`SELECT * FROM notification_settings WHERE id=1${lock ? " FOR UPDATE" : ""}`);
  } catch (error) {
    // PostgreSQL undefined table/column: do not expose driver details or repair
    // the schema here. Other failures must not be misdiagnosed as migrations.
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P01" || code === "42703") {
      throw httpError(503,
        "مخطط إعدادات الإشعارات غير مكتمل؛ على مسؤول مخول التحقق من قاعدة البيانات المستهدفة ومراجعة الترحيل المعتمد قبل تطبيقه. لم تتغير حالة الإرسال",
        "Notification settings schema is incomplete; an authorized administrator must verify the target database and review the approved migration before applying it. Sending state is unchanged");
    }
    throw error;
  }
  const { rows } = result;
  if (!rows[0]) throw httpError(503,
    "صف تهيئة إعدادات الإشعارات مفقود؛ على مسؤول مخول التحقق من قاعدة البيانات المستهدفة ومراجعة خطة تهيئة بيانات معتمدة. لا يُنشأ الصف تلقائيًا ولم تتغير حالة الإرسال",
    "Notification settings initialization row is missing; an authorized administrator must verify the target database and review an approved data-initialization plan. The row is not created automatically and sending state is unchanged");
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
  const rawReason = typeof template.rejected_reason === "string" ? template.rejected_reason.trim() : "";
  const rejectedReason = rawReason && rawReason.toUpperCase() !== "NONE" ? rawReason : null;
  const { rows } = await db.query(`INSERT INTO notification_templates(meta_id,name,language,status,category,body,parameter_count,
    supported,unsupported_reason,rejected_reason,components) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
    ON CONFLICT(name,language) DO UPDATE SET meta_id=EXCLUDED.meta_id,status=EXCLUDED.status,
    category=EXCLUDED.category,body=EXCLUDED.body,parameter_count=EXCLUDED.parameter_count,
    supported=EXCLUDED.supported,unsupported_reason=EXCLUDED.unsupported_reason,
    rejected_reason=EXCLUDED.rejected_reason,components=EXCLUDED.components,synced_at=clock_timestamp()
    RETURNING id`,
  [String(template.id), template.name, template.language, template.status ?? "PENDING", template.category ?? "UTILITY",
    shape.body, shape.parameter_count, shape.supported, shape.unsupported_reason, rejectedReason, JSON.stringify(template.components ?? [])]);
  return rows[0].id as number;
}
export async function syncTemplates(db: Database, graph: GraphCall) {
  const s = await readSettings(db); requireConfigured(s);
  let cursor = "", pages = 0;
  const templates: any[] = [];
  do {
    const data = await graph(`/${s.graph_version}/${s.waba_id}/message_templates?limit=100&fields=id,name,status,language,category,components,parameter_format,rejected_reason${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`);
    if (!Array.isArray(data.data)) throw new Error("Invalid template list");
    templates.push(...data.data);
    cursor = data.paging?.next ? String(data.paging?.cursors?.after ?? "") : "";
    if (data.paging?.next && !cursor) throw new Error("Missing pagination cursor");
    pages++;
    if (pages >= 30 && cursor) throw httpError(409, "عدد القوالب يتجاوز حد المزامنة", "Template synchronization limit exceeded");
  } while (cursor);
  await transaction(db, async tx => {
    // Don't keep a removed or unapproved remote template locally approved.
    const currentIds: number[] = [];
    for (const template of templates) currentIds.push(await saveTemplate(tx, template));
    await tx.query(`UPDATE notification_templates SET status='REMOVED',synced_at=clock_timestamp()
      WHERE NOT (id=ANY($1::int[]))`, [currentIds]);
    await reconcileBindings(tx);
  });
  return templates.length;
}
export async function deleteTemplate(db: Database, graph: GraphCall, actorId: number, templateId: number, localOnly = false) {
  const { rows } = await db.query("SELECT id,meta_id,name,language,status FROM notification_templates WHERE id=$1", [templateId]);
  const template = rows[0];
  if (!template) throw httpError(404, "القالب غير موجود", "Template not found");

  const attendanceRefs = await db.query(
    `SELECT 1 FROM notification_attendance_settings
     WHERE check_in_template=$1 OR check_out_template=$1 OR start_template=$1 OR end_template=$1 LIMIT 1`,
    [templateId],
  ).catch(() => ({ rows: [] }));
  if (attendanceRefs.rows.length) {
    throw httpError(409, "هذا القالب مستخدم حالياً في إعدادات إشعارات الحضور؛ غيّره أولاً قبل الحذف", "This template is used by attendance notification settings; change it before deleting");
  }

  const pendingMsgs = await db.query(
    `SELECT 1 FROM notification_messages WHERE template_name=$1 AND language=$2 AND status IN ('queued','sending') LIMIT 1`,
    [template.name, template.language],
  );
  if (pendingMsgs.rows.length) {
    throw httpError(409, "توجد رسائل قيد الإرسال تستخدم هذا القالب؛ ألغِها أولاً قبل الحذف", "There are queued or sending messages using this template; cancel them first");
  }

  let deletedFromMeta = false;
  const s = await readSettings(db);
  const remoteStatus = String(template.status || "").toUpperCase();
  const shouldDeleteRemote = !localOnly && !!s.waba_id && remoteStatus !== "REMOVED" && remoteStatus !== "STALE";
  if (shouldDeleteRemote) {
    const query = new URLSearchParams({ name: template.name });
    if (template.meta_id) query.set("hsm_id", String(template.meta_id));
    try {
      await graph(`/${s.graph_version}/${s.waba_id}/message_templates?${query.toString()}`, { method: "DELETE" });
      deletedFromMeta = true;
    } catch (error: any) {
      // Code 100 means Meta reports the template does not exist anymore; allow local cleanup.
      if (!(error?.code === "100")) throw error.status ? error : providerError(error);
    }
  }

  await transaction(db, async tx => {
    const { rows: reg } = await tx.query("SELECT to_regclass('notification_template_bindings') IS NOT NULL AS exists");
    if (reg[0]?.exists) {
      await tx.query("DELETE FROM notification_template_bindings WHERE template_id=$1", [templateId]);
    }
    await tx.query("DELETE FROM notification_templates WHERE id=$1", [templateId]);
    await audit(tx, actorId, "whatsapp.template_deleted", `template:${template.name}:${template.language}`);
  });
  return { deleted: true, id: templateId, deleted_from_meta: deletedFromMeta };
}
export async function previewMessage(db: Queryable, input: z.infer<typeof sendInput>, lock = false,
  actor?: { id: number; permissions: string[] }) {
  const { rows: templates } = await db.query(`SELECT * FROM notification_templates WHERE id=$1${lock ? " FOR SHARE" : ""}`, [input.template_id]);
  const template = templates[0];
  if (!template || template.status !== "APPROVED" || !template.supported)
    throw httpError(409, "اختر قالبًا نصيًا مدعومًا ومعتمدًا من Meta", "Select a supported, Meta-approved text template");
  const mapped = input.variable_values !== undefined;
  if (input.template_revision && input.template_revision !== templateRevision(template))
    throw httpError(409, "تغير القالب؛ أعد تحميله وراجع مصادر المتغيرات", "The template changed; reload and review parameter sources");
  if ((mapped ? input.variable_values!.length : input.parameters.length) !== template.parameter_count)
    throw httpError(400, "عدد متغيرات القالب غير صحيح", "Template parameter count does not match");
  let sources: string[] = [];
  const previous = input.preview_token && actor ? readVariablePreview(input.preview_token, actor.id) : undefined;
  const reference = previous ? new Date(previous.at) : new Date();
  if (mapped) {
    if (!actor || input.parameters.length) throw httpError(400, "طلب قيم متغيرات غير صالح", "Invalid variable-values request");
    if (template.parameter_count) {
      const mapping = (await templateMappings(db, [template]))[0].variable_mapping;
      if (!mapping?.valid || mapping.revision !== input.mapping_revision)
        throw httpError(409, "تعيين المتغيرات غير مكتمل أو تغير؛ راجع تبويب القوالب وأعد التحميل", "Variable mapping is missing or changed; review Templates and reload");
      sources = mapping.sources;
    } else if (input.mapping_revision) {
      throw httpError(400, "القالب لا يحتاج تعيين متغيرات", "This template has no variables");
    }
  } else if (input.mapping_revision || input.attendance_date || (input.preview_token && !actor)) {
    throw httpError(400, "طلب قيم متغيرات غير صالح", "Invalid variable-values request");
  } else if (actor && (await templateMappings(db, [template]))[0].variable_mapping) {
    // Automated attendance calls are internal and do not pass a web actor.
    throw httpError(409, "استخدم تعيين المتغيرات المحفوظ وأعد المعاينة", "Use the saved variable mapping and preview again");
  }
  const { rows } = await db.query(`SELECT u.id,u.username,u.display_name,u.display_name_ar,u.phone,u.status,
    ${mapped ? "s.name AS section_name,s.name_ar AS section_name_ar," : ""}
    COALESCE(c.consented,false) AS consented,c.phone AS consent_phone
    FROM users u ${mapped ? "LEFT JOIN sections s ON s.id=u.section_id" : ""} LEFT JOIN notification_consents c ON c.user_id=u.id
    WHERE u.id=ANY($1::int[]) ORDER BY u.id${lock ? " FOR SHARE OF u" : ""}`, [input.user_ids]);
  const resolved = mapped ? await resolveVariableValues(db, sources, input.variable_values!,
    rows.map(u => ({ ...u, normalized_phone: normalizeWhatsAppPhone(u.phone) })), template.language,
    actor!.permissions, reference, input.attendance_date) : null;
  const byId = new Map(rows.map(r => [r.id, r]));
  const recipients = input.user_ids.map(id => {
    const user = byId.get(id), phone = normalizeWhatsAppPhone(user?.phone);
    const consented = user?.consented && phone && phone === user.consent_phone;
    const name = template.language.startsWith("ar")
      ? user?.display_name_ar || user?.display_name || user?.username
      : user?.display_name || user?.username;
    const fields = { recipient_name: name, username: user?.username, phone };
    const parameters = resolved ? resolved.get(id) ?? input.variable_values!.map(() => "") : input.parameters.map(parameter =>
      typeof parameter === "string" ? parameter : fields[parameter.source] ?? "");
    const missing = parameters.some(value => !value.trim());
    const invalid = parameters.some(value => !parameterText.safeParse(value).success);
    const reason = !user ? "USER_NOT_FOUND" : user.status !== "active" ? "USER_INACTIVE"
      : !phone ? "INVALID_PHONE" : !consented ? "CONSENT_REQUIRED" : null;
    const parameterReason = missing ? "MISSING_PARAMETER_DATA" : invalid ? "INVALID_PARAMETER_DATA" : null;
    // A replacement callback preserves literal "$&"/"$1" and never re-interpolates user data.
    const body = String(template.body).replace(/\{\{(\d+)\}\}/g, (_match, n) => parameters[Number(n) - 1]);
    return { id, name: user?.display_name ?? user?.username ?? String(id), name_ar: user?.display_name_ar ?? null,
      phone, eligible: !reason && !parameterReason, reason: reason ?? parameterReason, parameters, body };
  });
  // Retain the summary body for existing clients; per-recipient bodies are authoritative.
  const body = recipients[0]?.body ?? String(template.body);
  const result = { body, recipients, template_name: template.name, language: template.language,
    template_revision: templateRevision(template) };
  return { ...result, ...(actor ? { preview_token: confirmVariablePreview(input, result, actor.id, reference.toISOString(), previous) } : {}) };
}
export async function enqueueMessages(db: Database, actorId: number, requestId: string, input: z.infer<typeof sendInput>,
  permissions: string[] = []) {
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
    if (!input.preview_token)
      throw Object.assign(httpError(409, "عاين الرسائل قبل تأكيد الإرسال", "Preview the messages before confirming send"),
        { previewRequired: true });
    const preview = await previewMessage(tx, input, true, { id: actorId, permissions }).catch(error => {
      // A saved batch was already handled above: these conflicts cannot have queued it.
      if (error.status === 409 || error.status === 400) error.previewRequired = true;
      throw error;
    });
    if (preview.recipients.some(r => !r.eligible))
      throw httpError(409, "يوجد مستلم ببيانات متغيرات ناقصة أو غير صالحة، أو بلا موافقة أو رقم صحيح؛ لم تُجدول أي رسالة", "Some recipients have missing or invalid parameter data, consent, or phone numbers; no messages were queued");
    await tx.query("INSERT INTO notification_batches(id,fingerprint,created_by) VALUES($1,$2,$3)", [requestId, fingerprint, actorId]);
    for (const recipient of preview.recipients) {
      await tx.query(`INSERT INTO notification_messages(batch_id,user_id,recipient_name,phone,template_name,language,parameters,body,category)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`, [requestId, recipient.id, recipient.name, recipient.phone,
        preview.template_name, preview.language, JSON.stringify(recipient.parameters), recipient.body, input.category]);
    }
    await audit(tx, actorId, "whatsapp.batch_queued", `batch:${requestId}`);
    return { batch_id: requestId, queued: preview.recipients.length, duplicate: false };
  });
}
