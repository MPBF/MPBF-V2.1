import { isPlasticRoll, kgHundredths, kgString, type ProductionUser } from "../../shared/production";
import { completedStage, type DirectReceiptResult, type IntakeCustomer, type IntakeOrder, type IntakeProduct, type OpeningBalance, type StageTotals } from "../../shared/stock-intake";
import { execution, lockOrders, mutate, one, permission, productSnapshot, ProductionError, queueEvent, rows,
  type Connection, type ConnectionPool, type LockedOrder } from "./core";
import { closeProductionOrder } from "./execution";
import { finishedHall, saveReceipt } from "./warehouse";

const like = (search: string) => `%${search.replace(/[\\%_]/g, "\\$&")}%`;

const stageTotals = `
  p.quantity_kg::text,p.final_quantity_kg::text,
  e.film_closed_at IS NOT NULL film_closed,COALESCE(e.is_printed,false) is_printed,COALESCE(e.is_roll_product,false) is_roll_product,
  COALESCE(r.rolls,0)::int rolls,COALESCE(r.uncut,0)::int uncut,COALESCE(r.unprinted,0)::int unprinted,
  COALESCE(r.film_kg,0)::text film_kg,COALESCE(r.cut_kg,0)::text cut_kg,
  (SELECT COALESCE(sum(quantity_kg),0)::text FROM factory_receipt_items WHERE production_order_id=p.id) received_kg
  FROM production_orders p
  LEFT JOIN factory_execution e ON e.production_order_id=p.id
  LEFT JOIN LATERAL (SELECT count(*) rolls,count(*) FILTER (WHERE cut_completed_at IS NULL) uncut,
    count(*) FILTER (WHERE printed_at IS NULL) unprinted,sum(weight_kg) film_kg,sum(net_weight_kg) cut_kg
    FROM factory_rolls WHERE production_order_id=p.id) r ON true`;

export type DirectReceiptInput = {
  request_id: string; production_order_id: number; quantity_kg?: string; reason: string; close: boolean;
};
export type OpeningInput = { request_id: string; date: string; notes?: string; items: { customer_product_id: number; quantity_kg: string }[] };

async function nextVoucher(tx: Connection) {
  const { next } = await one<{ next: number }>(tx, `SELECT (COALESCE(MAX(substring(voucher_number FROM '^SB-([0-9]+)$')::bigint),0)+1)::int "next"
    FROM factory_opening_balances`);
  return `SB-${String(next).padStart(3, "0")}`;
}

export class StockIntakeService {
  constructor(readonly pool: ConnectionPool) {}

  orders(actor: ProductionUser, search = "") {
    permission(actor, "receive_unrecorded_production");
    return this.read(async tx => {
      const records = await rows<IntakeOrder>(tx, `SELECT p.id,p.production_order_number,o.order_number,
        c.name customer_name,c.name_ar customer_name_ar,i.name item_name,i.name_ar item_name_ar,cp.size_caption,${stageTotals}
        JOIN orders o ON o.id=p.order_id JOIN customers c ON c.id=o.customer_id
        LEFT JOIN customer_products cp ON cp.id=p.customer_product_id LEFT JOIN items i ON i.id=cp.item_id
        WHERE o.archived_at IS NULL AND o.status IN ('for_production','in_production') AND p.status IN ('pending','active')
          AND ($1='' OR concat_ws(' ',p.production_order_number,o.order_number,c.name,c.name_ar,i.name,i.name_ar,cp.size_caption) ILIKE $2)
        ORDER BY p.id DESC LIMIT 50`, [search, like(search)]);
      return records.map(record => ({ ...record, ...completedStage(record) }));
    });
  }

