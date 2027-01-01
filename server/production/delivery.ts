import { activeProduction } from "../order-archive";
import type { CustomerDeliveryRecord, DeliveryInput, DeliveryStock, FinishedDelivery, ProductionUser } from "../../shared/production";
import { kgHundredths, kgString } from "../../shared/production";
import { liveProduct } from "./read-queries";
import { execution, lockOrders, mutate, queueEvent, one, permission, ProductionError, rows, type Connection, type ConnectionPool } from "./core";

export class FinishedDeliveryService {
  constructor(readonly pool: ConnectionPool) {}
  deliver(actor: ProductionUser, input: DeliveryInput): Promise<FinishedDelivery> {
    permission(actor, "manage_finished_warehouse");
    return mutate(this.pool, actor, "finished-delivery", input, async tx => {
      if (!input.items.length || input.items.length > 100 || new Set(input.items.map(i => i.inventory_id)).size !== input.items.length)
        throw new ProductionError("اختر من 1 إلى 100 رصيد دون تكرار.", "Choose 1–100 distinct balances.", 400);
      const ids = input.items.map(i => i.inventory_id).sort((a, b) => a - b);
      const references = await rows<{id:number;production_order_id:number|null}>(tx,
        "SELECT id,production_order_id FROM factory_inventory WHERE id=ANY($1::int[])", [ids]);
      if (references.length !== ids.length) throw new ProductionError("أحد الأرصدة غير موجود؛ حدّث المخزون.", "A balance was not found. Refresh inventory.", 404);
      // Identical parent->production->inventory ordering as receiving; no nested transaction.
      const orders = await lockOrders(tx, references.flatMap(r => r.production_order_id === null ? [] : [r.production_order_id]), false);
      if (orders.some(o => ["cancelled", "archived"].includes(o.order_status) || ["cancelled", "archived"].includes(o.status)))
        throw new ProductionError("لا يمكن تسليم طلب ملغي أو مؤرشف.", "Cannot deliver a cancelled or archived order.");
      // Opening balances have no order: their customer and specification come from the product.
      const openings = await rows<{inventory_id:number;voucher_number:string;customer_id:string;product:unknown}>(tx,
        `SELECT inv.id inventory_id,ob.voucher_number,cp.customer_id,${liveProduct} product
         FROM factory_inventory inv JOIN factory_opening_balances ob ON ob.inventory_id=inv.id
         JOIN customer_products cp ON cp.id=inv.customer_product_id JOIN customers c ON c.id=cp.customer_id
         LEFT JOIN items i ON i.id=inv.item_id LEFT JOIN master_batch_colors mb ON mb.id=cp.master_batch_id
         WHERE inv.id=ANY($1::int[]) FOR SHARE OF cp`, [ids]);
      const customers = [...new Set([...orders.map(o => o.customer_id), ...openings.map(o => o.customer_id)])];
      if (customers.length !== 1) throw new ProductionError("سند التسليم لعميل واحد فقط؛ افصل العملاء في سندات مستقلة.", "A delivery voucher belongs to one customer. Use separate vouchers for different customers.", 400);
      const customer = await one<{id:string;name:string;name_ar:string|null}>(tx,
        "SELECT id,name,name_ar FROM customers WHERE id=$1 FOR SHARE", [customers[0]]);
      const balances = await rows<{id:number;production_order_id:number|null;customer_product_id:number;item_id:string;quantity_kg:string}>(tx,
        "SELECT * FROM factory_inventory WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [ids]);
      for (const item of input.items) {
        const balance = balances.find(b => b.id === item.inventory_id);
        if (!balance || balance.production_order_id !== references.find(r => r.id === balance.id)?.production_order_id)
          throw new ProductionError("تغير ربط الرصيد؛ أعد تحميل المخزون.", "The balance relationship changed. Reload inventory.");
        let quantity: bigint;
        try { quantity = kgHundredths(item.quantity_kg); }
        catch { throw new ProductionError("أدخل كمية موجبة بالكيلو حتى منزلتين.", "Enter a positive kg quantity with at most two decimals.", 400); }
        if (quantity <= 0n || quantity > kgHundredths(balance.quantity_kg))
          throw new ProductionError("كمية التسليم تتجاوز الرصيد المتاح أو غير موجبة.", "Delivery weight exceeds available stock or is not positive.");
        if (balance.production_order_id === null) continue;
        const exec = await execution(tx, balance.production_order_id);
        if (exec.customer_product_id !== balance.customer_product_id || exec.item_id !== balance.item_id)
          throw new ProductionError("علاقة المنتج بالرصيد غير متوافقة؛ راجع الإدارة.", "The balance product relationship is inconsistent. Contact an administrator.");
      }
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('factory-finished-delivery-number',0))");
      const { sequence } = await one<{sequence:string}>(tx,
        "SELECT (COALESCE(MAX(substring(voucher_number FROM '^FP-Del([0-9]+)$')::bigint),0)+1)::text sequence FROM factory_deliveries WHERE voucher_number ~ '^FP-Del[0-9]+$'");
      const saved = await one<FinishedDelivery>(tx, `INSERT INTO factory_deliveries
        (voucher_number,customer_id,customer_name,customer_name_ar,created_by,notes)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [`FP-Del${sequence.padStart(4,"0")}`, customer.id, customer.name, customer.name_ar, actor.id, input.notes ?? null]);
      const savedItems: FinishedDelivery["items"] = [];
      for (const item of input.items) {
        const balance = balances.find(b => b.id === item.inventory_id)!;
        const source = balance.production_order_id === null
          ? openings.find(o => o.inventory_id === balance.id)!
          : { voucher_number: orders.find(o => o.id === balance.production_order_id)!.production_order_number,
              product: (await execution(tx, balance.production_order_id)).product };
        const quantity = kgString(kgHundredths(item.quantity_kg));
        const line = await one<FinishedDelivery["items"][number]>(tx, `INSERT INTO factory_delivery_items
          (delivery_id,inventory_id,production_order_id,production_order_number,item_id,product,quantity_kg)
          VALUES($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING *`,
        [saved.id,balance.id,balance.production_order_id,source.voucher_number,balance.item_id,JSON.stringify(source.product),quantity]);
        await tx.query("UPDATE factory_inventory SET quantity_kg=quantity_kg-$2::numeric WHERE id=$1", [balance.id, quantity]);
        await tx.query("INSERT INTO factory_delivery_movements(delivery_item_id,inventory_id,quantity_kg) VALUES($1,$2,$3)", [line.id, balance.id, quantity]);
        savedItems.push(line);
      }
      queueEvent(tx, "warehouse.delivery_created", { delivery_id: saved.id, voucher_number: saved.voucher_number,
        customer_id: saved.customer_id, items: savedItems.map(line => ({ production_order_id: line.production_order_id, quantity_kg: line.quantity_kg })) });
      return { ...saved, items: savedItems };
    });
  }
  async stock(actor: ProductionUser, filter: {before?:number;search?:string;limit?:number} = {}) {
    permission(actor, "view_finished_inventory", "manage_finished_warehouse");
    return this.read(async tx => {
      const limit = Math.min(Math.max(filter.limit ?? 100,1),100);
      const params: unknown[] = [];
      const bind = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const where = ["inv.quantity_kg>0", "o.archived_at IS NULL"];
      if (filter.before) where.push(`inv.id<${bind(filter.before)}`);
      if (filter.search) {
        const s = bind(`%${filter.search.replace(/[\\%_]/g,"\\$&")}%`);
        where.push(`(p.production_order_number ILIKE ${s} OR ob.voucher_number ILIKE ${s} OR o.order_number ILIKE ${s} OR c.name ILIKE ${s}
          OR c.name_ar ILIKE ${s} OR e.product->>'name' ILIKE ${s} OR e.product->>'name_ar' ILIKE ${s})`);
      }
      const records = await rows<DeliveryStock>(tx, `SELECT inv.*,COALESCE(p.production_order_number,ob.voucher_number) production_order_number,
        COALESCE(o.order_number,ob.voucher_number) order_number,c.id customer_id,p.status production_order_status,
        ob.id IS NOT NULL is_opening,ob.id IS NOT NULL OR e.completed_at IS NOT NULL production_complete,
        COALESCE(e.product,${liveProduct}) || jsonb_build_object('customer_name',c.name,'customer_name_ar',c.name_ar) product,
        l.name location_name,l.name_ar location_name_ar,
        (inv.quantity_kg+COALESCE(delivered.total,0))::text received_kg,
        COALESCE(delivered.total,0)::text delivered_kg
        FROM factory_inventory inv LEFT JOIN production_orders p ON p.id=inv.production_order_id
        LEFT JOIN orders o ON o.id=p.order_id LEFT JOIN factory_execution e ON e.production_order_id=p.id
        LEFT JOIN factory_opening_balances ob ON ob.inventory_id=inv.id
        LEFT JOIN customer_products cp ON cp.id=inv.customer_product_id LEFT JOIN items i ON i.id=inv.item_id
        LEFT JOIN master_batch_colors mb ON mb.id=cp.master_batch_id
        JOIN customers c ON c.id=COALESCE(o.customer_id,cp.customer_id) JOIN factory_locations l ON l.id=inv.location_id
        LEFT JOIN LATERAL(SELECT sum(quantity_kg) total FROM factory_delivery_movements WHERE inventory_id=inv.id) delivered ON true
        WHERE ${where.join(" AND ")} ORDER BY inv.id DESC LIMIT ${bind(limit+1)}`, params);
      const more = records.length>limit; if(more) records.pop();
      return {records,next:more?records.at(-1)!.id:null};
    });
  }
  async history(actor: ProductionUser, filter: {before?:number;search?:string;limit?:number} = {}) {
    permission(actor, "view_finished_inventory", "manage_finished_warehouse");
    return this.read(async tx => {
      const params: unknown[] = [];
      const bind = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const where: string[] = [];
      if(filter.before) where.push(`d.id<${bind(filter.before)}`);
      if(filter.search) {
        const s = bind(`%${filter.search.replace(/[\\%_]/g,"\\$&")}%`);
        where.push(`(d.voucher_number ILIKE ${s} OR d.customer_name ILIKE ${s} OR d.customer_name_ar ILIKE ${s})`);
      }
      // A voucher disappears only when every one of its lines belongs to an archived order.
      where.push(`EXISTS(SELECT 1 FROM factory_delivery_items ci WHERE ci.delivery_id=d.id AND ${activeProduction("ci.production_order_id")})`);
      const limit=Math.min(Math.max(filter.limit??50,1),100);
      const records=await rows<FinishedDelivery>(tx, `SELECT d.*,COALESCE(lines.items,'[]'::jsonb) items FROM factory_deliveries d
        LEFT JOIN LATERAL(SELECT jsonb_agg(jsonb_build_object('id',i.id,'inventory_id',i.inventory_id,
          'production_order_id',i.production_order_id,'production_order_number',i.production_order_number,
          'item_id',i.item_id,'product',i.product,'quantity_kg',i.quantity_kg::text) ORDER BY i.id) items
          FROM factory_delivery_items i WHERE i.delivery_id=d.id AND ${activeProduction("i.production_order_id")}) lines ON true
        ${where.length?`WHERE ${where.join(" AND ")}`:""} ORDER BY d.id DESC LIMIT ${bind(limit+1)}`,params);
      const more=records.length>limit;if(more)records.pop();
      return {records,next:more?records.at(-1)!.id:null};
    });
  }
  async customerDeliveries(actor: ProductionUser, filter: {before?:number;search?:string;limit?:number} = {}) {
    permission(actor, "view_finished_inventory", "manage_finished_warehouse");
    return this.read(async tx => {
      const params: unknown[] = [];
      const bind = (value: unknown) => { params.push(value); return `$${params.length}`; };
      const where: string[] = ["o.archived_at IS NULL"];
      if (filter.before) where.push(`g.production_order_id < ${bind(filter.before)}`);
      if (filter.search) {
        const search = bind(`%${filter.search.replace(/[\\%_]/g, "\\$&")}%`);
        // Filter the complete group, never the lines used to calculate its total.
        where.push(`(g.production_order_number ILIKE ${search} OR o.order_number ILIKE ${search}
          OR g.customer_name ILIKE ${search} OR g.customer_name_ar ILIKE ${search}
          OR g.item_id ILIKE ${search} OR g.product->>'name' ILIKE ${search}
          OR g.product->>'name_ar' ILIKE ${search}
          OR EXISTS (SELECT 1 FROM voucher_lines v WHERE v.production_order_id=g.production_order_id
            AND v.voucher_number ILIKE ${search}))`);
      }
      const limit = Math.min(Math.max(filter.limit ?? 30, 1), 100);
      const records = await rows<CustomerDeliveryRecord>(tx, `
        WITH voucher_lines AS (
          SELECT COALESCE(i.production_order_id,-i.inventory_id) production_order_id,d.id,d.voucher_number,d.created_at,
            d.customer_id,d.customer_name,d.customer_name_ar,
            (array_agg(i.production_order_number ORDER BY i.id DESC))[1] production_order_number,
            (array_agg(i.item_id ORDER BY i.id DESC))[1] item_id,
            (array_agg(i.product ORDER BY i.id DESC))[1] product,
            sum(i.quantity_kg) quantity_kg
          FROM factory_delivery_items i JOIN factory_deliveries d ON d.id=i.delivery_id
          GROUP BY COALESCE(i.production_order_id,-i.inventory_id),d.id
        ), grouped AS (
          SELECT production_order_id,
            (array_agg(production_order_number ORDER BY id DESC))[1] production_order_number,
            (array_agg(customer_id ORDER BY id DESC))[1] customer_id,
            (array_agg(customer_name ORDER BY id DESC))[1] customer_name,
            (array_agg(customer_name_ar ORDER BY id DESC))[1] customer_name_ar,
            (array_agg(item_id ORDER BY id DESC))[1] item_id,
            (array_agg(product ORDER BY id DESC))[1] product,
            sum(quantity_kg)::text delivered_kg,max(created_at) last_delivered_at,
            jsonb_agg(jsonb_build_object('id',id,'voucher_number',voucher_number,
              'created_at',created_at,'quantity_kg',quantity_kg::text)
              ORDER BY created_at DESC,id DESC) deliveries
          FROM voucher_lines GROUP BY production_order_id
        )
        SELECT g.*,COALESCE(o.order_number,g.production_order_number) order_number FROM grouped g
        LEFT JOIN production_orders p ON p.id=g.production_order_id LEFT JOIN orders o ON o.id=p.order_id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY g.production_order_id DESC LIMIT ${bind(limit + 1)}`, params);
      const more = records.length > limit;
      if (more) records.pop();
      return { records, next: more ? records.at(-1)!.production_order_id : null };
    });
  }
  private async read<T>(action:(tx:Connection)=>Promise<T>){
    const tx=await this.pool.connect();
    try{await tx.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");const result=await action(tx);await tx.query("COMMIT");return result;}
    catch(e){await tx.query("ROLLBACK").catch(()=>{});throw e;}finally{tx.release();}
  }
}
