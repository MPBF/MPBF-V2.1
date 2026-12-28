/** Design requests, event log and quotations on the development database, always rolled back. */
import assert from "node:assert/strict";
import express from "express";
import pg from "pg";
import { publicStudioRequests, studioRequestRoutes } from "../server/studio/requests";
import { defaultDesign, lineAmount, phoneDigits, quotationTotals, specOf } from "../shared/studio";

assert.equal(phoneDigits("0501234567"), "966501234567");
assert.equal(phoneDigits("٠٥٠١٢٣٤٥٦٧"), "966501234567");
assert.equal(phoneDigits("123"), "");
const spec = specOf(defaultDesign());
assert.equal(lineAmount({ ...spec, unit: "kg", price: 10, note: "" }, 10), 100);
assert.deepEqual(quotationTotals([100], 15), { subtotal: 100, vat: 15, total: 115 });

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query("BEGIN");
const nested = (q: string, v?: unknown[]) => client.query(q === "BEGIN" ? "SAVEPOINT s" : q === "COMMIT" ? "RELEASE SAVEPOINT s" : q === "ROLLBACK" ? "ROLLBACK TO SAVEPOINT s" : q, v as any);
const db: any = { query: nested, connect: async () => ({ query: nested, release() {} }) };
const user = (await client.query("SELECT id FROM users ORDER BY id LIMIT 1")).rows[0];
const emails: unknown[] = [];
const app = express();
app.use(express.json({ limit: "10mb" }));
app.use((req: any, _res, next) => { const p = req.headers["x-permissions"]; if (p) req.user = { ...user, permissions: String(p).split(",") }; next(); });
app.use(publicStudioRequests(db, async request => { emails.push(request); }), studioRequestRoutes(db));
app.use((e: any, _q: any, res: any, _n: any) => res.status(e.status || 500).json({ message: e.message }));
const server = app.listen(0);
const call = async (method: string, path: string, body?: unknown, permissions = "") => {
  const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`, { method,
    headers: { "content-type": "application/json", ...(permissions ? { "x-permissions": permissions } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: response.status === 204 ? null : await response.json() as any };
};
try {
  const visitor = "test0000test";
  const input = { visitor, phone: "0501234567", name: "test", bags: [{ ...spec, image: null }, { ...spec, width: 40, image: null }] };
  assert.equal((await call("POST", "/public-studio/requests", { ...input, phone: "12" })).status, 400);
  const created = await call("POST", "/public-studio/requests", input);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(emails.length, 1);
  assert.equal((await call("POST", "/public-studio/events", { visitor, event: "visit", detail: "" })).status, 204);
  assert.equal((await call("POST", "/public-studio/events", { visitor, event: "request_sent", detail: "" })).status, 400);
  assert.equal((await call("GET", "/studio/design-requests", undefined, "view_studio")).status, 403);
  assert.ok((await call("GET", "/studio/design-requests")).status >= 401);
  const id = created.body.id;
  const list = await call("GET", "/studio/design-requests", undefined, "handle_studio_quotes");
  assert.equal(list.body.find((r: any) => r.id === id).bags.length, 2);
  assert.equal((await call("GET", `/studio/design-requests/${id}/images`, undefined, "admin")).body.length, 2);
  assert.ok((await call("GET", "/studio/design-events", undefined, "manage_studio")).body.some((e: any) => e.event === "request_sent" && e.visitor === visitor));
  const path = `/studio/quotations/design/${id}`;
  const draft = (await call("GET", path, undefined, "admin")).body.quotation;
  assert.equal(draft.id, null);
  assert.equal(draft.lines.length, 2);
  const { id: _i, revision: _r, created_at: _c, ...quotation } = draft;
  quotation.lines[0].price = 12; quotation.lines[0].thickness = 30;
  const first = await call("PUT", path, { revision: 0, quotation }, "admin");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.lines[0].weightGrams > 0);
  assert.equal((await call("PUT", path, { revision: 0, quotation }, "admin")).status, 409);
  assert.equal((await call("PUT", path, { revision: 1, quotation }, "admin")).body.revision, 2);
  assert.equal((await call("GET", "/studio/design-requests", undefined, "admin")).body.find((r: any) => r.id === id).status, "done");
  console.log("studio requests: all checks passed");
} catch (error) {
  console.error("FAILED", (error as Error).message);
  process.exitCode = 1;
} finally {
  await client.query("ROLLBACK");
  await client.end();
  server.close();
  process.exit(process.exitCode ?? 0);
}