  receive(actor: ProductionUser, input: DirectReceiptInput): Promise<DirectReceiptResult> {
    permission(actor, "receive_unrecorded_production");
    return mutate(this.pool, actor, "direct-receipt", input, async tx => {
      const reason = input.reason.trim();
      if (!reason) throw new ProductionError("اذكر سبب الاستلام المباشر.", "Give the reason for the direct receipt.", 400);
      const quantity = input.quantity_kg ? kgHundredths(input.quantity_kg) : 0n;
      if (quantity < 0n || quantity === 0n && !input.close)
        throw new ProductionError("أدخل كمية موجبة بالكيلو.", "Enter a positive kg quantity.", 400);
      const [order] = await lockOrders(tx, [input.production_order_id]);
      await this.ensureExecution(tx, order, actor);
      let voucher: string | null = null;
      if (quantity > 0n) {
        const receipt = await saveReceipt(tx, actor, [{ production_order_id: order.id, quantity_kg: kgString(quantity) }],
          `استلام مباشر — ${reason}`, true);
        voucher = receipt.voucher_number;
      }
      if (!input.close) return { production_order_id: order.id, voucher_number: voucher, closed: false, basis: null, basis_kg: null, waste_kg: null };
      // Measured before closing, which marks unfinished rolls as done.
      const totals = await one<StageTotals & { received_kg: string }>(tx, `SELECT ${stageTotals} WHERE p.id=$1`, [order.id]);
      const { basis, basis_kg } = completedStage(totals);
      const received = kgHundredths(totals.received_kg);
      if (received <= 0n) throw new ProductionError("لا يمكن الإقفال قبل استلام أي كمية.", "Nothing has been received, so the order cannot be closed here.", 400);
      const shortfall = kgHundredths(basis_kg) - received;
      const waste = kgString(shortfall > 0n ? shortfall : 0n);
      await tx.query(`INSERT INTO factory_order_closures(production_order_id,basis,basis_kg,received_kg,waste_kg,reason,closed_by)
        VALUES($1,$2,$3,$4,$5,$6,$7)`, [order.id, basis, basis_kg, totals.received_kg, waste, reason, actor.id]);
      await closeProductionOrder(tx, order, actor.id);
      return { production_order_id: order.id, voucher_number: voucher, closed: true, basis, basis_kg, waste_kg: waste };
    });
  }

  /** Direct receipts need an execution record; creating it never invents rolls. */
  private async ensureExecution(tx: Connection, order: LockedOrder, actor: ProductionUser) {
    if ((await rows(tx, "SELECT 1 FROM factory_execution WHERE production_order_id=$1", [order.id])).length) {
      await execution(tx, order.id);
      return;
    }
    const { product, is_printed } = await productSnapshot(tx, order);
    await tx.query(`INSERT INTO factory_execution(production_order_id,customer_product_id,item_id,product,is_printed,is_roll_product,started_by)
      VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)`, [order.id, product.id, product.item_id, JSON.stringify(product), is_printed,
      isPlasticRoll(product.name, product.name_ar), actor.id]);
    await tx.query("UPDATE production_orders SET status='active' WHERE id=$1", [order.id]);
    if (order.order_status !== "in_production") {
      await tx.query("UPDATE orders SET status='in_production' WHERE id=$1", [order.order_id]);
      queueEvent(tx, "order.status_changed", { order_id: order.order_id, previous_status: order.order_status, status: "in_production" });
    }
  }

  customers(actor: ProductionUser) {
    permission(actor, "manage_finished_warehouse");
    return this.read(tx => rows<IntakeCustomer>(tx, `SELECT c.id,c.name,c.name_ar FROM customers c
      WHERE EXISTS(SELECT 1 FROM customer_products cp WHERE cp.customer_id=c.id AND cp.item_id IS NOT NULL)
      ORDER BY c.name_ar,c.name,c.id`));
  }

  products(actor: ProductionUser, customerId: string) {
    permission(actor, "manage_finished_warehouse");
    return this.read(tx => rows<IntakeProduct>(tx, `SELECT cp.id,i.name item_name,i.name_ar item_name_ar,cp.size_caption,
      cp.thickness::text,mb.name color,mb.name_ar color_ar,
      (SELECT count(*)::int FROM production_orders p JOIN orders o ON o.id=p.order_id WHERE p.customer_product_id=cp.id
        AND p.status IN ('pending','active') AND o.archived_at IS NULL AND o.status IN ('for_production','in_production')) open_orders
      FROM customer_products cp JOIN items i ON i.id=cp.item_id LEFT JOIN master_batch_colors mb ON mb.id=cp.master_batch_id
      WHERE cp.customer_id=$1 ORDER BY i.name_ar,i.name,cp.size_caption,cp.id`, [customerId]));
  }

  nextOpeningNumber(actor: ProductionUser) {
    permission(actor, "manage_finished_warehouse");
    return this.read(async tx => ({ voucher_number: await nextVoucher(tx) }));
  }

