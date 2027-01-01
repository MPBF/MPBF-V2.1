import { Router, type Request } from "express";
import { requireAuth, requirePermission } from "../auth";
import { pool } from "../db";
import { endpoint, httpError, type Database } from "../integrations/common";
import { salesRoleSql } from "../../shared/sales-representative";
import { isWarehouseOnlyAccount } from "../../shared/warehouse-access";

const MY_ORDERS_PERMISSIONS = ["view_my_orders", "admin"] as const;

function canSwitchRepScope(user: { permissions?: readonly string[] | null }): boolean {
  const perms = user.permissions ?? [];
  return perms.includes("admin") || perms.includes("manage_orders");
}

function riyadhTodayYmd(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
}

function computeDueDate(createdAt: string | Date | null, deliveryDays: number | null, deliveryDate: string | null): {
  due_date: string | null;
  days_remaining: number | null;
} {
  let dueYmd: string | null = null;
  if (deliveryDate) {
    dueYmd = String(deliveryDate).slice(0, 10);
  } else if (createdAt && deliveryDays && Number(deliveryDays) > 0) {
    const base = new Date(createdAt);
    if (Number.isFinite(base.getTime())) {
      const riyadhBase = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(base);
      const [y, m, d] = riyadhBase.split("-").map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d + Number(deliveryDays)));
      dueYmd = dt.toISOString().slice(0, 10);
    }
  }
  if (!dueYmd) return { due_date: null, days_remaining: null };
  const today = riyadhTodayYmd();
  const [ty, tm, td] = today.split("-").map(Number);
  const [dy, dm, dd] = dueYmd.split("-").map(Number);
  const diffMs = Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td);
  return { due_date: dueYmd, days_remaining: Math.round(diffMs / 86_400_000) };
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function pct(done: number, target: number): number {
  if (!Number.isFinite(target) || target <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((done / target) * 100)));
}

