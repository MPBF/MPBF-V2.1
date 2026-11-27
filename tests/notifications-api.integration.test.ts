import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { createHmac, randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { createIntegrationRouter, createScopedApiRouter } from "../server/integrations/routes";
import { createNotificationsRouter } from "../server/notifications/routes";
import { createWhatsAppWebhook, dispatchOne } from "../server/notifications/delivery";
import { encryptCredential, hashKey } from "../server/integrations/security";
import { GraphError, type GraphCall } from "../server/notifications/provider";
import type { Database } from "../server/integrations/common";

jest.mock("../server/db", () => ({ pool: {} }));
jest.mock("../server/auth", () => ({
  requirePermission: (...grants: string[]) => (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({});
    return grants.some(p => req.user.permissions.includes(p)) ? next() : res.status(403).json({});
  },
  requireAnyPermission: (...grants: string[]) => (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({});
    return grants.some(p => req.user.permissions.includes(p) || (p !== "admin" && req.user.permissions.includes("*")))
      ? next() : res.status(403).json({});
  },
}));
const socket = process.env.NOTIFICATIONS_TEST_SOCKET;
if (socket && !/^\/tmp\/notifications-test-[\w-]+$/.test(socket)) throw new Error("Disposable local PostgreSQL socket required");
const fixtureSecret = "notifications-isolated-fixture-secret";
const appSecret = "notifications-webhook-test-secret";
const requestBody = () => ({ request_id: randomUUID(), template_id: 1, user_ids: [2],
  parameters: ["Employee"], category: "administrative", confirmed: true });

(socket ? describe : describe.skip)("notification and scoped API workflows on isolated PostgreSQL", () => {
  let pool: Pool, db: Database, server: ReturnType<ReturnType<typeof express>["listen"]>, origin: string;
  const schema = `notifications_test_${process.pid}`;
  let graph: jest.Mock<GraphCall>;
  const request = (path: string, method = "GET", body?: unknown, permissions: string[] = ["admin"], headers: Record<string, string> = {}) =>
    fetch(`${origin}${path}`, { method, headers: { "Content-Type": "application/json",
      ...(permissions.length ? { "x-test-permissions": JSON.stringify(permissions) } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  beforeAll(async () => {
    // The isolated Jest process never reads or replaces application credentials.
    jest.replaceProperty(process, "env", { ...process.env, SESSION_SECRET: fixtureSecret });
    pool = new Pool({ host: socket!, port: 5432, database: "postgres", user: "runner",
      options: `-c search_path=${schema}`, max: 5 });
    db = pool as unknown as Database;
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE roles(id int PRIMARY KEY,permissions json);
      CREATE TABLE sections(id varchar(20) PRIMARY KEY,name text,name_ar text);
      CREATE TABLE users(id int PRIMARY KEY,username text,display_name text,display_name_ar text,phone text,
        status text,role_id int REFERENCES roles,section_id varchar(20) REFERENCES sections);
      CREATE TABLE orders(id int PRIMARY KEY,order_number text,status text,created_at timestamptz,delivery_date date);
      CREATE TABLE production_orders(id int PRIMARY KEY,order_id int,production_order_number text,status text,quantity_kg numeric,final_quantity_kg numeric);
    `);
    await pool.query(readFileSync("migrations/0024_notifications_integrations.sql", "utf8"));
    await pool.query(readFileSync("migrations/0025_internal_notifications.sql", "utf8"));
    await pool.query(readFileSync("migrations/0025_attendance_notifications.sql", "utf8"));
    await pool.query(readFileSync("migrations/0026_whatsapp_archive.sql", "utf8"));
    await pool.query(readFileSync("migrations/0028_notification_template_bindings.sql", "utf8"));
    graph = jest.fn<GraphCall>();
    const app = express();
    app.use("/api/notifications/webhook", express.raw({ type: "application/json" }), createWhatsAppWebhook(db));
    app.use(express.json());
    app.use((req: any, _res, next) => {
      if (req.headers["x-test-permissions"]) req.user = { id: Number(req.headers["x-test-user"] || 1), permissions: JSON.parse(req.headers["x-test-permissions"]) };
      next();
    });
    app.use("/api/integrations", createIntegrationRouter(db));
    app.use("/api/integration/v1", createScopedApiRouter(db));
    app.use("/api/notifications", createNotificationsRouter(db, graph));
    app.use((error: any, _req: any, res: any, _next: any) => {
      res.status(error.name === "ZodError" ? 400 : error.status ?? 500).json({ message: error.message });
    });
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  beforeEach(async () => {
    graph.mockReset();
    await pool.query(`TRUNCATE internal_notification_batches,notification_messages,notification_batches,notification_consents,notification_templates,
      notification_delivery_events,notification_whatsapp_events,notification_whatsapp_archive,
      notification_whatsapp_outbound_marks,integration_audit,integration_external_connections,integration_api_keys,users,roles,sections RESTART IDENTITY CASCADE;
      INSERT INTO roles VALUES(1,'["admin"]'),(2,'["view_user_dashboard"]');
      INSERT INTO sections VALUES('S1','Factory','المصنع');
      INSERT INTO users VALUES(1,'admin','Admin','المسؤول',NULL,'active',1,'S1'),
        (2,'worker','Worker','الموظف','0551234567','active',2,'S1');
      UPDATE notification_settings SET waba_id='123',phone_number_id='456',enabled=false,
        app_secret_ciphertext=NULL,verify_token_ciphertext=NULL;
      INSERT INTO notification_templates(meta_id,name,language,status,category,body,parameter_count,supported,components)
        VALUES('meta1','attendance_update','ar','APPROVED','UTILITY','Hello {{1}}.',1,true,'[{"type":"BODY","text":"Hello {{1}}."}]');
    `);
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
    jest.restoreAllMocks();
  });
  async function ready() {
    await pool.query(`UPDATE notification_settings SET enabled=true,app_secret_ciphertext=$1,verify_token_ciphertext=$2`,
      [encryptCredential(appSecret, "whatsapp:app_secret", fixtureSecret), encryptCredential("test-verification-token-123", "whatsapp:verify_token", fixtureSecret)]);
    await pool.query(`INSERT INTO notification_consents(user_id,consented,phone,consented_at,recorded_by)
      VALUES(2,true,'966551234567',clock_timestamp(),1) ON CONFLICT(user_id) DO UPDATE SET consented=true`);
  }
  async function proofFor(input: ReturnType<typeof requestBody> | Record<string, unknown>) {
    const { request_id, confirmed, ...message } = input;
    const response = await request("/api/notifications/messages/preview", "POST", message);
    expect(response.status).toBe(200);
    return { ...input, preview_token: (await response.json()).preview_token };
  }
  async function queueFixture() {
    return request("/api/notifications/messages", "POST", await proofFor(requestBody()));
  }
  async function templateView(id = 1) {
    return (await (await request("/api/notifications/templates")).json()).rows.find((t: any) => t.id === id);
  }
  async function saveDefaults(sources = ["recipient_name"], permissions = ["manage_whatsapp"]) {
    return request("/api/notifications/templates/1/binding", "PUT",
      { revision: (await templateView()).revision, sources }, permissions);
  }
  const remoteTemplate = (extra: Record<string, unknown> = {}) => ({
    id: "meta1", name: "attendance_update", language: "ar", status: "APPROVED", category: "UTILITY",
    components: [{ type: "BODY", text: "Hello {{1}}." }], ...extra,
  });
  async function synchronize(remote: unknown[]) {
    graph.mockResolvedValueOnce({ data: remote });
    expect((await request("/api/notifications/templates/sync", "POST", {})).status).toBe(200);
  }
  it("persists explicitly chosen per-language defaults with audit, without queueing or enabling sending", async () => {
    expect((await templateView()).parameter_binding).toBeNull();
    expect((await saveDefaults()).status).toBe(200);
    expect((await templateView()).parameter_binding).toMatchObject({ sources: ["recipient_name"], needs_review: false });
    expect((await saveDefaults(["username"])).status).toBe(200);
    expect((await templateView()).parameter_binding.sources).toEqual(["username"]);
    await pool.query(`INSERT INTO notification_templates(meta_id,name,language,status,category,body,parameter_count,supported,components)
      SELECT 'meta-en',name,'en',status,category,body,parameter_count,supported,components FROM notification_templates WHERE id=1`);
    expect((await templateView(2)).parameter_binding).toBeNull();
    const audit = (await pool.query("SELECT actor_id,action,resource FROM integration_audit ORDER BY id")).rows;
    expect(audit).toEqual([
      { actor_id: 1, action: "whatsapp.template_binding_saved", resource: "template:1:ar:recipient_name" },
      { actor_id: 1, action: "whatsapp.template_binding_saved", resource: "template:1:ar:username" },
    ]);
    expect((await pool.query("SELECT enabled FROM notification_settings")).rows[0].enabled).toBe(false);
    expect((await pool.query("SELECT * FROM notification_messages")).rows).toHaveLength(0);
    expect(graph).not.toHaveBeenCalled();
  });
  it.each([[], ["view_notifications"], ["view_alerts"], ["send_notifications"], ["manage_alerts"]].map(grants => ({ grants })))(
    "denies changing shared defaults without manager authority: $grants", async ({ grants }) => {
      expect((await saveDefaults(["phone"], grants)).status).toBe(grants.length ? 403 : 401);
      expect((await pool.query("SELECT * FROM notification_template_bindings")).rows).toHaveLength(0);
    });
  it("validates the allowlist, count, schema, approval and current revision", async () => {
    for (const sources of [["password"], ["text"], ["Employee"], [{ source: "phone" }], [], ["phone", "username"]]) {
      expect((await request("/api/notifications/templates/1/binding", "PUT",
        { revision: (await templateView()).revision, sources })).status).toBe(400);
    }
    expect((await request("/api/notifications/templates/1/binding", "PUT",
      { revision: (await templateView()).revision, sources: ["phone"], extra: "secret" })).status).toBe(400);
    const revision = (await templateView()).revision;
    await pool.query("UPDATE notification_templates SET body='Updated {{1}}.' WHERE id=1");
    expect((await request("/api/notifications/templates/1/binding", "PUT", { revision, sources: ["phone"] })).status).toBe(409);
    await pool.query("UPDATE notification_templates SET status='PENDING' WHERE id=1");
    expect((await saveDefaults()).status).toBe(409);
    await pool.query("UPDATE notification_templates SET status='APPROVED',supported=false WHERE id=1");
    expect((await saveDefaults()).status).toBe(409);
    await pool.query("UPDATE notification_templates SET supported=true,parameter_count=0,body='Fixed notice.' WHERE id=1");
    expect((await saveDefaults([])).status).toBe(200);
    expect((await templateView()).parameter_binding.sources).toEqual([]);
  });
  it("rolls back binding edits if the audit record cannot be saved", async () => {
    await saveDefaults();
    await pool.query(`ALTER TABLE integration_audit ADD CONSTRAINT isolated_audit_failure
      CHECK(action <> 'whatsapp.template_binding_saved') NOT VALID`);
    try {
      expect((await saveDefaults(["phone"])).status).toBe(500);
      expect((await templateView()).parameter_binding.sources).toEqual(["recipient_name"]);
    } finally {
      await pool.query("ALTER TABLE integration_audit DROP CONSTRAINT isolated_audit_failure");
    }
  });
  it("invalidates bindings on account changes, without restoring them on account reversal", async () => {
    await saveDefaults();
    const settings = { waba_id: "1234", phone_number_id: "4567", graph_version: "v23.0", enabled: false };
    expect((await request("/api/notifications/settings", "PUT", settings)).status).toBe(200);
    expect((await templateView()).parameter_binding.needs_review).toBe(true);
    expect((await request("/api/notifications/settings", "PUT", { ...settings, waba_id: "123", phone_number_id: "456" })).status).toBe(200);
    await synchronize([remoteTemplate()]);
    expect((await templateView()).parameter_binding.needs_review).toBe(true);
  });
  it("keeps an unchanged sync valid but permanently disables changed defaults until explicitly re-saved", async () => {
    await saveDefaults();
    await synchronize([remoteTemplate()]);
    expect((await templateView()).parameter_binding.needs_review).toBe(false);
    await synchronize([remoteTemplate({ components: [{ type: "BODY", text: "Changed {{1}} {{2}}." }] })]);
    expect((await templateView()).parameter_binding).toMatchObject({ sources: [], needs_review: true });
    await synchronize([remoteTemplate()]);
    expect((await templateView()).parameter_binding.needs_review).toBe(true);
    expect((await saveDefaults(["phone"])).status).toBe(200);
    expect((await templateView()).parameter_binding).toMatchObject({ sources: ["phone"], needs_review: false });
  });
  it.each(["PAUSED", "REJECTED", "REMOVED", "UNSUPPORTED", "REPLACED"])(
    "requires review after Meta state/identity changes, even after restoration: %s", async change => {
      await saveDefaults();
      const remote = change === "REMOVED" ? [] : [remoteTemplate(change === "UNSUPPORTED"
        ? { components: [{ type: "BODY", text: "Hello {{1}}." }, { type: "BUTTONS", buttons: [] }] }
        : change === "REPLACED" ? { id: "meta2" } : { status: change })];
      await synchronize(remote);
      expect((await templateView()).parameter_binding.needs_review).toBe(true);
      await synchronize([remoteTemplate()]);
      expect((await templateView()).parameter_binding).toMatchObject({ sources: [], needs_review: true });
    });
  it("rejects a stale template revision in previews and queueing, without any provider send", async () => {
    await ready(); await saveDefaults();
    const old = await templateView();
    await synchronize([remoteTemplate({ components: [{ type: "BODY", text: "Changed {{1}}." }] })]);
    const body = { ...requestBody(), parameters: [{ source: "recipient_name" }], template_revision: old.revision };
    const { request_id, confirmed, ...preview } = body;
    expect((await request("/api/notifications/messages/preview", "POST", preview)).status).toBe(409);
    expect((await request("/api/notifications/messages", "POST", body)).status).toBe(409);
    expect((await pool.query("SELECT * FROM notification_messages")).rows).toHaveLength(0);
    expect(graph).toHaveBeenCalledTimes(1); // Read-only Meta synchronization only.
  });
  it("keeps ordinary messaging and sync available before the optional binding migration", async () => {
    await pool.query("ALTER TABLE notification_template_bindings RENAME TO isolated_hidden_bindings");
    try {
      const view = await templateView();
      expect(view.binding_available).toBe(false);
      expect(view.parameter_binding).toBeNull();
      expect((await saveDefaults()).status).toBe(503);
      await synchronize([remoteTemplate()]);
      await ready();
      expect((await queueFixture()).status).toBe(202);
    } finally {
      await pool.query("ALTER TABLE isolated_hidden_bindings RENAME TO notification_template_bindings");
    }
  });
  const internalInput = () => ({ request_id: randomUUID(), title: "Private notice", body: "Fixture internal notification",
    user_ids: [2], section_ids: [], deep_link: "/orders", confirmed: true });
  async function internalReady() {
    await pool.query(`UPDATE roles SET permissions='["view_notifications"]' WHERE id=2;
      INSERT INTO sections VALUES('S2','Other','آخر');
      INSERT INTO users VALUES(3,'outsider','Outsider',NULL,NULL,'active',2,'S2'),
        (4,'inactive','Inactive',NULL,NULL,'inactive',2,'S1');
      INSERT INTO roles VALUES(3,'["view_user_dashboard"]');
      INSERT INTO users VALUES(5,'no_access','No access',NULL,NULL,'active',3,'S1');`);
  }
  it("delivers once per eligible user across overlapping user/section targets and concurrent retries", async () => {
    await internalReady();
    const input = { ...internalInput(), section_ids: ["S1"] };
    const responses = await Promise.all([
      request("/api/notifications/internal", "POST", input, ["manage_alerts"]),
      request("/api/notifications/internal", "POST", input, ["manage_alerts"]),
    ]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 201]);
    const rows = (await pool.query("SELECT user_id FROM internal_notifications ORDER BY user_id")).rows;
    expect(rows).toEqual([{ user_id: 1 }, { user_id: 2 }]);
    expect((await request("/api/notifications/internal", "POST", { ...input, body: "Changed" }, ["manage_alerts"])).status).toBe(409);
    expect((await request("/api/notifications/internal", "POST", input, ["manage_alerts"], { "x-test-user": "2" })).status).toBe(409);
  });
  it("isolates inboxes and read state even from administrators and ignores user spoofing", async () => {
    await internalReady();
    await request("/api/notifications/internal", "POST", internalInput());
    const path = "/api/notifications/internal";
    expect((await (await request(`${path}?user_id=2`)).json()).rows).toEqual([]);
    expect((await (await request(`${path}/unread-count`)).json()).count).toBe(0);
    const headers = { "x-test-user": "2" }, permissions = ["view_notifications"];
    const first = await request(path, "GET", undefined, permissions, headers);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const { rows } = await first.json();
    expect(rows).toHaveLength(1);
    expect(rows[0].deep_link).toBeNull(); // Recipient cannot read orders.
    expect(rows[0].user_id).toBeUndefined();
    expect((await request(`${path}/${rows[0].id}/read`, "POST", { user_id: 2 })).status).toBe(404);
    expect((await request(`${path}/2147483647/read`, "POST", {}, permissions, headers)).status).toBe(404);
    const read = await (await request(`${path}/${rows[0].id}/read`, "POST", {}, permissions, headers)).json();
    expect(read.read_at).toBeTruthy();
    expect((await (await request(`${path}/${rows[0].id}/read`, "POST", {}, permissions, headers)).json()).read_at).toBe(read.read_at);
    // Fresh HTTP requests re-read database state, not in-memory/session state.
    expect((await (await request(path, "GET", undefined, permissions, headers)).json()).rows[0].read_at).toBe(read.read_at);
    expect((await (await request(`${path}/unread-count`, "GET", undefined, permissions, headers)).json()).count).toBe(0);
    expect((await (await request(`${path}?unread=true`, "GET", undefined, permissions, headers)).json()).total).toBe(0);
  });
  it("limits read-all to the current owner and the displayed snapshot", async () => {
    await internalReady();
    await request("/api/notifications/internal", "POST", { ...internalInput(), user_ids: [2, 3] });
    const through = (await pool.query("SELECT id FROM internal_notifications WHERE user_id=2")).rows[0].id;
    await request("/api/notifications/internal", "POST", internalInput());
    expect((await request("/api/notifications/internal/read-all", "POST", { through_id: through },
      ["view_notifications"], { "x-test-user": "2" })).status).toBe(200);
    const result = await pool.query("SELECT user_id,read_at IS NULL AS unread FROM internal_notifications ORDER BY id");
    expect(result.rows).toEqual([{ user_id: 2, unread: false }, { user_id: 3, unread: true }, { user_id: 2, unread: true }]);
  });
  it.each([[], ["view_user_dashboard"], ["view_notifications"], ["view_alerts"], ["manage_whatsapp"]].map(permissions => ({ permissions })))(
    "enforces least privilege for internal sending and recipient lookup: $permissions", async ({ permissions }) => {
      expect((await request("/api/notifications/internal", "POST", internalInput(), permissions)).status).toBe(permissions.length ? 403 : 401);
      expect((await request("/api/notifications/internal/targets", "GET", undefined, permissions)).status).toBe(permissions.length ? 403 : 401);
    });
  it.each(["manage_alerts", "send_notifications"])("allows minimum sender permission %s without requiring WhatsApp or HR access", async permission => {
    await internalReady();
    const result = await request("/api/notifications/internal/targets?section_id=S1", "GET", undefined, [permission]);
    expect(result.status).toBe(200);
    const data = await result.json();
    expect(data.rows.map((r: any) => r.id)).toEqual([1, 2]);
    expect(data.rows[0].phone).toBeUndefined();
    expect((await request("/api/notifications/internal", "POST", internalInput(), [permission])).status).toBe(201);
  });
  it.each(["view_notifications", "manage_alerts"])("does not expose WhatsApp messages or phone numbers to personal/internal roles: %s", async permission => {
    for (const endpoint of ["overview", "settings", "recipients", "sections", "messages", "templates"]) {
      expect((await request(`/api/notifications/${endpoint}`, "GET", undefined, [permission])).status).toBe(403);
    }
    expect((await request("/api/notifications/internal", "GET", undefined, [permission])).status).toBe(200);
  });
  it("validates targets, confirmation, boundaries, unsafe links and paginated personal inboxes", async () => {
    await internalReady();
    for (const deep_link of ["https://example.com", "//example.com", "/orders?redirect=https://example.com", "/orders/1", "/%6frders", "javascript:alert(1)"]) {
      expect((await request("/api/notifications/internal", "POST", { ...internalInput(), deep_link })).status).toBe(400);
    }
    for (const extra of [{ confirmed: false }, { title: " " }, { body: "x".repeat(4001) }, { user_ids: [], section_ids: [] }]) {
      expect((await request("/api/notifications/internal", "POST", { ...internalInput(), ...extra })).status).toBe(400);
    }
    for (const user_ids of [[999], [4], [5], [2, 999]]) {
      expect((await request("/api/notifications/internal", "POST", { ...internalInput(), user_ids })).status).toBe(409);
    }
    expect((await pool.query("SELECT count(*)::int AS count FROM internal_notifications")).rows[0].count).toBe(0);
    await request("/api/notifications/internal", "POST", internalInput());
    await request("/api/notifications/internal", "POST", { ...internalInput(), title: "Second" });
    const list = await (await request("/api/notifications/internal?limit=1&offset=1", "GET", undefined, ["view_notifications", "view_orders"], { "x-test-user": "2" })).json();
    expect(list.total).toBe(2); expect(list.rows).toHaveLength(1); expect(list.rows[0].title).toBe("Private notice");
    expect(list.rows[0].deep_link).toBe("/orders");
  });
  it("preserves warehouse-only navigation policy instead of delivering unreachable alerts", async () => {
    await internalReady();
    await pool.query(`INSERT INTO roles VALUES(4,'["view_notifications","view_user_dashboard","view_finished_inventory"]');
      INSERT INTO users VALUES(6,'keeper','Keeper',NULL,NULL,'active',4,'S1');`);
    const targets = await (await request("/api/notifications/internal/targets")).json();
    expect(targets.rows.map((r: any) => r.id)).not.toContain(6);
    expect((await request("/api/notifications/internal", "POST", { ...internalInput(), user_ids: [6] })).status).toBe(409);
    expect((await request("/api/notifications/internal", "POST", { ...internalInput(), user_ids: [], section_ids: ["S1"] })).status).toBe(201);
    expect((await pool.query("SELECT id FROM internal_notifications WHERE user_id=6")).rows).toHaveLength(0);
  });
  it.each([[], ["*"], ["manage_settings"], ["manage_roles"], ["manage_whatsapp"]].map(grants => ({ grants })))("restricts API key management to explicit admins: $grants", async ({ grants }) => {
    expect((await request("/api/integrations/keys", "GET", undefined, grants)).status).toBe(grants.length ? 403 : 401);
  });
  it("mints once-only scoped keys, stores hashes, and revokes access immediately", async () => {
    const response = await request("/api/integrations/keys", "POST", { name: "Personnel", scopes: ["users:read"], expires_at: new Date(Date.now() + 86400000).toISOString() });
    expect(response.status).toBe(201);
    const { token, key } = await response.json();
    expect((await pool.query("SELECT key_hash FROM integration_api_keys WHERE id=$1", [key.id])).rows[0].key_hash).toBe(hashKey(token));
    expect(JSON.stringify(await (await request("/api/integrations/keys")).json())).not.toContain(token);
    const auth = { Authorization: `Bearer ${token}` };
    const users = await request("/api/integration/v1/users", "GET", undefined, [], auth);
    expect(users.status).toBe(200);
    const payload = await users.json();
    expect(payload.rows).toHaveLength(2);
    expect(Object.keys(payload.rows[0])).toEqual(["id", "username", "display_name", "display_name_ar"]);
    expect((await request("/api/integration/v1/orders", "GET", undefined, [], auth)).status).toBe(403);
    expect((await request("/api/integration/v1/users")).status).toBe(401);
    expect((await request(`/api/integrations/keys/${key.id}/revoke`, "POST", {})).status).toBe(200);
    expect((await request("/api/integration/v1/users", "GET", undefined, [], auth)).status).toBe(401);
  });
  it("enforces API expiry, issuer authority, and database-backed rate limits", async () => {
    const { token, key } = await (await request("/api/integrations/keys", "POST",
      { name: "Read", scopes: ["users:read"], expires_at: new Date(Date.now() + 86400000).toISOString() })).json();
    const auth = { Authorization: `Bearer ${token}` };
    await pool.query("UPDATE integration_api_keys SET window_count=120 WHERE id=$1", [key.id]);
    expect((await request("/api/integration/v1/users", "GET", undefined, [], auth)).status).toBe(429);
    await pool.query("UPDATE integration_api_keys SET window_count=0,expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [key.id]);
    expect((await request("/api/integration/v1/users", "GET", undefined, [], auth)).status).toBe(401);
    await pool.query("UPDATE integration_api_keys SET expires_at=clock_timestamp()+interval '1 day'; UPDATE users SET status='inactive' WHERE id=1");
    expect((await request("/api/integration/v1/users", "GET", undefined, [], auth)).status).toBe(401);
  });
  it("preserves encrypted external secrets on edits and never returns them", async () => {
    const input = { name: "Future ERP", provider: "generic", base_url: "https://example.com", enabled: false, secret: "private-fixture-value" };
    const response = await request("/api/integrations/connections", "POST", input);
    expect(response.status).toBe(201);
    const row = await response.json();
    expect(row.has_secret).toBe(true);
    expect(JSON.stringify(row)).not.toContain(input.secret);
    const before = (await pool.query("SELECT secret_ciphertext FROM integration_external_connections WHERE id=$1", [row.id])).rows[0].secret_ciphertext;
    expect(before).not.toContain(input.secret);
    const { secret, ...edit } = input;
    expect((await request(`/api/integrations/connections/${row.id}`, "PUT", { ...edit, name: "Renamed" })).status).toBe(200);
    expect((await pool.query("SELECT secret_ciphertext FROM integration_external_connections WHERE id=$1", [row.id])).rows[0].secret_ciphertext).toBe(before);
    expect((await request(`/api/integrations/connections/${row.id}`, "DELETE")).status).toBe(200);
    expect(graph).not.toHaveBeenCalled();
  });
  it("keeps external channels disabled, enables internal notifications and requires consent tied to the current phone", async () => {
    const overview = await (await request("/api/notifications/overview")).json();
    expect(overview.channels).toEqual({ whatsapp: false, sms: false, internal: true });
    const { request_id, confirmed, ...preview } = requestBody();
    const result = await (await request("/api/notifications/messages/preview", "POST", preview)).json();
    expect(result.recipients[0]).toMatchObject({ eligible: false, reason: "CONSENT_REQUIRED" });
    expect((await request("/api/notifications/messages", "POST", requestBody())).status).toBe(409);
    await ready();
    await pool.query("UPDATE users SET phone='0551234568' WHERE id=2");
    expect((await request("/api/notifications/messages", "POST", requestBody())).status).toBe(409);
    expect(graph).not.toHaveBeenCalled();
  });
  it("resolves dropdown sources per recipient and persists the exact personalized messages", async () => {
    await ready();
    await pool.query(`INSERT INTO users VALUES(3,'second','Second','الثاني','0551234568','active',2,'S1');
      INSERT INTO notification_consents(user_id,consented,phone,consented_at,recorded_by)
        VALUES(3,true,'966551234568',clock_timestamp(),1);
      UPDATE notification_templates SET body='Name {{1}} login {{2}} phone {{3}}.',parameter_count=3`);
    const input = { ...requestBody(), user_ids: [2, 3],
      parameters: [{ source: "recipient_name" }, { source: "username" }, { source: "phone" }] };
    const { request_id, confirmed, ...previewInput } = input;
    const response = await request("/api/notifications/messages/preview", "POST", previewInput);
    expect(response.status).toBe(200);
    const preview = await response.json();
    expect(preview.recipients.map((r: any) => ({ body: r.body, parameters: r.parameters, eligible: r.eligible }))).toEqual([
      { body: "Name الموظف login worker phone 966551234567.", parameters: ["الموظف", "worker", "966551234567"], eligible: true },
      { body: "Name الثاني login second phone 966551234568.", parameters: ["الثاني", "second", "966551234568"], eligible: true },
    ]);
    const responses = await Promise.all([
      request("/api/notifications/messages", "POST", { ...input, preview_token: preview.preview_token }),
      request("/api/notifications/messages", "POST", { ...input, preview_token: preview.preview_token }),
    ]);
    expect(responses.map(r => r.status)).toEqual([202, 202]);
    const stored = (await pool.query("SELECT body,parameters FROM notification_messages ORDER BY user_id")).rows;
    expect(stored).toEqual(preview.recipients.map((r: any) => ({ body: r.body, parameters: r.parameters })));
    expect((await request("/api/notifications/messages", "POST", {
      ...input, parameters: [{ source: "username" }, { source: "username" }, { source: "phone" }],
    })).status).toBe(409);
    expect(graph).not.toHaveBeenCalled();
  });
  it("rejects an English recipient name changed after preview, then permits a new confirmation", async () => {
    await ready();
    await pool.query("UPDATE notification_templates SET language='en'");
    const input = { ...requestBody(), parameters: [{ source: "recipient_name" }] };
    const { request_id, confirmed, ...previewInput } = input;
    const preview = await (await request("/api/notifications/messages/preview", "POST", previewInput)).json();
    expect(preview.recipients[0].body).toBe("Hello Worker.");
    await pool.query("UPDATE users SET display_name='Updated' WHERE id=2");
    const rejected = await request("/api/notifications/messages", "POST", { ...input, preview_token: preview.preview_token });
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).code).toBe("PREVIEW_REQUIRED");
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(0);
    expect((await pool.query("SELECT * FROM notification_messages")).rows).toHaveLength(0);
    expect((await request("/api/notifications/messages", "POST", await proofFor(input))).status).toBe(202);
    expect((await pool.query("SELECT body,parameters FROM notification_messages")).rows[0]).toEqual({
      body: "Hello Updated.", parameters: ["Updated"],
    });
  });
  it.each([
    ["recipient_name", "UPDATE users SET display_name_ar='اسم جديد' WHERE id=2"],
    ["username", "UPDATE users SET username='changed' WHERE id=2"],
    ["phone", `UPDATE users SET phone='0551234568' WHERE id=2;
      UPDATE notification_consents SET phone='966551234568' WHERE user_id=2`],
  ])("rejects changed legacy %s values rather than silently sending new text", async (source, sql) => {
    await ready();
    const input = await proofFor({ ...requestBody(), parameters: [{ source }] });
    await pool.query(sql);
    const response = await request("/api/notifications/messages", "POST", input);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PREVIEW_REQUIRED");
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(0);
    expect((await pool.query("SELECT * FROM notification_messages")).rows).toHaveLength(0);
    expect(graph).not.toHaveBeenCalled();
  });
  it.each([
    "UPDATE notification_templates SET body='Changed {{1}}.'",
    "UPDATE notification_templates SET name='changed_template'",
    "UPDATE notification_templates SET language='en'",
    "UPDATE notification_templates SET meta_id='replacement'",
    "UPDATE notification_templates SET status='PAUSED'",
    "UPDATE notification_templates SET supported=false",
    "UPDATE notification_templates SET parameter_count=2",
  ])("binds proof to authoritative template state even without a client revision: %s", async sql => {
    await ready();
    const input = await proofFor(requestBody());
    await pool.query(sql);
    const response = await request("/api/notifications/messages", "POST", input);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PREVIEW_REQUIRED");
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(0);
    expect((await pool.query("SELECT * FROM notification_messages")).rows).toHaveLength(0);
    expect(graph).not.toHaveBeenCalled();
  });
  it("requires a signed, unexpired, actor-bound proof on the legacy literal path", async () => {
    await ready();
    const input = await proofFor(requestBody());
    const { preview_token, ...withoutProof } = input;
    for (const body of [withoutProof, { ...input, preview_token: preview_token + "x" }]) {
      expect((await request("/api/notifications/messages", "POST", body)).status).toBe(409);
    }
    expect((await request("/api/notifications/messages", "POST", input, ["admin"], { "x-test-user": "2" })).status).toBe(409);
    expect((await request("/api/notifications/messages", "POST", input, ["view_notifications"])).status).toBe(403);
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 901000);
    try {
      expect((await request("/api/notifications/messages", "POST", input)).status).toBe(409);
    } finally { clock.mockRestore(); }
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(0);
    expect(graph).not.toHaveBeenCalled();
  });
  it("rejects changed recipients or category and rolls back the entire multi-recipient intent", async () => {
    await ready();
    await pool.query(`INSERT INTO users VALUES(3,'second','Second','الثاني','0551234568','active',2,'S1');
      INSERT INTO notification_consents(user_id,consented,phone,consented_at,recorded_by)
        VALUES(3,true,'966551234568',clock_timestamp(),1)`);
    const input = await proofFor({ ...requestBody(), user_ids: [2, 3], parameters: [{ source: "username" }] });
    for (const extra of [{ user_ids: [2] }, { category: "account" }]) {
      expect((await request("/api/notifications/messages", "POST", { ...input, ...extra })).status).toBe(409);
    }
    await pool.query("UPDATE users SET username='changed_second' WHERE id=3");
    expect((await request("/api/notifications/messages", "POST", input)).status).toBe(409);
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(0);
    expect((await pool.query("SELECT * FROM notification_messages")).rows).toHaveLength(0);
    expect(graph).not.toHaveBeenCalled();
  });
  it("recovers a saved batch before proof expiry and data checks, without changing stored text", async () => {
    await ready();
    const input = await proofFor({ ...requestBody(), parameters: [{ source: "username" }] });
    expect((await request("/api/notifications/messages", "POST", input)).status).toBe(202);
    await pool.query(`UPDATE users SET username='changed' WHERE id=2;
      UPDATE notification_templates SET body='Changed {{1}}.';
      UPDATE notification_settings SET enabled=false;
      UPDATE notification_consents SET consented=false`);
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 901000);
    try {
      const response = await request("/api/notifications/messages", "POST", input);
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({ duplicate: true, queued: 0 });
      expect((await request("/api/notifications/messages", "POST", input, ["admin"], { "x-test-user": "2" })).status).toBe(409);
      expect((await request("/api/notifications/messages", "POST", input, ["view_notifications"])).status).toBe(403);
    } finally { clock.mockRestore(); }
    expect((await pool.query("SELECT body,parameters FROM notification_messages")).rows).toEqual([
      { body: "Hello worker.", parameters: ["worker"] },
    ]);
    expect(graph).not.toHaveBeenCalled();
  });
  it.each(["password", "password_hash", "email", "", "__proto__"])("rejects unsupported source %s without exposing account data", async source => {
    await ready();
    const input = { ...requestBody(), parameters: [{ source }] };
    const { request_id, confirmed, ...previewInput } = input;
    expect((await request("/api/notifications/messages/preview", "POST", previewInput)).status).toBe(400);
    expect((await request("/api/notifications/messages", "POST", input)).status).toBe(400);
    expect((await pool.query("SELECT count(*)::int count FROM notification_messages")).rows[0].count).toBe(0);
  });
  it("rejects spoofed values and wrong dropdown counts, preserving zero-parameter templates", async () => {
    await ready();
    for (const parameters of [[{ source: "username", value: "spoofed" }], [], [{ source: "username" }, { source: "phone" }]]) {
      expect((await request("/api/notifications/messages", "POST", { ...requestBody(), parameters, preview_token: "invalid" })).status).toBe(parameters.length === 1 ? 400 : 409);
    }
    await pool.query("UPDATE notification_templates SET body='Fixed notice.',parameter_count=0");
    expect((await request("/api/notifications/messages", "POST", await proofFor({ ...requestBody(), parameters: [] }))).status).toBe(202);
    expect((await pool.query("SELECT body,parameters FROM notification_messages")).rows[0]).toEqual({ body: "Fixed notice.", parameters: [] });
  });
  it.each([null, "", "   ", "bad\nvalue", "a".repeat(1025)])("blocks the entire batch when an automatic field is missing or invalid: %s", async username => {
    await ready();
    await pool.query(`INSERT INTO users VALUES(3,'second','Second','الثاني','0551234568','active',2,'S1');
      INSERT INTO notification_consents(user_id,consented,phone,consented_at,recorded_by)
        VALUES(3,true,'966551234568',clock_timestamp(),1)`);
    await pool.query("UPDATE users SET username=$1 WHERE id=3", [username]);
    const input = { ...requestBody(), user_ids: [2, 3], parameters: [{ source: "username" }] };
    const { request_id, confirmed, ...previewInput } = input;
    const preview = await (await request("/api/notifications/messages/preview", "POST", previewInput)).json();
    expect(preview.recipients[0].eligible).toBe(true);
    expect(preview.recipients[1]).toMatchObject({ eligible: false,
      reason: !username?.trim() ? "MISSING_PARAMETER_DATA" : "INVALID_PARAMETER_DATA" });
    expect((await request("/api/notifications/messages", "POST", { ...input, preview_token: preview.preview_token })).status).toBe(409);
    expect((await pool.query("SELECT count(*)::int count FROM notification_batches")).rows[0].count).toBe(0);
    expect((await pool.query("SELECT count(*)::int count FROM notification_messages")).rows[0].count).toBe(0);
  });
  it("renders replacement markers and HTML as literal data without recursive interpolation", async () => {
    await ready();
    await pool.query("UPDATE users SET username=$1 WHERE id=2", ["$& {{1}} <img src=x>"]);
    const input = { ...requestBody(), parameters: [{ source: "username" }] };
    expect((await request("/api/notifications/messages", "POST", await proofFor(input))).status).toBe(202);
    expect((await pool.query("SELECT body FROM notification_messages")).rows[0].body).toBe("Hello $& {{1}} <img src=x>.");
  });
  it("queues a confirmed intent once even with concurrent duplicate requests", async () => {
    await ready();
    const input = await proofFor(requestBody());
    const responses = await Promise.all([request("/api/notifications/messages", "POST", input), request("/api/notifications/messages", "POST", input)]);
    expect(responses.map(r => r.status)).toEqual([202, 202]);
    const results = await Promise.all(responses.map(r => r.json()));
    expect(results.filter(r => r.duplicate)).toHaveLength(1);
    expect((await pool.query("SELECT count(*)::int count FROM notification_messages")).rows[0].count).toBe(1);
    expect((await request("/api/notifications/messages", "POST", { ...input, parameters: ["Changed"] })).status).toBe(409);
    expect((await request("/api/notifications/messages", "POST", requestBody(), ["manage_alerts"])).status).toBe(403);
  });
  it("distinguishes acceptance from delivery and applies signed webhooks monotonically", async () => {
    await ready();
    await queueFixture();
    graph.mockResolvedValue({ messages: [{ id: "wamid.fixture" }] });
    await dispatchOne(db, graph);
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("accepted");
    const webhook = async (status: string, signatureValid = true) => {
      const body = { object: "whatsapp_business_account", entry: [{ id: "123", changes: [{
        field: "messages", value: { metadata: { phone_number_id: "456" }, statuses: [{ id: "wamid.fixture", status, timestamp: "123" }] },
      }] }] };
      const signature = `sha256=${createHmac("sha256", signatureValid ? appSecret : "wrong").update(JSON.stringify(body)).digest("hex")}`;
      return request("/api/notifications/webhook", "POST", body, [], { "x-hub-signature-256": signature });
    };
    expect((await webhook("delivered", false)).status).toBe(403);
    expect((await webhook("sent")).status).toBe(200);
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("sent");
    expect((await webhook("failed")).status).toBe(200);
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("failed");
    expect((await webhook("delivered")).status).toBe(200);
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("delivered");
    await webhook("sent"); await webhook("failed");
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("delivered");
    expect((await webhook("read")).status).toBe(200);
    await webhook("sent"); await webhook("failed"); await webhook("read");
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("read");
    expect((await pool.query("SELECT count(*)::int AS count FROM notification_delivery_events")).rows[0].count).toBe(4);
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("never retries unknown network outcomes, but allows explicit retry of rejected sends", async () => {
    await ready();
    await queueFixture();
    graph.mockRejectedValue(new GraphError("NETWORK_OUTCOME_UNKNOWN", false));
    await dispatchOne(db, graph);
    const row = (await pool.query("SELECT id,status FROM notification_messages")).rows[0];
    expect(row.status).toBe("unknown");
    expect((await request(`/api/notifications/messages/${row.id}/retry`, "POST", {})).status).toBe(409);
    await dispatchOne(db, graph);
    expect(graph).toHaveBeenCalledTimes(1);
    await queueFixture();
    graph.mockRejectedValue(new GraphError("131026", true));
    await dispatchOne(db, graph);
    const failed = (await pool.query("SELECT id FROM notification_messages WHERE status='failed'")).rows[0];
    expect((await request(`/api/notifications/messages/${failed.id}/retry`, "POST", {})).status).toBe(200);
  });
  it.each(["190", "132001"])("records definitive provider rejection %s without automatically resending", async code => {
    await ready();
    await queueFixture();
    graph.mockRejectedValue(new GraphError(code, true));
    await dispatchOne(db, graph);
    expect((await pool.query("SELECT status,error_code,retryable FROM notification_messages")).rows[0])
      .toMatchObject({ status: "failed", error_code: code, retryable: true });
    await dispatchOne(db, graph);
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("does not resend when the database loses the acknowledgement after Meta acceptance", async () => {
    await ready();
    await queueFixture();
    graph.mockResolvedValue({ messages: [{ id: "wamid.accepted.before-db-failure" }] });
    const failingDb: Database = {
      query: db.query.bind(db),
      connect: async () => {
        const client = await db.connect();
        return {
          query: async (text, values) => {
            if (text.includes("SET provider_id=$2,status='accepted'"))
              throw new Error("Synthetic database failure after provider acceptance");
            return client.query(text, values);
          },
          release: () => client.release(),
        };
      },
    };
    await expect(dispatchOne(failingDb, graph)).rejects.toThrow("Synthetic database failure");
    expect((await pool.query("SELECT status,attempts,provider_id FROM notification_messages")).rows[0])
      .toMatchObject({ status: "sending", attempts: 1, provider_id: null });
    await pool.query("UPDATE notification_messages SET attempt_started_at=clock_timestamp()-interval '6 minutes'");
    await dispatchOne(db, graph);
    const row = (await pool.query("SELECT id,status,error_code,retryable FROM notification_messages")).rows[0];
    expect(row).toMatchObject({ status: "unknown", error_code: "INTERRUPTED_OUTCOME_UNKNOWN", retryable: false });
    expect((await request(`/api/notifications/messages/${row.id}/retry`, "POST", {})).status).toBe(409);
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("rechecks consent at dispatch and supports cancellation without provider calls", async () => {
    await ready();
    await queueFixture();
    const row = (await pool.query("SELECT id FROM notification_messages")).rows[0];
    expect((await request(`/api/notifications/messages/${row.id}/cancel`, "POST", {})).status).toBe(200);
    await dispatchOne(db, graph);
    expect(graph).not.toHaveBeenCalled();
    await queueFixture();
    await request("/api/notifications/recipients/2/consent", "PATCH", { consented: false });
    await dispatchOne(db, graph);
    expect(graph).not.toHaveBeenCalled();
    expect((await pool.query("SELECT status FROM notification_messages ORDER BY id DESC LIMIT 1")).rows[0].status).toBe("failed");
  });
  it("reconciles delivery events that commit after the provider acknowledgement race", async () => {
    await ready();
    await queueFixture();
    graph.mockResolvedValue({ messages: [{ id: "wamid.race" }] });
    await dispatchOne(db, graph);
    await pool.query(`INSERT INTO notification_delivery_events(event_key,provider_id,status)
      VALUES('race-fixture','wamid.race','delivered')`);
    await dispatchOne(db, graph);
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("delivered");
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("drains ordinary WhatsApp messages before the attendance migration is applied", async () => {
    await pool.query(`DROP TABLE notification_attendance_settings;
      ALTER TABLE notification_batches DROP COLUMN attendance_context`);
    try {
      await ready();
      expect((await queueFixture()).status).toBe(202);
      graph.mockResolvedValueOnce({messages:[{id:"wamid.pre-attendance-schema"}]});
      expect(await dispatchOne(db,graph)).toBe(true);
      expect(graph).toHaveBeenCalledTimes(1);
      expect((await pool.query("SELECT status,attempts FROM notification_messages")).rows[0])
        .toMatchObject({status:"accepted",attempts:1});
    } finally {
      await pool.query(readFileSync("migrations/0025_attendance_notifications.sql","utf8"));
    }
    expect((await pool.query("SELECT enabled FROM notification_attendance_settings")).rows[0].enabled).toBe(false);
  });
  it("never returns webhook secrets and invalidates old-account templates", async () => {
    await ready();
    const publicSettings = await (await request("/api/notifications/settings")).json();
    expect(publicSettings.has_app_secret).toBe(true);
    expect(JSON.stringify(publicSettings)).not.toContain(appSecret);
    expect((await request("/api/notifications/settings", "PUT", {
      waba_id: "789", phone_number_id: "999", graph_version: "v23.0", enabled: false,
    })).status).toBe(200);
    expect((await pool.query("SELECT status FROM notification_templates")).rows[0].status).toBe("STALE");
  });
  it("uses the project app secret without copying it to settings or changing it through the API", async () => {
    await ready();
    await pool.query("UPDATE notification_settings SET app_secret_ciphertext=NULL,enabled=false");
    const projectSecret = "isolated-project-meta-secret-fixture";
    const replaced = jest.replaceProperty(process, "env", {
      SESSION_SECRET: fixtureSecret, META_APP_SECRET: projectSecret,
    });
    try {
      const before = await (await request("/api/notifications/settings")).json();
      expect(before).toMatchObject({ enabled: false, has_app_secret: true, app_secret_source: "environment" });
      const input = { waba_id: "123", phone_number_id: "456", graph_version: "v23.0", enabled: true };
      expect((await request("/api/notifications/settings", "PUT", input)).status).toBe(200);
      expect((await pool.query("SELECT app_secret_ciphertext FROM notification_settings")).rows[0].app_secret_ciphertext).toBeNull();
      expect((await request("/api/notifications/settings", "PUT", { ...input, app_secret: "unused-manual-secret-fixture" })).status).toBe(409);
      const response = await request("/api/notifications/settings");
      expect(JSON.stringify(await response.json())).not.toContain(projectSecret);
      expect((await queueFixture()).status).toBe(202);
      expect(graph).not.toHaveBeenCalled();
    } finally {
      replaced.restore();
    }
  });
  it("synchronizes templates and submits drafts through only the configured Meta account", async () => {
    graph.mockResolvedValueOnce({ data: [{ id: "new", name: "notice", language: "ar", status: "APPROVED", category: "UTILITY",
      components: [{ type: "BODY", text: "Notice." }] }] });
    expect((await request("/api/notifications/templates/sync", "POST", {})).status).toBe(200);
    expect((await pool.query("SELECT status FROM notification_templates WHERE meta_id='meta1'")).rows[0].status).toBe("REMOVED");
    graph.mockResolvedValueOnce({ id: "draft", status: "PENDING" });
    expect((await request("/api/notifications/templates", "POST", { name: "new_notice", language: "ar", category: "UTILITY", body: "Hello {{1}}." })).status).toBe(201);
    expect(graph.mock.calls[1][0]).toBe("/v23.0/123/message_templates");
    expect((await request("/api/notifications/templates/sync", "POST", {}, ["view_notifications"])).status).toBe(403);
  });
});
