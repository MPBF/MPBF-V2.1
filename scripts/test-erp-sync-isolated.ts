/** Real receiver + real Windows client against a throwaway local PostgreSQL. Synthetic data; no application database. */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import express from "express";
import pg from "pg";

import { createErpSyncAdminRouter } from "../server/erp-sync/admin";
import { createErpSyncRouter } from "../server/erp-sync/routes";
import { hashKey, mintApiKey } from "../server/integrations/security";

import type { Database } from "../server/integrations/common";
import type { AddressInfo } from "node:net";

const directory = mkdtempSync(path.join(tmpdir(), "erp-sync-pg-")), data = path.join(directory, "data"), port = 55491;
execFileSync("initdb", ["-D", data, "-U", "fixture", "-A", "trust", "-E", "UTF8"], { stdio: "ignore" });
execFileSync("pg_ctl", ["-D", data, "-o", `-p ${port} -h 127.0.0.1 -k ${directory}`, "-l", path.join(directory, "log"), "-w", "start"], { stdio: "ignore" });
const db = new pg.Pool({ host: "127.0.0.1", port, user: "fixture", database: "postgres" });

async function main() {
  await db.query(`CREATE TABLE roles(id int PRIMARY KEY, permissions jsonb);
    CREATE TABLE users(id int PRIMARY KEY, role_id int, status text);
    CREATE TABLE customers(id varchar(20) PRIMARY KEY, name text, name_ar text, commercial_name text, tax_number text);
    CREATE TABLE company_profile(id int, tax_number text);
    CREATE TABLE integration_audit(actor_id int, action text, resource text);
    INSERT INTO customers(id,name) VALUES('C1','حساب تجريبي'),('C2','عميل آخر');
    CREATE TABLE integration_api_keys(id serial PRIMARY KEY, name text, prefix text, key_hash text, scopes text[] NOT NULL, rate_limit_per_min int DEFAULT 1000,
      allowed_ips text, created_by int, expires_at timestamptz DEFAULT now()+interval '1 day', revoked_at timestamptz, last_used_at timestamptz,
      window_started_at timestamptz DEFAULT now(), window_count int DEFAULT 0);
    INSERT INTO roles VALUES(1,'["admin"]'); INSERT INTO users VALUES(1,1,'active');`);
  for (const file of ["0044_erp_accounts", "0045_erp_account_links"]) await db.query(readFileSync(`migrations/${file}.sql`, "utf8"));
  const migration = readFileSync("migrations/0050_erp_sync.sql", "utf8");
  await db.query(migration);
  await db.query(migration); // idempotent
  const key = async (scopes: string[]) => {
    const { token } = mintApiKey();
    await db.query("INSERT INTO integration_api_keys(name,key_hash,scopes,created_by) VALUES('t',$1,$2,1)", [hashKey(token), scopes]);
    return token;
  };
  const sync = await key(["erp:sync"]), reader = await key(["erp:read"]), mixed = await key(["erp:sync", "erp:read"]);

  const app = express();
  app.set("trust proxy", 1);
  app.use("/admin", express.json(), (req, _res, next) => { req.user = { id: 1 } as NonNullable<typeof req.user>; next(); }, createErpSyncAdminRouter(db as unknown as Database));
  app.use("/api/integration/v1/erp-sync", createErpSyncRouter(db as unknown as Database));
  // server/db needs a URL to load; it is pointed at the fixture and never used by these routers.
  process.env.DATABASE_URL = `postgresql://fixture@127.0.0.1:${port}/postgres`;
  const { createErpRouter } = await import("../server/erp/routes");
  const { registerDataTools } = await import("../server/integrations/mcp-data-tools");
  app.use("/erp", express.json(), (req, _res, next) => { req.user = { id: 1, permissions: ["admin"] } as unknown as NonNullable<typeof req.user>; next(); }, createErpRouter(db as unknown as Database));
  const onError: express.ErrorRequestHandler = (error, _req, res, _next) => { if (!error.status) console.error(error); res.status(error.status ?? 500).json({}); };
  app.use(onError);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (token: string | null, init: { body?: string; https?: boolean; path?: string } = {}) => {
    const response = await fetch(`${url}/api/integration/v1/erp-sync${init.path ?? "/status"}`, { method: init.body ? "POST" : "GET", body: init.body,
      headers: { "Content-Type": "application/json", ...(init.https === false ? {} : { "X-Forwarded-Proto": "https" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    return [response.status, await response.text()] as const;
  };
  try {
    delete process.env.ERP_SYNC_ENABLED;
    assert.equal((await call(sync))[0], 503, "disabled by default");
    process.env.ERP_SYNC_ENABLED = "true";
    assert.equal((await call(sync, { https: false }))[0], 403);
    assert.equal((await call(null))[0], 401);
    assert.equal((await call(reader))[0], 403);
    assert.equal((await call(mixed))[0], 403);
    assert.equal((await call(null, { path: "/runs", body: "{bad" }))[0], 401, "authenticated before parsing");
    const [status, text] = await call(sync, { path: "/runs", body: '{"secret-value": oops' });
    assert.equal(status, 400);
    assert.ok(!text.includes("secret-value"), "parser message must not echo the body");
    assert.equal((await call(sync, { path: "/runs", body: JSON.stringify({ x: "y".repeat(3 * 1024 * 1024) }) }))[0], 413);

    const erp = async (route: string, body?: object) => {
      const response = await fetch(`${url}/erp${route}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
    await db.query("INSERT INTO erp_accounts(account_key,name) VALUES(1,'حساب CSV')");
    assert.equal((await erp("/source")).data.source, "csv", "CSV stays until a real sync is applied");
    assert.equal((await erp("/accounts")).data[0].name, "حساب CSV");

    const { stdout } = await promisify(execFile)("python3", ["-B", "e2e_driver.py", url, sync], { cwd: "tools/mpbf-erp-sync" });
    console.log(stdout.trim());
    const one = async (sql: string) => (await db.query(sql)).rows[0];
    assert.deepEqual(await one("SELECT count(*)::int n, sum(debit)::text total FROM erp_sync_movements"), { n: 8, total: "172.5000" });
    assert.ok((await one("SELECT count(*)::int n FROM erp_sync_errors WHERE code='invalid_value' AND field='tax_number'")).n === 1);
    assert.equal((await one("SELECT count(*)::int n FROM erp_sync_errors WHERE row_ref LIKE '%xxx%'")).n, 0);
    console.log("receiver isolation checks: OK");

    const admin = async (route: string) => {
      const response = await fetch(`${url}/admin${route}`);
      return { status: response.status, data: await response.json() };
    };
    assert.equal((await erp("/source")).data.source, "sync");
    const account = (await erp("/accounts")).data[0];
    assert.equal(account.name, "حساب تجريبي");
    assert.equal(account.movements, 7, "rows missing at source are excluded");
    const before = (await erp("/links")).data.accounts[0];
    assert.equal(before.customer_id, null, "a matching name alone never links");
    assert.equal(before.suggestions[0].customer_id, "C1");
    assert.equal((await erp("/links", { items: [{ account_key: 1, customer_id: "C1" }] })).status, 200);
    assert.equal((await erp("/link-options?customer=C1")).data[0].linked, true);
    const statement = (await erp("/statement?account=1&from=2020-01-01")).data;
    assert.equal(statement.rows.length, 7);
    assert.equal(statement.closing, statement.rows.at(-1).balance);
    assert.equal(statement.closing, account.balance);
    assert.equal(statement.customer.id, "C1");
    assert.equal((await erp("/import", {})).status, 409, "CSV import is off once sync is the source");

    const tools: Record<string, (args: object) => Promise<{ content: { text: string }[] }>> = {};
    registerDataTools({ registerTool: (name: string, _config: unknown, run: (typeof tools)[string]) => { tools[name] = run; } } as never, db as unknown as Database, () => true);
    const tool = async (name: string, args: object) => JSON.parse((await tools[name](args)).content[0].text);
    const listed = await tool("mpbf_list_erp_accounts", { linked: "all", limit: 10, offset: 0 });
    assert.equal(listed.rows[0].customer_id, "C1");
    assert.equal(listed.rows[0].balance, account.balance);
    assert.equal((await tool("mpbf_erp_account_statement", { account_key: 1, limit: 100, offset: 0 })).total_movements, 7);
    // A link saved under another name for this account number is flagged, not used.
    await db.query("UPDATE erp_account_links SET account_name='اسم مختلف'");
    assert.equal((await erp("/links")).data.accounts[0].renamed, true);
    assert.equal((await erp("/statement?account=1")).data.customer, null);
    assert.equal((await tool("mpbf_list_erp_accounts", { linked: "all", limit: 10, offset: 0 })).rows[0].customer_id, null);
    assert.ok((await admin("/status")).data.runs.length > 0);
    assert.ok(Array.isArray((await admin("/preview")).data.rows));
    assert.equal((await admin("/reconciliation")).data.rows[0].movements, 7);
    console.log("customers page, MCP tools and administrator views: OK");
  } finally { server.close(); }
}
main().catch(error => { console.error(error.stderr || error); process.exitCode = 1; }).finally(async () => {
  await db.end();
  execFileSync("pg_ctl", ["-D", data, "-m", "immediate", "stop"], { stdio: "ignore" });
  rmSync(directory, { recursive: true, force: true });
});
