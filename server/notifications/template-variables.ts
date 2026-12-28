import { activeProduction } from "../order-archive";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { NOTIFICATION_VARIABLES, variableAllowed, type TemplateVariableMapping } from "../../shared/notification-variables";
import { audit, httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { templateRevision } from "./template-bindings";

export const dateValue = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value =>
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
export const parameterText = z.string().min(1).max(1024).refine(v => !!v.trim() && !/[\n\r\t]| {5}/.test(v));
export const variableValue = z.object({
  mode: z.enum(["auto", "manual", "record"]), value: parameterText.optional(),
}).strict();
export const mappingInput = z.object({
  sources: z.array(z.string().max(80)).max(20),
  template_signature: z.string().regex(/^[a-f0-9]{64}$/),
  expected_revision: z.string().uuid().nullable(),
}).strict();
export const definitionFor = (key: string) => NOTIFICATION_VARIABLES.find(v => v.key === key);
export const templateSignature = (t: any): string => t.revision ?? templateRevision(t);
export async function variableSchemaReady(db: Queryable) {
  return !!(await db.query("SELECT to_regclass('notification_template_variables') AS relation")).rows[0]?.relation;
}
export async function templateMappings(db: Queryable, templates: any[]) {
  const mappings = await variableSchemaReady(db)
    ? (await db.query("SELECT template_id,template_signature,sources,revision FROM notification_template_variables WHERE template_id=ANY($1::int[])",
      [templates.map(t => t.id)])).rows : [];
  return templates.map(t => {
    const saved = mappings.find(m => m.template_id === t.id);
    const signature = templateSignature(t);
    const variable_mapping: TemplateVariableMapping | null = saved ? {
      sources: saved.sources, revision: saved.revision, template_signature: saved.template_signature,
      valid: t.status === "APPROVED" && t.supported && saved.template_signature === signature && Array.isArray(saved.sources)
        && saved.sources.length === t.parameter_count && saved.sources.every((s: string) => !!definitionFor(s)),
    } : null;
    return { ...t, template_signature: signature, variable_mapping };
  });
}
export async function saveVariableMapping(db: Database, actor: number, templateId: number, raw: unknown) {
  const input = mappingInput.parse(raw);
  if (!input.sources.every(s => definitionFor(s)))
    throw httpError(400, "مصدر متغير غير مدعوم", "Unsupported variable source");
  if (!await variableSchemaReady(db))
    throw httpError(503, "يلزم تطبيق ترحيل تعيين متغيرات القوالب", "Apply the template-variable migration first");
  return transaction(db, async tx => {
    const t = (await tx.query("SELECT * FROM notification_templates WHERE id=$1 FOR UPDATE", [templateId])).rows[0];
    if (!t) throw httpError(404, "القالب غير موجود", "Template not found");
    if (t.status !== "APPROVED" || !t.supported || t.parameter_count !== input.sources.length || templateSignature(t) !== input.template_signature)
      throw httpError(409, "تغير القالب؛ أعد تحميله وتعيين متغيراته", "Template changed; reload and reassign its variables");
    const current = (await tx.query("SELECT revision FROM notification_template_variables WHERE template_id=$1", [templateId])).rows[0];
    if ((current?.revision ?? null) !== input.expected_revision)
      throw httpError(409, "عدل مستخدم آخر التعيين؛ أعد تحميل القالب", "Another user changed the mapping; reload the template");
    await tx.query(`INSERT INTO notification_template_variables(template_id,template_signature,sources,revision,updated_by)
      VALUES($1,$2,$3::jsonb,$4,$5) ON CONFLICT(template_id) DO UPDATE SET
      template_signature=EXCLUDED.template_signature,sources=EXCLUDED.sources,revision=EXCLUDED.revision,
      updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [templateId, input.template_signature, JSON.stringify(input.sources), randomUUID(), actor]);
    if ((await tx.query("SELECT to_regclass('notification_template_bindings') AS relation")).rows[0]?.relation)
      await tx.query("UPDATE notification_template_bindings SET needs_review=true WHERE template_id=$1", [templateId]);
    await audit(tx, actor, "whatsapp.template_variables_saved", `template:${templateId}`);
    return (await templateMappings(tx, [t]))[0];
  });
}
export function assertVariablePermission(key: string, permissions: readonly string[]) {
  const definition = definitionFor(key);
  if (!definition) throw httpError(400, "متغير غير مدعوم", "Unsupported variable");
  if (!variableAllowed(definition, permissions))
    throw httpError(403, "لا تملك صلاحية الاطلاع على بيانات هذا المتغير", "You cannot access this variable's data");
  return definition;
}

export async function variableOptions(db: Queryable, kind: string, search: string, language: string, permissions: string[]) {
  const ar = language === "ar";
  const first = NOTIFICATION_VARIABLES.find(d => d.record === kind);
  if (!first) throw httpError(400, "نوع سجل غير مدعوم", "Unsupported record type");
  assertVariablePermission(first.key, permissions);
  const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  // SQL identifiers and projections are fixed, never supplied by a client.
  const queries: Record<string, string> = {
    customer: `SELECT id::text,${ar ? "COALESCE(NULLIF(name_ar,''),name)" : "name"} AS label
      FROM customers WHERE concat_ws(' ',name,name_ar,code,id) ILIKE $1 ESCAPE '\\' ORDER BY id LIMIT 30`,
    order: `SELECT id::text,order_number AS label FROM orders
      WHERE archived_at IS NULL AND order_number ILIKE $1 ESCAPE '\\' ORDER BY id DESC LIMIT 30`,
    production: `SELECT id::text,production_order_number AS label FROM production_orders
      WHERE ${activeProduction("production_orders.id")} AND production_order_number ILIKE $1 ESCAPE '\\' ORDER BY id DESC LIMIT 30`,
  };
  return { rows: (await db.query(queries[kind], [pattern])).rows };
}
