import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { NOTIFICATION_PARAMETER_SOURCES } from "../../shared/notifications";
import { audit, httpError, transaction, type Database, type Queryable } from "../integrations/common";

export const bindingInput = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  sources: z.array(z.enum(NOTIFICATION_PARAMETER_SOURCES)).max(20),
}).strict();

// Examples and provider timestamps do not change the template structure.
export function templateRevision(t: any): string {
  return createHash("sha256").update(JSON.stringify([
    t.meta_id, t.name, t.language, t.status, t.supported, t.body, t.parameter_count,
    // BODY is already represented by body/count; legacy rows may omit its component.
    (t.components ?? []).filter((c: any) => c.type !== "BODY")
      .map((c: any) => [c.type, c.format ?? null, c.text ?? null]),
  ])).digest("hex");
}
export async function bindingsAvailable(db: Queryable) {
  return !!(await db.query("SELECT to_regclass('notification_template_bindings') AS binding_table")).rows[0]?.binding_table;
}
export async function listTemplates(db: Queryable) {
  const available = await bindingsAvailable(db);
  const bindings = available
    ? new Map((await db.query("SELECT * FROM notification_template_bindings")).rows.map(b => [b.template_id, b]))
    : new Map();
  return (await db.query("SELECT * FROM notification_templates ORDER BY name,language LIMIT 3000")).rows.map(t => {
    const revision = templateRevision(t), b = bindings.get(t.id);
    const needsReview = !!b && (b.needs_review || b.revision !== revision || t.status !== "APPROVED" || !t.supported);
    const { components: _components, ...view } = t;
    return { ...view, revision, binding_available: available, parameter_binding: b ? {
      sources: needsReview ? [] : b.sources, needs_review: needsReview, updated_at: b.updated_at,
    } : null };
  });
}
export async function invalidateBindings(db: Queryable) {
  if (await bindingsAvailable(db))
    await db.query("UPDATE notification_template_bindings SET needs_review=true WHERE NOT needs_review");
  if ((await db.query("SELECT to_regclass('notification_template_variables') AS relation")).rows[0]?.relation)
    await db.query("UPDATE notification_template_variables SET template_signature=''");
}
export async function reconcileBindings(db: Queryable) {
  if ((await db.query("SELECT to_regclass('notification_template_variables') AS relation")).rows[0]?.relation) {
    const rows = (await db.query(`SELECT t.*,v.template_signature AS saved_signature FROM notification_templates t
      JOIN notification_template_variables v ON v.template_id=t.id WHERE v.template_signature<>''`)).rows;
    for (const t of rows) {
      if (t.status !== "APPROVED" || !t.supported || templateRevision(t) !== t.saved_signature)
        await db.query("UPDATE notification_template_variables SET template_signature='' WHERE template_id=$1", [t.id]);
    }
  }
  if (!await bindingsAvailable(db)) return;
  const rows = (await db.query(`SELECT t.*,b.revision AS binding_revision FROM notification_templates t
    JOIN notification_template_bindings b ON b.template_id=t.id WHERE NOT b.needs_review`)).rows;
  for (const t of rows) {
    if (t.status !== "APPROVED" || !t.supported || templateRevision(t) !== t.binding_revision)
      await db.query("UPDATE notification_template_bindings SET needs_review=true WHERE template_id=$1", [t.id]);
  }
}
export async function saveBinding(db: Database, actor: number, templateId: number, value: unknown) {
  const input = bindingInput.parse(value);
  return transaction(db, async tx => {
    if (!await bindingsAvailable(tx))
      throw httpError(503, "حفظ الربط غير جاهز؛ يلزم تطبيق الترحيل المعتمد", "Binding storage is not ready; apply the approved migration");
    const t = (await tx.query("SELECT * FROM notification_templates WHERE id=$1 FOR UPDATE", [templateId])).rows[0];
    if (!t) throw httpError(404, "القالب غير موجود", "Template not found");
    if (t.status !== "APPROVED" || !t.supported || templateRevision(t) !== input.revision)
      throw httpError(409, "تغير القالب؛ أعد تحميله وراجع الربط", "The template changed; reload and review its binding");
    if (input.sources.length !== t.parameter_count)
      throw httpError(400, "اختر مصدرًا لكل متغير", "Choose a source for every parameter");
    await tx.query(`INSERT INTO notification_template_bindings(template_id,sources,revision,updated_by)
      VALUES($1,$2::jsonb,$3,$4) ON CONFLICT(template_id) DO UPDATE SET sources=EXCLUDED.sources,
      revision=EXCLUDED.revision,needs_review=false,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [templateId, JSON.stringify(input.sources), input.revision, actor]);
    // The current Templates editor and legacy three-field clients share the same
    // saved source choice when the richer variable schema has been installed.
    if ((await tx.query("SELECT to_regclass('notification_template_variables') AS relation")).rows[0]?.relation)
      await tx.query(`INSERT INTO notification_template_variables(template_id,template_signature,sources,revision,updated_by)
        VALUES($1,$2,$3::jsonb,$4,$5) ON CONFLICT(template_id) DO UPDATE SET
        template_signature=EXCLUDED.template_signature,sources=EXCLUDED.sources,revision=EXCLUDED.revision,
        updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
      [templateId, input.revision, JSON.stringify(input.sources), randomUUID(), actor]);
    // Only field identifiers, never resolved employee data, enter the audit resource.
    await audit(tx, actor, "whatsapp.template_binding_saved",
      `template:${templateId}:${t.language}:${input.sources.join(",")}`);
    return { success: true };
  });
}
