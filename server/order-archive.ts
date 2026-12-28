import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { pool } from "./db";
import { requirePermission } from "./auth";
import { transaction, type Database, type Queryable } from "./integrations/common";

/** SQL condition: the production order referenced by this column belongs to a visible (not archived) order. */
export const activeProduction = (column: string) => `NOT EXISTS(SELECT 1 FROM production_orders ax JOIN orders ao ON ao.id=ax.order_id
  WHERE ax.id=${column} AND ao.archived_at IS NOT NULL)`;

export const ARCHIVED_MESSAGE = ["الطلب مؤرشف؛ ألغِ أرشفته أولاً", "This order is archived; restore it first"] as const;
const archivedReply = (res: Response) => res.status(409).json({ message: ARCHIVED_MESSAGE[0], message_en: ARCHIVED_MESSAGE[1] });

export async function setOrdersArchived(ids: number[], archived: boolean, actorId: number, db: Database = pool as unknown as Database) {
  return transaction(db, async tx => {
    const { rows } = await tx.query("SELECT id,archived_at FROM orders WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [ids]);
    if (rows.length !== ids.length) return null;
    const changed = rows.filter(row => Boolean(row.archived_at) !== archived).map(row => row.id);
    if (!changed.length) return { changed: 0 };
    if (archived) {
      // Same lock order as production writes (order, then production orders), so a running save finishes first.
      await tx.query("SELECT id FROM production_orders WHERE order_id=ANY($1::int[]) ORDER BY id FOR UPDATE", [changed]);
      await tx.query("UPDATE orders SET archived_at=now(),archived_by=$2 WHERE id=ANY($1::int[])", [changed, actorId]);
      // Stopped work leaves the machine queues; it is queued again by hand after restoring.
      await tx.query("DELETE FROM factory_queues WHERE production_order_id IN (SELECT id FROM production_orders WHERE order_id=ANY($1::int[]))", [changed]);
    } else await tx.query("UPDATE orders SET archived_at=NULL,archived_by=NULL WHERE id=ANY($1::int[])", [changed]);
    return { changed: changed.length };
  });
}

export async function listArchivedOrders(search: string, db: Queryable = pool as unknown as Queryable) {
  const { rows } = await db.query(`SELECT o.id,o.order_number,o.status,o.created_at,o.archived_at,c.name customer_name,c.name_ar customer_name_ar,
      u.display_name archived_by_name,u.display_name_ar archived_by_name_ar,
      count(p.id)::int production_orders,COALESCE(sum(p.quantity_kg),0)::text quantity_kg
    FROM orders o LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN users u ON u.id=o.archived_by
      LEFT JOIN production_orders p ON p.order_id=o.id
    WHERE o.archived_at IS NOT NULL AND ($1='' OR concat_ws(' ',o.order_number,c.name,c.name_ar) ILIKE '%'||$1||'%')
    GROUP BY o.id,c.id,u.id ORDER BY o.archived_at DESC,o.id DESC LIMIT 500`, [search.replace(/[\\%_]/g, "\\$&")]);
  return rows;
}

const write = requirePermission("manage_orders", "admin");
const ids = z.object({ ids: z.array(z.number().int().positive().max(2147483647)).min(1).max(100)
  .refine(list => new Set(list).size === list.length) }).strict();

export const orderArchiveRouter = Router();
orderArchiveRouter.get("/orders/archive", write, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  listArchivedOrders(String(req.query.search ?? "").trim().slice(0, 100)).then(rows => res.json(rows)).catch(next);
});
for (const [path, archived] of [["/orders/archive", true], ["/orders/unarchive", false]] as const) {
  orderArchiveRouter.post(path, write, async (req, res, next) => {
    try {
      const result = await setOrdersArchived(ids.parse(req.body).ids, archived, req.user!.id);
      if (!result) return res.status(404).json({ message: "أحد الطلبات غير موجود؛ لم يتغير شيء", message_en: "An order was not found; nothing changed" });
      res.json(result);
    } catch (error) { next(error); }
  });
}

async function isArchived(kind: "orders" | "production-orders", id: number) {
  const { rows } = await pool.query(kind === "orders" ? "SELECT 1 FROM orders WHERE id=$1 AND archived_at IS NOT NULL"
    : "SELECT 1 FROM production_orders p JOIN orders o ON o.id=p.order_id WHERE p.id=$1 AND o.archived_at IS NOT NULL", [id]);
  return rows.length > 0;
}
/** Every by-ID order or production-order request is refused while archived, whatever the method. */
export function blockArchived(kind: "orders" | "production-orders") {
  return (req: Request, res: Response, next: NextFunction) => {
    const id = Number(req.params.id);
    if (!req.user || !Number.isInteger(id) || id <= 0 || id > 2147483647) return next();
    isArchived(kind, id).then(found => found ? archivedReply(res) : next()).catch(next);
  };
}
orderArchiveRouter.use("/orders/:id", blockArchived("orders"));
orderArchiveRouter.use("/production-orders/:id", blockArchived("production-orders"));
orderArchiveRouter.post("/production-orders", (req, res, next) => {
  const id = Number(req.body?.order_id);
  if (!req.user || !Number.isInteger(id) || id <= 0 || id > 2147483647) return next();
  isArchived("orders", id).then(found => found ? archivedReply(res) : next()).catch(next);
});
