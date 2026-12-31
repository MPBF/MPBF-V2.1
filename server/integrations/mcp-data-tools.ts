import { activeProduction } from "../order-archive";
import { z, type ZodRawShape } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { IntegrationScope, McpToolSummary } from "../../shared/notifications";
import { erpSource } from "../erp/source";
import { readErpStatement } from "../erp/statement";
import type { Database } from "./common";

type Args = Record<string, any>;
type DataTool = McpToolSummary & {
  scope: IntegrationScope;
  title: string;
  input: ZodRawShape;
  run: (db: Database, args: Args, has: (scope: IntegrationScope) => boolean) => Promise<unknown>;
};

const id = z.number().int().positive().max(2147483647);
const text = z.string().trim().max(100);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(value => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const page = (limit = 25) => ({
  limit: z.number().int().min(1).max(200).default(limit),
  offset: z.number().int().min(0).default(0),
});

/** Collects only the filters that were supplied, keeping every value parameterised. */
function filters(limit: number, offset: number) {
  const params: unknown[] = [];
  const conditions: string[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  return {
    bind,
    add(sql: (placeholder: string) => string, value: unknown) {
      if (value !== undefined && value !== "") conditions.push(sql(bind(value)));
    },
    push: (sql: string) => conditions.push(sql),
    where: () => (conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""),
    params,
    page: () => `LIMIT ${bind(limit)} OFFSET ${bind(offset)}`,
  };
}

/** Arabic spelling variants should not hide a name. */
const folded = (value: string) => `translate(lower(COALESCE(${value},'')), 'أإآىة', 'ااا' || 'ي' || 'ه')`;
const like = (columns: string[]) => (p: string) =>
  `(${columns.map(c => `${folded(c)} LIKE '%' || ${folded(`${p}::text`)} || '%'`).join(" OR ")})`;

const TOOLS: DataTool[] = [
  {
    name: "mpbf_list_users", scope: "users:read", title: "List Employees",
    description: "Employee directory with role, section and status (no credentials or personal data).",
    input: { search: text.optional(), status: z.enum(["active", "all"]).default("active"), ...page(50) },
    async run(db, a) {
      const f = filters(a.limit, a.offset);
      if (a.status === "active") f.push("u.status='active'");
      f.add(like(["u.username", "u.display_name", "u.display_name_ar"]), a.search);
      const { rows } = await db.query(`SELECT u.id, u.username, u.display_name, u.display_name_ar, u.status, u.profession,
          r.name role, r.name_ar role_ar, s.name section, s.name_ar section_ar
        FROM users u LEFT JOIN roles r ON r.id=u.role_id LEFT JOIN sections s ON s.id=u.section_id
        ${f.where()} ORDER BY u.id ${f.page()}`, f.params);
      return { rows };
    },
  },
  {
    name: "mpbf_get_customer", scope: "customers:read", title: "Customer Profile",
    description: "One customer's profile (contact, tax number, drawer code, sales representative). Linked ERP accounts are included only with the erp:read scope.",
    input: { customer_id: text.min(1).describe("Customer ID from mpbf_list_customers") },
    async run(db, a, has) {
      const customer = (await db.query(`SELECT c.id, c.code, c.name, c.name_ar, c.commercial_name, c.city, c.address, c.phone,
          c.tax_number, c.unified_number, c.plate_drawer_code, c.is_active, c.created_at,
          u.display_name sales_rep, u.display_name_ar sales_rep_ar
        FROM customers c LEFT JOIN users u ON u.id=c.sales_rep_id WHERE c.id=$1`, [a.customer_id])).rows[0];
      if (!customer) return { found: false };
      if (!has("erp:read")) return { found: true, customer };
      const source = await erpSource(db);
      // A link whose account now carries another name is not trusted until an administrator reviews it.
      const { rows } = await db.query(`SELECT l.account_key, l.account_name, a.name IS DISTINCT FROM l.account_name needs_review
        FROM erp_account_links l LEFT JOIN ${source.accounts} a USING (account_key) WHERE l.customer_id=$1 ORDER BY l.account_key`, [a.customer_id]);
      return { found: true, customer, erp_accounts: rows };
    },
  },
  {
    name: "mpbf_list_customer_products", scope: "products:read", title: "List Customer Products",
    description: "Customer products with size, thickness, material, printing, punching and weights. Filter by customer, category or text.",
    input: { customer_id: text.optional(), category_id: text.optional(), search: text.optional(), ...page() },
    async run(db, a) {
      const f = filters(a.limit, a.offset);
      f.add(p => `cp.customer_id=${p}`, a.customer_id);
      f.add(p => `cp.category_id=${p}`, a.category_id);
      f.add(like(["cp.size_caption", "i.name", "i.name_ar", "c.name", "c.name_ar"]), a.search);
      const { rows } = await db.query(`SELECT cp.id, cp.customer_id, c.name customer_name, c.name_ar customer_name_ar,
          cp.item_id, i.name item_name, i.name_ar item_name_ar, cg.name category, cg.name_ar category_ar, cp.size_caption,
          cp.width, cp.left_facing, cp.right_facing, cp.thickness, cp.cutting_length_cm, cp.printing_cylinder,
          cp.raw_material, cp.master_batch_id, cp.is_printed, cp.front_print_colors, cp.back_print_colors, cp.punching,
          cp.cutting_unit, cp.unit_weight_kg, cp.unit_quantity, cp.package_weight_kg, cp.bag_weight_grams,
          cp.bags_per_kilo, cp.status, cp.notes
        FROM customer_products cp LEFT JOIN customers c ON c.id=cp.customer_id
          LEFT JOIN items i ON i.id=cp.item_id LEFT JOIN categories cg ON cg.id=cp.category_id
        ${f.where()} ORDER BY cp.id DESC ${f.page()}`, f.params);
      return { rows };
    },
  },
  {
    name: "mpbf_list_categories", scope: "products:read", title: "List Categories and Items",
    description: "Product categories (overrun percentage, punching types) and the number of items in each.",
    input: {},
    async run(db) {
      const { rows } = await db.query(`SELECT cg.id, cg.name, cg.name_ar, cg.code, cg.parent_id, cg.overrun_percentage,
          cg.punching_types, (SELECT count(*)::int FROM items i WHERE i.category_id=cg.id) items
        FROM categories cg ORDER BY cg.id`);
      return { rows };
    },
  },
  {
    name: "mpbf_get_order", scope: "orders:read", title: "Order Details",
    description: "One customer order with its production orders, product sizes and quantities.",
    input: { order_number: text.min(1).describe("Order number as shown in the system") },
    async run(db, a) {
      const order = (await db.query(`SELECT o.id, o.order_number, o.status, o.created_at, o.delivery_date, o.delivery_days, o.notes,
          o.customer_id, c.name customer_name, c.name_ar customer_name_ar
        FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.order_number=$1 AND o.archived_at IS NULL`, [a.order_number])).rows[0];
      if (!order) return { found: false };
      const { rows } = await db.query(`SELECT po.id, po.production_order_number, po.status, po.batch_number, po.quantity_kg,
          po.final_quantity_kg, po.overrun_percentage, cp.id customer_product_id, cp.size_caption, i.name item_name,
          i.name_ar item_name_ar
        FROM production_orders po LEFT JOIN customer_products cp ON cp.id=po.customer_product_id
          LEFT JOIN items i ON i.id=cp.item_id WHERE po.order_id=$1 ORDER BY po.id`, [order.id]);
      return { found: true, order, production_orders: rows };
    },
  },
  {
    name: "mpbf_list_rolls", scope: "production:read", title: "List Production Rolls",
    description: "Rolls with current stage, weights, waste and stage timestamps. Filter by production order number or stage.",
    input: { production_order_number: text.optional(), stage: z.string().trim().max(20).optional(), ...page(50) },
    async run(db, a) {
      const f = filters(a.limit, a.offset);
      f.add(p => `po.production_order_number=${p}`, a.production_order_number);
      f.add(p => `r.stage=${p}`, a.stage);
      f.push(activeProduction("r.production_order_id"));
      const { rows } = await db.query(`SELECT r.id, r.roll_number, r.sequence, po.production_order_number, r.stage, r.weight_kg,
          r.net_weight_kg, r.waste_kg, r.film_machine_id, r.printing_machine_id, r.cutting_machine_id,
          r.created_at, r.printed_at, r.cut_completed_at, r.is_last_roll
        FROM factory_rolls r JOIN production_orders po ON po.id=r.production_order_id
        ${f.where()} ORDER BY r.id DESC ${f.page()}`, f.params);
      return { rows };
    },
  },
  {
    name: "mpbf_list_deliveries", scope: "warehouse:read", title: "List Customer Deliveries",
    description: "Finished-goods delivery vouchers with delivered kilograms per production order.",
    input: { customer_id: text.optional(), from: day.optional(), to: day.optional(), ...page() },
    async run(db, a) {
      const f = filters(a.limit, a.offset);
      f.add(p => `d.customer_id=${p}`, a.customer_id);
      f.add(p => `(d.created_at AT TIME ZONE 'Asia/Riyadh')::date >= ${p}::date`, a.from);
      f.add(p => `(d.created_at AT TIME ZONE 'Asia/Riyadh')::date <= ${p}::date`, a.to);
      const { rows } = await db.query(`SELECT d.id, d.voucher_number, d.customer_id, d.customer_name, d.customer_name_ar,
          d.created_at, d.notes,
          COALESCE((SELECT sum(quantity_kg) FROM factory_delivery_items x WHERE x.delivery_id=d.id),0) total_kg,
          COALESCE((SELECT json_agg(json_build_object('production_order_number',x.production_order_number,
            'quantity_kg',x.quantity_kg::text) ORDER BY x.id) FROM factory_delivery_items x WHERE x.delivery_id=d.id),'[]'::json) items
        FROM factory_deliveries d ${f.where()} ORDER BY d.id DESC ${f.page()}`, f.params);
      return { rows };
    },
  },
  {
    name: "mpbf_list_erp_accounts", scope: "erp:read", title: "List ERP Accounts and Balances",
    description: "ERP accounts with debit, credit, balance (positive is debit) and linked customer. Data is as of the last applied sync, or the last CSV import before the first sync.",
    input: { search: text.optional(), customer_id: text.optional(), linked: z.enum(["all", "linked", "unlinked"]).default("all"), ...page() },
    async run(db, a) {
      const f = filters(a.limit, a.offset);
      f.add(like(["a.name"]), a.search);
      f.add(p => `l.customer_id=${p}`, a.customer_id);
      if (a.linked !== "all") f.push(`l.customer_id IS ${a.linked === "linked" ? "NOT " : ""}NULL`);
      const source = await erpSource(db);
      const { rows } = await db.query(`SELECT a.account_key, a.name, a.is_active, l.customer_id,
          EXISTS (SELECT 1 FROM erp_account_links x WHERE x.account_key=a.account_key AND x.account_name<>a.name) needs_review,
          c.name customer_name, c.name_ar customer_name_ar, COALESCE(t.debit,0)::float8 debit,
          COALESCE(t.credit,0)::float8 credit, COALESCE(t.debit-t.credit,0)::float8 balance,
          t.last_date::text last_movement, count(*) OVER ()::int total_matches
        FROM ${source.accounts} a LEFT JOIN erp_account_links l ON l.account_key=a.account_key AND l.account_name=a.name
          LEFT JOIN customers c ON c.id=l.customer_id
          LEFT JOIN (SELECT account_key, sum(debit) debit, sum(credit) credit, max(transaction_date) last_date
            FROM ${source.transactions} m GROUP BY account_key) t ON t.account_key=a.account_key
        ${f.where()} ORDER BY a.name, a.account_key ${f.page()}`, f.params);
      return { rows };
    },
  },
  {
    name: "mpbf_erp_account_statement", scope: "erp:read", title: "ERP Account Statement",
    description: "Statement of one ERP account: opening, debit, credit and closing balance for the period, with paged movements and running balance.",
    input: {
      account_key: z.number().int().min(-2147483647).max(2147483647), from: day.optional(), to: day.optional(), ...page(100),
    },
    async run(db, a) {
      const statement = await readErpStatement(db, a.account_key, a.from, a.to);
      if (!statement) return { found: false };
      const { rows, ...summary } = statement;
      return { found: true, ...summary, total_movements: rows.length, rows: rows.slice(a.offset, a.offset + a.limit) };
    },
  },
];

export const MCP_DATA_TOOLS: McpToolSummary[] = TOOLS.map(({ name, scope, description }) => ({ name, scope, description }));

export function registerDataTools(server: McpServer, db: Database, has: (scope: IntegrationScope) => boolean) {
  for (const tool of TOOLS) {
    if (!has(tool.scope)) continue;
    server.registerTool(tool.name, {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.input,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (args: Args) => ({
      content: [{ type: "text" as const, text: JSON.stringify(await tool.run(db, args ?? {}, has), null, 2) }],
    }));
  }
}