  openings(actor: ProductionUser) {
    permission(actor, "view_finished_inventory", "manage_finished_warehouse");
    return this.read(tx => rows<OpeningBalance>(tx, `SELECT ob.id,ob.voucher_number,ob.line_number,ob.voucher_date::text,ob.quantity_kg::text,
      ob.notes,ob.created_at,ob.voided_at,COALESCE(NULLIF(u.display_name_ar,''),NULLIF(u.display_name,''),u.username) created_by_name,
      c.id customer_id,c.name customer_name,c.name_ar customer_name_ar,i.name item_name,i.name_ar item_name_ar,cp.size_caption,
      cp.thickness::text,mb.name color,mb.name_ar color_ar,
      ob.voided_at IS NULL AND inv.quantity_kg=ob.quantity_kg voidable
      FROM factory_opening_balances ob JOIN factory_inventory inv ON inv.id=ob.inventory_id
      JOIN customer_products cp ON cp.id=inv.customer_product_id JOIN customers c ON c.id=cp.customer_id
      LEFT JOIN items i ON i.id=inv.item_id LEFT JOIN master_batch_colors mb ON mb.id=cp.master_batch_id
      LEFT JOIN users u ON u.id=ob.created_by ORDER BY ob.id DESC LIMIT 5000`));
  }

  addOpenings(actor: ProductionUser, input: OpeningInput) {
    permission(actor, "manage_finished_warehouse");
    return mutate(this.pool, actor, "opening-balance", input, async tx => {
      if (!input.items.length || input.items.length > 100) throw new ProductionError("أضف من منتج إلى 100 منتج.", "Add 1 to 100 products.", 400);
      const { today } = await one<{ today: string }>(tx, "SELECT (clock_timestamp() AT TIME ZONE 'Asia/Riyadh')::date::text today");
      if (input.date > today) throw new ProductionError("تاريخ السند لا يكون في المستقبل.", "The voucher date cannot be in the future.", 400);
      const destination = await finishedHall(tx);
      // finishedHall holds the lock that also serializes the opening voucher numbers.
      const voucher = await nextVoucher(tx);
      for (const [index, item] of input.items.entries()) {
        const quantity = kgHundredths(item.quantity_kg);
        if (quantity <= 0n) throw new ProductionError("الكمية يجب أن تكون موجبة.", "Quantity must be positive.", 400);
        const [product] = await rows<{ item_id: string | null }>(tx,
          "SELECT item_id FROM customer_products WHERE id=$1 AND customer_id IS NOT NULL FOR SHARE", [item.customer_product_id]);
        if (!product?.item_id) throw new ProductionError(`المنتج ${item.customer_product_id} بلا صنف أو عميل؛ أكمل بياناته أولاً.`,
          `Product ${item.customer_product_id} has no item or customer; complete it first.`, 400);
        const balance = await one<{ id: number }>(tx, `INSERT INTO factory_inventory(production_order_id,customer_product_id,item_id,location_id,quantity_kg)
          VALUES(NULL,$1,$2,$3,$4) RETURNING id`, [item.customer_product_id, product.item_id, destination, kgString(quantity)]);
        await tx.query(`INSERT INTO factory_opening_balances(voucher_number,line_number,voucher_date,inventory_id,quantity_kg,notes,created_by)
          VALUES($1,$2,$3,$4,$5,$6,$7)`, [voucher, index + 1, input.date, balance.id, kgString(quantity), input.notes?.trim() || null, actor.id]);
      }
      return { voucher_number: voucher };
    });
  }

  voidOpening(actor: ProductionUser, id: number, input: { request_id: string }) {
    permission(actor, "manage_finished_warehouse");
    return mutate(this.pool, actor, `void-opening:${id}`, input, async tx => {
      const opening = await one<{ inventory_id: number; quantity_kg: string; voided_at: string | null }>(tx,
        "SELECT inventory_id,quantity_kg::text,voided_at FROM factory_opening_balances WHERE id=$1 FOR UPDATE", [id]);
      const balance = await one<{ quantity_kg: string }>(tx, "SELECT quantity_kg::text FROM factory_inventory WHERE id=$1 FOR UPDATE", [opening.inventory_id]);
      if (opening.voided_at || kgHundredths(balance.quantity_kg) !== kgHundredths(opening.quantity_kg))
        throw new ProductionError("لا يمكن إلغاء رصيد ملغى أو سُلّم منه.", "A cancelled or partly delivered balance cannot be cancelled.");
      await tx.query("UPDATE factory_inventory SET quantity_kg=0 WHERE id=$1", [opening.inventory_id]);
      await tx.query("UPDATE factory_opening_balances SET voided_at=clock_timestamp(),voided_by=$2 WHERE id=$1", [id, actor.id]);
      return { id, voided: true };
    });
  }

  private async read<T>(action: (tx: Connection) => Promise<T>) {
    const tx = await this.pool.connect();
    try { await tx.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); const result = await action(tx); await tx.query("COMMIT"); return result; }
    catch (error) { await tx.query("ROLLBACK").catch(() => {}); throw error; } finally { tx.release(); }
  }
}
