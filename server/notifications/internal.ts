import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { NOTIFICATION_PERMISSIONS } from "../../shared/notifications";
import { INTERNAL_SEND_PERMISSIONS, notificationDestinations, safeNotificationLink } from "../../shared/internal-notifications";
import { isWarehouseOnlyAccount } from "../../shared/warehouse-access";
import { requireAnyPermission } from "../auth";
import { endpoint, httpError, transaction, type Database } from "../integrations/common";

const id = z.coerce.number().int().positive().max(2147483647);
const sendInput = z.object({
  request_id: z.string().uuid(),
  title: z.string().trim().min(1).max(160).refine(v => !v.includes("\0")),
  body: z.string().trim().min(1).max(4000).refine(v => !v.includes("\0")),
  user_ids: z.array(id).max(500).default([]),
  section_ids: z.array(z.string().trim().min(1).max(30)).max(100).default([]),
  deep_link: z.string().refine(p => notificationDestinations.some(d => d.path === p)).nullable().default(null),
  confirmed: z.literal(true),
}).strict().refine(v => v.user_ids.length + v.section_ids.length > 0);
const pageInput = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(25),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  unread: z.enum(["true", "false"]).default("false"),
});
const unavailable = () => httpError(409, "بعض المستلمين غير نشطين أو لا يملكون صلاحية الإشعارات", "Some recipients are inactive or cannot access notifications");
// Resolve current role permissions when sending: no role IDs or admin-authority bypass.
const recipientsSQL = `SELECT u.id,u.section_id,u.status,r.permissions
  FROM users u LEFT JOIN roles r ON r.id=u.role_id
  WHERE u.id=ANY($1::int[]) OR u.section_id=ANY($2::varchar[]) ORDER BY u.id`;
