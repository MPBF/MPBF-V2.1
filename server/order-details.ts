import { aliasedTable, eq, getTableColumns, sql, and, isNull } from "drizzle-orm";
import { categories, customer_products, customers, items, master_batch_colors, orders, production_orders, users } from "@shared/schema";
import { orderProductionTotals, type ProductionOrderQuantities } from "@shared/order-details";
import { db } from "./db";

const creator = aliasedTable(users, "order_creator");
const representative = aliasedTable(users, "order_representative");
const personFields = (table: typeof users) => ({
  id: table.id,
  display_name: table.display_name,
  display_name_ar: table.display_name_ar,
  full_name: table.full_name,
  username: table.username,
});

const EMPTY_QUANTITIES: ProductionOrderQuantities = {
  film_kg: "0.00",
  printed_kg: "0.00",
  cut_kg: "0.00",
  warehouse_kg: "0.00",
  delivered_kg: "0.00",
};

export async function getOrderDetails(id: number) {
  // The share token and all user authentication/contact/HR fields are deliberately
  // excluded. Reading an order does not grant access to the users directory.
  const { share_token: _shareToken, ...orderFields } = getTableColumns(orders);
  return db.transaction(async (tx) => {
    const [header] = await tx.select({
      order: orderFields,
      customer: getTableColumns(customers),
      creator: personFields(creator),
      sales_representative: personFields(representative),
    }).from(orders)
      .leftJoin(customers, eq(orders.customer_id, customers.id))
      .leftJoin(creator, eq(orders.created_by, creator.id))
      .leftJoin(representative, eq(customers.sales_rep_id, representative.id))
      .where(and(eq(orders.id, id), isNull(orders.archived_at))).limit(1);
    if (!header) return null;

    const lines = await tx.select({
      production_order: getTableColumns(production_orders),
      product: getTableColumns(customer_products),
      category: getTableColumns(categories),
      item: getTableColumns(items),
      color: getTableColumns(master_batch_colors),
    }).from(production_orders)
      .leftJoin(customer_products, eq(production_orders.customer_product_id, customer_products.id))
      .leftJoin(categories, eq(customer_products.category_id, categories.id))
      .leftJoin(items, eq(customer_products.item_id, items.id))
      .leftJoin(master_batch_colors, eq(customer_products.master_batch_id, master_batch_colors.id))
      .where(eq(production_orders.order_id, id))
      .orderBy(production_orders.id);

    const quantitiesByPo = new Map<number, ProductionOrderQuantities>();
    if (lines.length > 0) {
      const poIds = lines.map((line) => line.production_order.id);
      const poIdList = sql.join(poIds.map((poId) => sql`${poId}`), sql`, `);
      const tableCheck = await tx.execute(sql`
        SELECT
          to_regclass('factory_rolls') IS NOT NULL AS has_rolls,
          to_regclass('factory_receipt_items') IS NOT NULL AS has_receipts,
          to_regclass('factory_delivery_items') IS NOT NULL AS has_deliveries
      `);
      const flags = (tableCheck.rows[0] ?? {}) as {
        has_rolls?: boolean;
        has_receipts?: boolean;
        has_deliveries?: boolean;
      };

      const ensure = (poId: number): ProductionOrderQuantities => {
        let entry = quantitiesByPo.get(poId);
        if (!entry) {
          entry = { ...EMPTY_QUANTITIES };
          quantitiesByPo.set(poId, entry);
        }
        return entry;
      };

      if (flags.has_rolls) {
        const rollsRes = await tx.execute(sql`
          SELECT
            production_order_id,
            COALESCE(SUM(weight_kg), 0)::numeric(14,2)::text AS film_kg,
            COALESCE(SUM(weight_kg) FILTER (WHERE printed_at IS NOT NULL), 0)::numeric(14,2)::text AS printed_kg,
            COALESCE(SUM(COALESCE(net_weight_kg, 0)) FILTER (WHERE cut_completed_at IS NOT NULL), 0)::numeric(14,2)::text AS cut_kg
          FROM factory_rolls
          WHERE production_order_id IN (${poIdList})
          GROUP BY production_order_id
        `);
        for (const row of rollsRes.rows as Array<{ production_order_id: number; film_kg: string; printed_kg: string; cut_kg: string }>) {
          const entry = ensure(Number(row.production_order_id));
          entry.film_kg = row.film_kg;
          entry.printed_kg = row.printed_kg;
          entry.cut_kg = row.cut_kg;
        }
      }

      if (flags.has_receipts) {
        const receiptsRes = await tx.execute(sql`
          SELECT
            production_order_id,
            COALESCE(SUM(quantity_kg), 0)::numeric(14,2)::text AS warehouse_kg
          FROM factory_receipt_items
          WHERE production_order_id IN (${poIdList})
          GROUP BY production_order_id
        `);
        for (const row of receiptsRes.rows as Array<{ production_order_id: number; warehouse_kg: string }>) {
          const entry = ensure(Number(row.production_order_id));
          entry.warehouse_kg = row.warehouse_kg;
        }
      }

      if (flags.has_deliveries) {
        const deliveriesRes = await tx.execute(sql`
          SELECT
            production_order_id,
            COALESCE(SUM(quantity_kg), 0)::numeric(14,2)::text AS delivered_kg
          FROM factory_delivery_items
          WHERE production_order_id IN (${poIdList})
          GROUP BY production_order_id
        `);
        for (const row of deliveriesRes.rows as Array<{ production_order_id: number; delivered_kg: string }>) {
          const entry = ensure(Number(row.production_order_id));
          entry.delivered_kg = row.delivered_kg;
        }
      }
    }

    const production = lines.map(({ production_order, product, category, item, color }) => ({
      ...production_order,
      product: product ? { ...product, category, item, color } : null,
      quantities: quantitiesByPo.get(production_order.id) ?? { ...EMPTY_QUANTITIES },
    }));
    return {
      ...header,
      production_orders: production,
      totals: orderProductionTotals(production),
      // Order details printout remains planned-only; actual_production flag is retained
      // for print-sheet compatibility while stage quantities are exposed per production order.
      actual_production: {
        available: false as const,
        message: "تفاصيل الطلب تعرض الكميات المطلوبة والمخططة فقط. سجلات التنفيذ الفعلي متاحة في وحدة الإنتاج بحسب الصلاحيات.",
      },
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}