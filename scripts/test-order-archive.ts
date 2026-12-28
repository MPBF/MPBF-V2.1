/** Archives a real development order inside a rolled-back transaction, then reads every affected path. */
import assert from "node:assert/strict";
import express from "express";
import { pool } from "../server/db";
import router from "../server/routes";

const client = await pool.connect();
const real = { connect: pool.connect.bind(pool), query: pool.query.bind(pool) };
// Every read and write below shares one transaction that is never committed.
// Each query gets a savepoint so an optional query that fails (and is caught by the app) does not abort the rest.
let queue: Promise<unknown> = Promise.resolve();
const run = (text: any, values?: any) => {
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(typeof text === "string" ? text : text.text)) return Promise.resolve({ rows: [], rowCount: 0 });
  const next = queue.then(async () => {
    await client.query("SAVEPOINT q");
    try { return await (client.query as any)(text, values); }
    catch (error) { await client.query("ROLLBACK TO SAVEPOINT q"); if (process.env.TRACE) console.log("query error", (error as Error).message); throw error; }
  });
  queue = next.catch(() => {});
  return next;
};
const shared = { query: run, release() {}, on() {}, off() {} };

const app = express();
app.use(express.json());
app.use((req: any, _res, next) => { req.user = { id: Number(process.env.ACTOR), role_id: 1, permissions: ["admin", "*", "view_today_production"] }; next(); });
app.use("/api", router);
app.use((error: any, _req: any, res: any, _next: any) => { console.error(String(error?.message).slice(0, 200), String(error?.stack).split("\n").find(l => l.includes("/server/"))); res.status(error?.status ?? 500).json({}); });
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
const call = async (path: string, body?: unknown) => {
  const response = await fetch(base + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  return { status: response.status, data: await response.json().catch(() => null) as any };
};

try {
  await client.query("BEGIN");
  process.env.ACTOR = String((await client.query("SELECT id FROM users ORDER BY id LIMIT 1")).rows[0].id);
  (pool as any).connect = async () => shared;
  (pool as any).query = shared.query;
  const order = (await client.query(`SELECT o.id,o.order_number,p.id po,o.customer_id FROM orders o JOIN production_orders p ON p.order_id=o.id
    LEFT JOIN factory_rolls r ON r.production_order_id=p.id WHERE o.archived_at IS NULL ORDER BY (r.id IS NOT NULL) DESC,o.id DESC LIMIT 1`)).rows[0];
  assert.ok(order, "needs one development order with a production order");
  const lists = ["/orders?limit=100&search=" + order.order_number, "/production-orders?limit=100&search=" + order.order_number, "/orders/status-counts", "/orders/display-folders",
    "/dashboard", "/my-orders/overview", "/my-orders/customers", "/production/state?view=management", "/production/history/orders", "/production/history/rolls",
    "/production/history/receipts", "/production/history/movements", "/production/history/inventory", "/production/delivery-stock", "/production/deliveries",
    "/production/customer-deliveries", "/production/monitoring/log", "/monitoring/events", "/monitoring/overview"];
  const snapshot = async () => {
    const out: Record<string, string> = {};
    // Sequential: every request shares the one connection.
    for (const path of lists) { const r = await call(path); assert.ok(r.status < 500, `${path} -> ${r.status}`); out[path] = `${r.status} ${JSON.stringify(r.data)}`; }
    return out;
  };
  const before = await snapshot();
  console.log("statuses", Object.entries(before).map(([path, v]) => `${path.split("?")[0]}=${v.slice(0, 3)}`).join(" "));
  assert.equal((await call("/orders/archive", { ids: [order.id] })).data.changed, 1);
  assert.ok((await call("/orders/archive")).data.some((row: any) => row.id === order.id), "listed in archive");
  const after = await snapshot();
  for (const path of lists.slice(0, 2)) assert.ok(!after[path].includes(order.order_number), path);
  assert.ok(!after["/production/state?view=management"].includes(order.order_number), "production state");
  assert.ok(!after["/production/history/orders"].includes(order.order_number), "history");
  for (const path of [`/orders/${order.id}/details`, `/orders/${order.id}/with-items`, `/orders/${order.id}/workflow`])
    assert.equal((await call(path)).status, 409, path);
  assert.equal((await call(`/orders/${order.id}/release-production`, { expected_status: "waiting" })).status, 409);
  const action = await call("/orders/actions", { action: "cancel", items: [{ id: order.id, expected_status: "waiting" }] });
  assert.equal(action.status, 404);
  assert.equal((await call(`/my-orders/orders/${order.id}/detail`)).status, 404);
  assert.equal((await client.query("SELECT count(*)::int n FROM factory_queues WHERE production_order_id=$1", [order.po])).rows[0].n, 0);
  assert.equal((await call("/orders/unarchive", { ids: [order.id] })).data.changed, 1);
  const restored = await snapshot();
  assert.ok(restored[lists[0]].includes(order.order_number), "restored");
  console.log("order archive: all checks passed");
} catch (error) {
  console.error("FAILED", (error as Error).message.slice(0, 900));
  process.exitCode = 1;
} finally {
  await client.query("ROLLBACK");
  client.release();
  server.close();
  (pool as any).query = real.query;
  await pool.end();
  process.exit(process.exitCode ?? 0);
}