function grants(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter(v => typeof v === "string");
  if (typeof value === "string") { try { return grants(JSON.parse(value)); } catch { return []; } }
  return [];
}
function eligible(row: any) {
  const p = grants(row.permissions);
  // Preserve the existing warehouse-only two-page policy; do not strand inbox
  // deliveries behind that account's navigation restriction.
  return row.status === "active" && !isWarehouseOnlyAccount({ permissions: p }) &&
    NOTIFICATION_PERMISSIONS.some(g => p.includes(g) || p.includes("*"));
}
export function createInternalNotificationsRouter(db: Database) {
  const router = Router();
  router.use(requireAnyPermission(...NOTIFICATION_PERMISSIONS));
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/unread-count", endpoint(async (req, res) => {
    const result = await db.query("SELECT count(*)::int AS count FROM internal_notifications WHERE user_id=$1 AND read_at IS NULL", [req.user!.id]);
    res.json({ count: result.rows[0].count });
  }));
  router.get("/", endpoint(async (req, res) => {
    const { limit, offset, unread } = pageInput.parse(req.query);
    const filter = "user_id=$1 AND (NOT $2::boolean OR read_at IS NULL)";
    const [list, count] = await Promise.all([
      db.query(`SELECT id,title,body,deep_link,created_at,read_at FROM internal_notifications WHERE ${filter} ORDER BY id DESC LIMIT $3 OFFSET $4`,
        [req.user!.id, unread === "true", limit, offset]),
      db.query(`SELECT count(*)::int AS count FROM internal_notifications WHERE ${filter}`, [req.user!.id, unread === "true"]),
    ]);
    res.json({ rows: list.rows.map(row => ({ ...row, deep_link: safeNotificationLink(row.deep_link, req.user!.permissions ?? []) })), total: count.rows[0].count });
  }));
  router.post("/read-all", endpoint(async (req, res) => {
    // A visible snapshot boundary avoids marking newly arrived notifications as read.
    const { through_id } = z.object({ through_id: id }).strict().parse(req.body);
    await db.query("UPDATE internal_notifications SET read_at=clock_timestamp() WHERE user_id=$1 AND id<=$2 AND read_at IS NULL", [req.user!.id, through_id]);
    res.json({ success: true });
  }));
  router.post("/:id/read", endpoint(async (req, res) => {
    const result = await db.query(`UPDATE internal_notifications SET read_at=COALESCE(read_at,clock_timestamp())
      WHERE user_id=$1 AND id=$2 RETURNING id,read_at`, [req.user!.id, id.parse(req.params.id)]);
    if (!result.rows.length) throw httpError(404, "التنبيه غير موجود", "Notification not found");
    res.json(result.rows[0]);
  }));
  router.delete("/", endpoint(async (req, res) => {
    // Snapshot boundary avoids deleting notifications that arrived after the user loaded the page.
    const { through_id } = z.object({ through_id: id }).strict().parse(req.body);
    const result = await db.query(
      "DELETE FROM internal_notifications WHERE user_id=$1 AND id<=$2 RETURNING id",
      [req.user!.id, through_id],
    );
    res.json({ success: true, deleted: result.rows.length });
  }));
  router.delete("/:id", endpoint(async (req, res) => {
    const result = await db.query(
      "DELETE FROM internal_notifications WHERE user_id=$1 AND id=$2 RETURNING id",
      [req.user!.id, id.parse(req.params.id)],
    );
    if (!result.rows.length) throw httpError(404, "التنبيه غير موجود", "Notification not found");
    res.json({ success: true, id: result.rows[0].id });
  }));
  const send = requireAnyPermission(...INTERNAL_SEND_PERMISSIONS);
  router.get("/targets", send, endpoint(async (req, res) => {
    const { search, section_id, offset } = z.object({
      search: z.string().trim().max(100).default(""), section_id: z.string().max(30).default(""),
      offset: z.coerce.number().int().min(0).max(100000).default(0),
    }).parse(req.query);
    // Internal targeting needs no phone number or external-service consent.
    const roleIds = (await db.query("SELECT id,permissions FROM roles")).rows
      .filter(role => eligible({ ...role, status: "active" })).map(role => role.id);
    const filter = `u.status='active' AND concat_ws(' ',u.display_name,u.display_name_ar,u.username) ILIKE $1
      AND ($2='' OR u.section_id=$2) AND r.id=ANY($3::int[])`;
    const args = [`%${search}%`, section_id, roleIds];
    const [users, total, sections] = await Promise.all([
      db.query(`SELECT u.id,COALESCE(u.display_name,u.username,u.id::text) AS name,u.display_name_ar AS name_ar,u.section_id
        FROM users u JOIN roles r ON r.id=u.role_id WHERE ${filter} ORDER BY u.id LIMIT 200 OFFSET $4`, [...args, offset]),
      db.query(`SELECT count(*)::int AS count FROM users u JOIN roles r ON r.id=u.role_id WHERE ${filter}`, args),
      db.query("SELECT id,name,name_ar FROM sections ORDER BY name LIMIT 500"),
    ]);
    res.json({ rows: users.rows, total: total.rows[0].count, sections: sections.rows });
  }));
  router.post("/", send, endpoint(async (req, res) => {
    const input = sendInput.parse(req.body);
    const normalized = { ...input, user_ids: [...new Set(input.user_ids)].sort((a, b) => a - b), section_ids: [...new Set(input.section_ids)].sort() };
    const fingerprint = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
    const result = await transaction(db, async tx => {
      // One intent commits once even when a response is lost or two tabs retry.
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,121))", [input.request_id]);
      const prior = (await tx.query("SELECT created_by,fingerprint,recipient_count FROM internal_notification_batches WHERE id=$1", [input.request_id])).rows[0];
      if (prior) {
        if (prior.created_by !== req.user!.id || prior.fingerprint !== fingerprint)
          throw httpError(409, "معرّف الإرسال مستخدم لطلب آخر", "Send ID belongs to another request");
        return { delivered: prior.recipient_count, duplicate: true };
      }
      const sections = await tx.query("SELECT id FROM sections WHERE id=ANY($1::varchar[])", [normalized.section_ids]);
      if (sections.rows.length !== normalized.section_ids.length) throw unavailable();
      const rows = (await tx.query(recipientsSQL, [normalized.user_ids, normalized.section_ids])).rows;
      if (normalized.user_ids.some(userId => !rows.some(r => r.id === userId && eligible(r)))) throw unavailable();
      const targets = rows.filter(eligible);
      if (!targets.length || targets.length > 5000) throw httpError(400, "اختر من مستلم واحد إلى 5000 مستلم مؤهل", "Select between 1 and 5000 eligible recipients");
      await tx.query(`INSERT INTO internal_notification_batches(id,created_by,fingerprint,recipient_count) VALUES($1,$2,$3,$4)`,
        [input.request_id, req.user!.id, fingerprint, targets.length]);
      await tx.query(`INSERT INTO internal_notifications(batch_id,user_id,title,body,deep_link)
        SELECT $1,recipient,$3,$4,$5 FROM unnest($2::int[]) AS recipient`,
        [input.request_id, targets.map(r => r.id), input.title, input.body, input.deep_link]);
      return { delivered: targets.length, duplicate: false };
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  }));
  return router;
}