export function createMyOrdersRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  router.use(requireAuth);
  router.use((req, res, next) => {
    if (req.user && isWarehouseOnlyAccount(req.user)) {
      return void res.status(403).json({
        message: "ليس لديك صلاحية الوصول إلى صفحة طلباتي",
        message_en: "You do not have permission to access My Orders.",
      });
    }
    res.set("Cache-Control", "private, no-store");
    next();
  });
  router.use(requirePermission(...MY_ORDERS_PERMISSIONS));

  function resolveScope(req: Request): { mode: "mine" | "rep" | "all"; repId: number | null; canSwitch: boolean } {
    const canSwitch = canSwitchRepScope(req.user!);
    if (!canSwitch) return { mode: "mine", repId: req.user!.id, canSwitch: false };
    const rawScope = String(req.query.scope ?? "mine").trim();
    if (rawScope === "all") return { mode: "all", repId: null, canSwitch: true };
    if (rawScope === "rep") {
      const parsed = Number(req.query.rep_id);
      if (Number.isInteger(parsed) && parsed > 0) return { mode: "rep", repId: parsed, canSwitch: true };
    }
    return { mode: "mine", repId: req.user!.id, canSwitch: true };
  }

  router.get("/overview", endpoint(async (req, res) => {
    const { mode, repId, canSwitch } = resolveScope(req);

    // Optional list of sales reps for supervisor/admin switcher
    let salesReps: Array<{ id: number; username: string | null; name: string | null; name_ar: string | null; customers_count: number }> = [];
    if (canSwitch) {
      const repsRes = await db.query(`
        SELECT u.id, u.username, u.display_name AS name, u.display_name_ar AS name_ar,
               COUNT(DISTINCT c.id)::int AS customers_count
        FROM users u
        LEFT JOIN customers c ON c.sales_rep_id = u.id
        LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.status = 'active'
          AND (c.id IS NOT NULL OR ${salesRoleSql("r")})
        GROUP BY u.id, u.username, u.display_name, u.display_name_ar
        ORDER BY customers_count DESC, u.display_name_ar NULLS LAST, u.id ASC
      `).catch(() => ({ rows: [] }));
      salesReps = repsRes.rows as any[];
    }

    const whereClause = mode === "all" ? "o.archived_at IS NULL" : "o.archived_at IS NULL AND (c.sales_rep_id = $1 OR o.created_by = $1)";
    const params = mode === "all" ? [] : [repId];

    // Fetch orders + customer + sales rep
    const ordersRes = await db.query(`
      SELECT
        o.id, o.order_number, o.customer_id, o.delivery_days, o.delivery_date,
        o.status, o.notes, o.created_by, o.created_at,
        c.name AS customer_name, c.name_ar AS customer_name_ar, c.phone AS customer_phone, c.city AS customer_city,
        c.sales_rep_id,
        rep.username AS rep_username, rep.display_name AS rep_name, rep.display_name_ar AS rep_name_ar
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      LEFT JOIN users rep ON rep.id = COALESCE(c.sales_rep_id, o.created_by)
      WHERE ${whereClause}
      ORDER BY o.id DESC
      LIMIT 300
    `, params);

    const orderRows = ordersRes.rows as any[];
    const orderIds = orderRows.map(r => Number(r.id));

    // Fetch customers count for the scoped rep
    const custCountRes = mode === "all"
      ? await db.query("SELECT COUNT(*)::int AS cnt FROM customers WHERE sales_rep_id IS NOT NULL").catch(() => ({ rows: [{ cnt: 0 }] }))
      : await db.query("SELECT COUNT(*)::int AS cnt FROM customers WHERE sales_rep_id = $1", [repId]).catch(() => ({ rows: [{ cnt: 0 }] }));
    const customersCount = Number((custCountRes.rows[0] as any)?.cnt ?? 0);

    // Fetch production orders & aggregated roll / receipt / delivery / queue metrics for these orders
    const poByOrder = new Map<number, any[]>();
    if (orderIds.length > 0) {
      const poRes = await db.query(`
        SELECT
          po.id, po.order_id, po.production_order_number, po.customer_product_id,
          po.quantity_kg, po.final_quantity_kg, po.status, po.batch_number, po.created_at,
          cp.size_caption, cp.is_printed AS cp_is_printed, cp.punching,
          mbc.id AS color_id, mbc.name AS color_name, mbc.name_ar AS color_name_ar, mbc.color_hex AS color_hex,
          it.name AS item_name, it.name_ar AS item_name_ar,
          fe.is_printed AS fe_is_printed, fe.is_roll_product AS fe_is_roll_product,
          fe.stage AS fe_stage, fe.started_at, fe.film_closed_at, fe.completed_at,
          COALESCE(rolls.rolls_count, 0)::int AS rolls_count,
          COALESCE(rolls.printed_rolls_count, 0)::int AS printed_rolls_count,
          COALESCE(rolls.cut_rolls_count, 0)::int AS cut_rolls_count,
          COALESCE(rolls.film_kg, 0)::numeric AS film_kg,
          COALESCE(rolls.printed_kg, 0)::numeric AS printed_kg,
          COALESCE(rolls.cut_net_kg, 0)::numeric AS cut_net_kg,
          (COALESCE(rolls.waste_kg, 0) + COALESCE((SELECT oc.waste_kg FROM factory_order_closures oc WHERE oc.production_order_id = po.id), 0))::numeric AS waste_kg,
          COALESCE(rec.received_kg, 0)::numeric AS received_kg,
          COALESCE(del.delivered_kg, 0)::numeric AS delivered_kg,
          q.queue_summary
        FROM production_orders po
        LEFT JOIN customer_products cp ON cp.id = po.customer_product_id
        LEFT JOIN master_batch_colors mbc ON mbc.id = cp.master_batch_id
        LEFT JOIN items it ON it.id = cp.item_id
        LEFT JOIN factory_execution fe ON fe.production_order_id = po.id
        LEFT JOIN (
          SELECT
            production_order_id,
            COUNT(*)::int AS rolls_count,
            COUNT(*) FILTER (WHERE printed_at IS NOT NULL)::int AS printed_rolls_count,
            COUNT(*) FILTER (WHERE cut_completed_at IS NOT NULL)::int AS cut_rolls_count,
            COALESCE(SUM(weight_kg), 0)::numeric AS film_kg,
            COALESCE(SUM(weight_kg) FILTER (WHERE printed_at IS NOT NULL), 0)::numeric AS printed_kg,
            COALESCE(SUM(COALESCE(net_weight_kg, 0)) FILTER (WHERE cut_completed_at IS NOT NULL), 0)::numeric AS cut_net_kg,
            COALESCE(SUM(COALESCE(waste_kg, 0)), 0)::numeric AS waste_kg
          FROM factory_rolls
          GROUP BY production_order_id
        ) rolls ON rolls.production_order_id = po.id
        LEFT JOIN (
          SELECT production_order_id, COALESCE(SUM(quantity_kg), 0)::numeric AS received_kg
          FROM factory_receipt_items
          GROUP BY production_order_id
        ) rec ON rec.production_order_id = po.id
        LEFT JOIN (
          SELECT production_order_id, COALESCE(SUM(quantity_kg), 0)::numeric AS delivered_kg
          FROM factory_delivery_items
          GROUP BY production_order_id
        ) del ON del.production_order_id = po.id
        LEFT JOIN (
          SELECT production_order_id,
                 STRING_AGG(stage || ':' || machine_id || ' #' || position, ', ' ORDER BY stage, position) AS queue_summary
          FROM factory_queues
          GROUP BY production_order_id
        ) q ON q.production_order_id = po.id
        WHERE po.order_id = ANY($1::int[])
        ORDER BY po.id ASC
      `, [orderIds]);

      for (const row of poRes.rows as any[]) {
        const requested = Number(row.quantity_kg ?? row.final_quantity_kg ?? 0);
        const planned = Number(row.final_quantity_kg ?? row.quantity_kg ?? 0);
        const film = Number(row.film_kg ?? 0);
        const printed = Number(row.printed_kg ?? 0);
        const cutNet = Number(row.cut_net_kg ?? 0);
        const waste = Number(row.waste_kg ?? 0);
        const received = Number(row.received_kg ?? 0);
        const delivered = Number(row.delivered_kg ?? 0);
        const isPrinted = Boolean(row.fe_is_printed ?? row.cp_is_printed);
        const isRoll = Boolean(row.fe_is_roll_product);
        const finalOutput = isRoll ? (isPrinted ? printed : film) : cutNet;
        const remaining = Math.max(0, round2(planned - Math.max(delivered, received, finalOutput)));
        const list = poByOrder.get(Number(row.order_id)) ?? [];
        list.push({
          id: Number(row.id),
          production_order_number: row.production_order_number,
          product_name: [row.item_name, row.size_caption].filter(Boolean).join(" · ") || null,
          product_name_ar: [row.item_name_ar || row.item_name, row.size_caption].filter(Boolean).join(" · ") || null,
          punching: row.punching ?? null,
          color: row.color_id ? {
            id: row.color_id,
            name: row.color_name ?? null,
            name_ar: row.color_name_ar ?? null,
            color_hex: row.color_hex ?? null,
          } : null,
          is_printed: isPrinted,
          is_roll_product: isRoll,
          status: row.status,
          stage: row.fe_stage ?? (row.completed_at ? "done" : row.started_at ? "film" : "pending"),
          batch_number: row.batch_number ?? null,
          started_at: row.started_at ? new Date(row.started_at).toISOString() : null,
          completed_at: row.completed_at ? new Date(row.completed_at).toISOString() : null,
          requested_kg: round2(requested),
          planned_kg: round2(planned),
          film_kg: round2(film),
          printed_kg: round2(printed),
          cut_net_kg: round2(cutNet),
          waste_kg: round2(waste),
          received_kg: round2(received),
          delivered_kg: round2(delivered),
          remaining_kg: remaining,
          rolls_count: Number(row.rolls_count ?? 0),
          printed_rolls_count: Number(row.printed_rolls_count ?? 0),
          cut_rolls_count: Number(row.cut_rolls_count ?? 0),
          queue_summary: row.queue_summary ?? null,
        });
        poByOrder.set(Number(row.order_id), list);
      }
    }

    const enrichedOrders = orderRows.map(row => {
      const pos = poByOrder.get(Number(row.id)) ?? [];
      const plannedKg = round2(pos.reduce((s, p) => s + p.planned_kg, 0));
      const filmKg = round2(pos.reduce((s, p) => s + p.film_kg, 0));
      const printedKg = round2(pos.reduce((s, p) => s + p.printed_kg, 0));
      const printedTargetKg = round2(pos.filter(p => p.is_printed).reduce((s, p) => s + p.planned_kg, 0));
      const cutNetKg = round2(pos.reduce((s, p) => s + p.cut_net_kg, 0));
      const wasteKg = round2(pos.reduce((s, p) => s + p.waste_kg, 0));
      const receivedKg = round2(pos.reduce((s, p) => s + p.received_kg, 0));
      const deliveredKg = round2(pos.reduce((s, p) => s + p.delivered_kg, 0));
      const remainingToDeliverKg = Math.max(0, round2(plannedKg - deliveredKg));
      const readyInWarehouseKg = Math.max(0, round2(receivedKg - deliveredKg));
      const rollsCount = pos.reduce((s, p) => s + p.rolls_count, 0);
      const printedRollsCount = pos.reduce((s, p) => s + p.printed_rolls_count, 0);
      const cutRollsCount = pos.reduce((s, p) => s + p.cut_rolls_count, 0);
      const hasPrintedItems = pos.some(p => p.is_printed);

      const { due_date, days_remaining } = computeDueDate(row.created_at, row.delivery_days, row.delivery_date);
      const isTerminal = ["completed", "delivered", "cancelled", "archived"].includes(String(row.status));
      const isOverdue = !isTerminal && days_remaining !== null && days_remaining < 0;

      // Determine current high-level stage for quick filtering
      let currentStage: string = String(row.status);
      if (row.status === "delivered") currentStage = "delivered";
      else if (row.status === "cancelled" || row.status === "archived") currentStage = row.status;
      else if (readyInWarehouseKg > 0 || receivedKg >= plannedKg && plannedKg > 0) currentStage = "warehouse";
      else if (cutNetKg > 0) currentStage = "cutting";
      else if (printedKg > 0) currentStage = "printing";
      else if (filmKg > 0) currentStage = "film";
      else if (row.status === "on_hold" || row.status === "paused") currentStage = "on_hold";
      else currentStage = "waiting";

      const filmPct = pct(filmKg, plannedKg);
      const printPct = hasPrintedItems ? pct(printedKg, printedTargetKg || plannedKg) : 0;
      const cutPct = pct(cutNetKg, plannedKg);
      const deliveryPct = pct(deliveredKg, plannedKg);
      const overallPct = row.status === "delivered"
        ? 100
        : Math.max(deliveryPct, pct(receivedKg, plannedKg), Math.round((filmPct * 0.35 + (hasPrintedItems ? printPct * 0.25 : filmPct * 0.25) + cutPct * 0.4)));

      return {
        id: Number(row.id),
        order_number: row.order_number,
        status: row.status,
        created_at: new Date(row.created_at).toISOString(),
        delivery_days: row.delivery_days ?? null,
        delivery_date: row.delivery_date ? String(row.delivery_date).slice(0, 10) : null,
        due_date,
        days_remaining,
        is_overdue: isOverdue,
        notes: row.notes ?? null,
        customer: {
          id: row.customer_id,
          name: row.customer_name,
          name_ar: row.customer_name_ar,
          phone: row.customer_phone ?? null,
          city: row.customer_city ?? null,
        },
        sales_rep: {
          id: row.sales_rep_id ?? row.created_by ?? null,
          username: row.rep_username ?? null,
          name: row.rep_name ?? null,
          name_ar: row.rep_name_ar ?? null,
        },
        items_count: pos.length,
        planned_kg: plannedKg,
        film_kg: filmKg,
        printed_kg: printedKg,
        printed_target_kg: printedTargetKg,
        cut_net_kg: cutNetKg,
        waste_kg: wasteKg,
        received_kg: receivedKg,
        delivered_kg: deliveredKg,
        ready_in_warehouse_kg: readyInWarehouseKg,
        remaining_kg: remainingToDeliverKg,
        film_pct: filmPct,
        print_pct: printPct,
        cut_pct: cutPct,
        delivery_pct: deliveryPct,
        overall_pct: overallPct,
        rolls_count: rollsCount,
        printed_rolls_count: printedRollsCount,
        cut_rolls_count: cutRollsCount,
        has_printed_items: hasPrintedItems,
        current_stage: currentStage,
        production_orders: pos,
      };
    });

    const activeStatuses = new Set(["waiting", "for_production", "in_production", "paused", "on_hold"]);
    const activeOrders = enrichedOrders.filter(o => activeStatuses.has(o.status));

    const kpis = {
      total_orders: enrichedOrders.length,
      active_orders: activeOrders.length,
      waiting_orders: enrichedOrders.filter(o => o.status === "waiting" || o.status === "for_production").length,
      in_production_orders: enrichedOrders.filter(o => o.status === "in_production").length,
      ready_for_delivery_orders: enrichedOrders.filter(o => o.ready_in_warehouse_kg > 0 && o.status !== "delivered").length,
      delivered_orders: enrichedOrders.filter(o => o.status === "delivered" || o.status === "completed").length,
      overdue_orders: enrichedOrders.filter(o => o.is_overdue).length,
      total_planned_kg: round2(activeOrders.reduce((s, o) => s + o.planned_kg, 0)),
      total_film_kg: round2(activeOrders.reduce((s, o) => s + o.film_kg, 0)),
      total_printed_kg: round2(activeOrders.reduce((s, o) => s + o.printed_kg, 0)),
      total_printed_target_kg: round2(activeOrders.reduce((s, o) => s + o.printed_target_kg, 0)),
      total_cut_net_kg: round2(activeOrders.reduce((s, o) => s + o.cut_net_kg, 0)),
      total_received_kg: round2(activeOrders.reduce((s, o) => s + o.received_kg, 0)),
      total_delivered_kg: round2(activeOrders.reduce((s, o) => s + o.delivered_kg, 0)),
      total_remaining_kg: round2(activeOrders.reduce((s, o) => s + o.remaining_kg, 0)),
      customers_count: customersCount,
    };

    res.json({
      scope: mode,
      rep_id: repId,
      can_switch_rep: canSwitch,
      sales_reps: salesReps,
      kpis,
      orders: enrichedOrders,
      generated_at: new Date().toISOString(),
    });
  }));

  // Complete live tracker & history for a single order
  router.get("/orders/:id/detail", endpoint(async (req, res) => {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      throw httpError(400, "معرّف الطلب غير صالح", "Invalid order ID");
    }
    const canSwitch = canSwitchRepScope(req.user!);

    const orderRes = await db.query(`
      SELECT
        o.id, o.order_number, o.customer_id, o.delivery_days, o.delivery_date,
        o.status, o.notes, o.created_by, o.created_at,
        c.name AS customer_name, c.name_ar AS customer_name_ar, c.phone AS customer_phone, c.city AS customer_city,
        c.sales_rep_id,
        rep.username AS rep_username, rep.display_name AS rep_name, rep.display_name_ar AS rep_name_ar,
        cr.display_name AS creator_name, cr.display_name_ar AS creator_name_ar
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      LEFT JOIN users rep ON rep.id = c.sales_rep_id
      LEFT JOIN users cr ON cr.id = o.created_by
      WHERE o.id = $1 AND o.archived_at IS NULL
    `, [orderId]);

    const order = orderRes.rows[0] as any;
    if (!order) throw httpError(404, "الطلب غير موجود", "Order not found");

    if (!canSwitch && Number(order.sales_rep_id) !== req.user!.id && Number(order.created_by) !== req.user!.id) {
      throw httpError(403, "لا يمكنك عرض طلبات مندوب آخر", "You cannot view another representative's orders");
    }

    const [poRes, rollsRes, receiptsRes, deliveriesRes] = await Promise.all([
      db.query(`
        SELECT
          po.id, po.production_order_number, po.quantity_kg, po.final_quantity_kg, po.status, po.batch_number, po.created_at,
          cp.size_caption, cp.is_printed AS cp_is_printed,
          it.name AS item_name, it.name_ar AS item_name_ar,
          fe.is_printed AS fe_is_printed, fe.is_roll_product AS fe_is_roll_product,
          fe.stage AS fe_stage, fe.started_at, fe.film_closed_at, fe.completed_at
        FROM production_orders po
        LEFT JOIN customer_products cp ON cp.id = po.customer_product_id
        LEFT JOIN items it ON it.id = cp.item_id
        LEFT JOIN factory_execution fe ON fe.production_order_id = po.id
        WHERE po.order_id = $1
        ORDER BY po.id ASC
      `, [orderId]),
      db.query(`
        SELECT
          r.id, r.production_order_id, po.production_order_number, r.roll_number, r.weight_kg, r.stage,
          r.film_machine_id, r.created_at, r.is_last_roll,
          r.printing_machine_id, r.printed_at,
          r.cutting_machine_id, r.cut_completed_at, r.net_weight_kg, r.waste_kg,
          fm.name AS film_machine_name, fm.name_ar AS film_machine_name_ar,
          pm.name AS print_machine_name, pm.name_ar AS print_machine_name_ar,
          cm.name AS cut_machine_name, cm.name_ar AS cut_machine_name_ar
        FROM factory_rolls r
        JOIN production_orders po ON po.id = r.production_order_id
        LEFT JOIN machines fm ON fm.id = r.film_machine_id
        LEFT JOIN machines pm ON pm.id = r.printing_machine_id
        LEFT JOIN machines cm ON cm.id = r.cutting_machine_id
        WHERE po.order_id = $1
        ORDER BY r.created_at DESC
        LIMIT 250
      `, [orderId]).catch(() => ({ rows: [] })),
      db.query(`
        SELECT
          rec.id, rec.voucher_number, rec.created_at, rec.notes,
          ri.production_order_id, po.production_order_number, ri.quantity_kg,
          u.display_name AS actor_name, u.display_name_ar AS actor_name_ar
        FROM factory_receipt_items ri
        JOIN factory_receipts rec ON rec.id = ri.receipt_id
        JOIN production_orders po ON po.id = ri.production_order_id
        LEFT JOIN users u ON u.id = rec.created_by
        WHERE po.order_id = $1
        ORDER BY rec.created_at DESC
        LIMIT 100
      `, [orderId]).catch(() => ({ rows: [] })),
      db.query(`
        SELECT
          d.id, d.voucher_number, d.created_at, d.notes,
          di.production_order_id, di.production_order_number, di.quantity_kg,
          u.display_name AS actor_name, u.display_name_ar AS actor_name_ar
        FROM factory_delivery_items di
        JOIN factory_deliveries d ON d.id = di.delivery_id
        JOIN production_orders po ON po.id = di.production_order_id
        LEFT JOIN users u ON u.id = d.created_by
        WHERE po.order_id = $1
        ORDER BY d.created_at DESC
        LIMIT 100
      `, [orderId]).catch(() => ({ rows: [] })),
    ]);

    const rolls = rollsRes.rows as any[];
    const receipts = receiptsRes.rows as any[];
    const deliveries = deliveriesRes.rows as any[];

    // Build chronological timeline
    const timeline: Array<{
      id: string;
      timestamp: string;
      kind: "order" | "start" | "film" | "printing" | "cutting" | "receipt" | "delivery";
      title_ar: string;
      title_en: string;
      detail_ar: string;
      detail_en: string;
    }> = [];

    timeline.push({
      id: `order-${order.id}`,
      timestamp: new Date(order.created_at).toISOString(),
      kind: "order",
      title_ar: `إنشاء الطلب ${order.order_number}`,
      title_en: `Order ${order.order_number} created`,
      detail_ar: order.creator_name_ar || order.creator_name || "النظام",
      detail_en: order.creator_name || "System",
    });

    for (const po of poRes.rows as any[]) {
      if (po.started_at) {
        timeline.push({
          id: `start-${po.id}`,
          timestamp: new Date(po.started_at).toISOString(),
          kind: "start",
          title_ar: `بدء التنفيذ — ${po.production_order_number}`,
          title_en: `Execution started — ${po.production_order_number}`,
          detail_ar: `الكمية المخططة: ${po.final_quantity_kg} كجم`,
          detail_en: `Planned: ${po.final_quantity_kg} kg`,
        });
      }
    }

    for (const r of rolls) {
      if (r.created_at) {
        timeline.push({
          id: `film-${r.id}`,
          timestamp: new Date(r.created_at).toISOString(),
          kind: "film",
          title_ar: `إنتاج رول فيلم ${r.roll_number}`,
          title_en: `Film roll ${r.roll_number} produced`,
          detail_ar: `${r.weight_kg} كجم · ${r.film_machine_name_ar || r.film_machine_id || "—"}`,
          detail_en: `${r.weight_kg} kg · ${r.film_machine_name || r.film_machine_id || "—"}`,
        });
      }
      if (r.printed_at) {
        timeline.push({
          id: `print-${r.id}`,
          timestamp: new Date(r.printed_at).toISOString(),
          kind: "printing",
          title_ar: `طباعة رول ${r.roll_number}`,
          title_en: `Roll ${r.roll_number} printed`,
          detail_ar: `${r.weight_kg} كجم · ${r.print_machine_name_ar || r.printing_machine_id || "—"}`,
          detail_en: `${r.weight_kg} kg · ${r.print_machine_name || r.printing_machine_id || "—"}`,
        });
      }
      if (r.cut_completed_at) {
        timeline.push({
          id: `cut-${r.id}`,
          timestamp: new Date(r.cut_completed_at).toISOString(),
          kind: "cutting",
          title_ar: `إكمال قص رول ${r.roll_number}`,
          title_en: `Roll ${r.roll_number} cut`,
          detail_ar: `الصافي: ${r.net_weight_kg ?? 0} كجم · الهالك: ${r.waste_kg ?? 0} كجم`,
          detail_en: `Net: ${r.net_weight_kg ?? 0} kg · Waste: ${r.waste_kg ?? 0} kg`,
        });
      }
    }

    for (const rec of receipts) {
      timeline.push({
        id: `rec-${rec.id}-${rec.production_order_id}`,
        timestamp: new Date(rec.created_at).toISOString(),
        kind: "receipt",
        title_ar: `استلام بالمستودع — سند ${rec.voucher_number}`,
        title_en: `Warehouse receipt — ${rec.voucher_number}`,
        detail_ar: `${rec.quantity_kg} كجم · ${rec.production_order_number}`,
        detail_en: `${rec.quantity_kg} kg · ${rec.production_order_number}`,
      });
    }

    for (const del of deliveries) {
      timeline.push({
        id: `del-${del.id}-${del.production_order_id}`,
        timestamp: new Date(del.created_at).toISOString(),
        kind: "delivery",
        title_ar: `تسليم للعميل — سند ${del.voucher_number}`,
        title_en: `Delivered to customer — ${del.voucher_number}`,
        detail_ar: `${del.quantity_kg} كجم · ${del.production_order_number}`,
        detail_en: `${del.quantity_kg} kg · ${del.production_order_number}`,
      });
    }

    timeline.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    const { due_date, days_remaining } = computeDueDate(order.created_at, order.delivery_days, order.delivery_date);

    res.json({
      order: {
        id: Number(order.id),
        order_number: order.order_number,
        status: order.status,
        created_at: new Date(order.created_at).toISOString(),
        delivery_days: order.delivery_days ?? null,
        due_date,
        days_remaining,
        notes: order.notes ?? null,
        customer: {
          id: order.customer_id,
          name: order.customer_name,
          name_ar: order.customer_name_ar,
          phone: order.customer_phone ?? null,
          city: order.customer_city ?? null,
        },
        sales_rep: {
          name: order.rep_name ?? null,
          name_ar: order.rep_name_ar ?? null,
          username: order.rep_username ?? null,
        },
      },
      production_orders: poRes.rows,
      rolls: rolls.map(r => ({
        id: Number(r.id),
        production_order_number: r.production_order_number,
        roll_number: r.roll_number,
        weight_kg: Number(r.weight_kg ?? 0),
        stage: r.stage,
        film_machine: r.film_machine_name_ar || r.film_machine_name || r.film_machine_id || "—",
        film_machine_en: r.film_machine_name || r.film_machine_id || "—",
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        printed_at: r.printed_at ? new Date(r.printed_at).toISOString() : null,
        print_machine: r.print_machine_name_ar || r.print_machine_name || r.printing_machine_id || null,
        cut_completed_at: r.cut_completed_at ? new Date(r.cut_completed_at).toISOString() : null,
        net_weight_kg: r.net_weight_kg != null ? Number(r.net_weight_kg) : null,
        waste_kg: Number(r.waste_kg ?? 0),
      })),
      receipts: receipts.map(r => ({
        id: Number(r.id),
        voucher_number: r.voucher_number,
        production_order_number: r.production_order_number,
        quantity_kg: Number(r.quantity_kg ?? 0),
        created_at: new Date(r.created_at).toISOString(),
        actor: r.actor_name_ar || r.actor_name || "—",
        notes: r.notes ?? null,
      })),
      deliveries: deliveries.map(d => ({
        id: Number(d.id),
        voucher_number: d.voucher_number,
        production_order_number: d.production_order_number,
        quantity_kg: Number(d.quantity_kg ?? 0),
        created_at: new Date(d.created_at).toISOString(),
        actor: d.actor_name_ar || d.actor_name || "—",
        notes: d.notes ?? null,
      })),
      timeline: timeline.slice(0, 120),
    });
  }));

  // Rep's assigned customers summary
  router.get("/customers", endpoint(async (req, res) => {
    const { mode, repId } = resolveScope(req);
    const whereClause = mode === "all" ? "c.sales_rep_id IS NOT NULL" : "c.sales_rep_id = $1";
    const params = mode === "all" ? [] : [repId];

    const result = await db.query(`
      SELECT
        c.id, c.name, c.name_ar, c.phone, c.city, c.is_active,
        COUNT(DISTINCT o.id)::int AS total_orders,
        COUNT(DISTINCT o.id) FILTER (WHERE o.status IN ('waiting','for_production','in_production','paused','on_hold'))::int AS active_orders,
        COALESCE(SUM(po.final_quantity_kg), 0)::numeric AS total_planned_kg,
        COALESCE(MAX(o.created_at), c.created_at) AS last_activity_at
      FROM customers c
      LEFT JOIN orders o ON o.customer_id = c.id AND o.archived_at IS NULL
      LEFT JOIN production_orders po ON po.order_id = o.id
      WHERE ${whereClause}
      GROUP BY c.id, c.name, c.name_ar, c.phone, c.city, c.is_active, c.created_at
      ORDER BY active_orders DESC, total_orders DESC, c.name_ar NULLS LAST
      LIMIT 300
    `, params);

    res.json({
      customers: (result.rows as any[]).map(r => ({
        id: r.id,
        name: r.name,
        name_ar: r.name_ar,
        phone: r.phone ?? null,
        city: r.city ?? null,
        is_active: r.is_active !== false,
        total_orders: Number(r.total_orders ?? 0),
        active_orders: Number(r.active_orders ?? 0),
        total_planned_kg: round2(Number(r.total_planned_kg ?? 0)),
        last_activity_at: r.last_activity_at ? new Date(r.last_activity_at).toISOString() : null,
      })),
    });
  }));

  return router;
}
