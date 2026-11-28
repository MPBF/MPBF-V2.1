import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { createNotificationsRouter } from "../server/notifications/routes";
import { encryptCredential } from "../server/integrations/security";
import { saveTemplate, syncTemplates } from "../server/notifications/service";
import type { Database } from "../server/integrations/common";

jest.mock("../server/db", () => ({ pool: {} }));
jest.mock("../server/auth", () => ({
  requireAnyPermission: (...grants: string[]) => (req: any, res: any, next: any) =>
    !req.user ? res.status(401).json({}) : grants.some(p => req.user.permissions.includes(p) || (p !== "admin" && req.user.permissions.includes("*")))
      ? next() : res.status(403).json({}),
}));
const socket = process.env.NOTIFICATIONS_TEST_SOCKET;
if (socket && !/^\/tmp\/notifications-test-[\w-]+$/.test(socket)) throw new Error("Disposable PostgreSQL required");
(socket ? describe : describe.skip)("saved notification variables on disposable PostgreSQL", () => {
  let pool: Pool, server: ReturnType<ReturnType<typeof express>["listen"]>, origin: string;
  const schema = `notification_variables_${process.pid}`;
  const secret = "isolated-variable-proof-and-encryption-secret";
  const request = (path: string, method = "GET", body?: unknown, permissions: string[] = ["admin"], actor = 1) =>
    fetch(`${origin}/api/notifications${path}`, { method, headers: { "Content-Type": "application/json",
      "x-test-permissions": JSON.stringify(permissions), "x-test-actor": String(actor) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  beforeAll(async () => {
    jest.replaceProperty(process, "env", { ...process.env, SESSION_SECRET: secret });
    pool = new Pool({ host: socket!, port: 5432, database: "postgres", user: "runner", max: 5, options: `-c search_path=${schema}` });
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE sections(id text PRIMARY KEY,name text,name_ar text);
      CREATE TABLE users(id integer PRIMARY KEY,username text,display_name text,display_name_ar text,phone text,status text,section_id text);
      CREATE TABLE customers(id text PRIMARY KEY,name text,name_ar text,code text,phone text);
      CREATE TABLE orders(id integer PRIMARY KEY,order_number text,status text,customer_id text,created_at timestamptz,delivery_date date);
      CREATE TABLE production_orders(id integer PRIMARY KEY,production_order_number text,status text,quantity_kg numeric);
      CREATE TABLE shift_definitions(id text PRIMARY KEY,name_ar text,name_en text,start_time text,end_time text,break_minutes int,late_checkout_minutes int);
      CREATE TABLE user_shift_assignments(id int PRIMARY KEY,user_id int,shift_id text,assigned_at timestamptz,unassigned_at timestamptz);
      CREATE TABLE attendance_sessions(id int PRIMARY KEY,user_id int,shift_date date,shift_start_at timestamptz,shift_end_at timestamptz,
        expected_minutes int,check_in_at timestamptz,check_out_at timestamptz);
      CREATE TABLE attendance_events(id int PRIMARY KEY,user_id int,shift_assignment_id int,session_id int,action text,occurred_at timestamptz);`);
    await pool.query(readFileSync("migrations/0024_notifications_integrations.sql", "utf8"));
    await pool.query(readFileSync("migrations/0028_notification_template_variables.sql", "utf8"));
    await pool.query(readFileSync("migrations/0028_notification_template_bindings.sql", "utf8"));
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      const permissions = JSON.parse(String(req.headers["x-test-permissions"] || "[]"));
      if (permissions.length) req.user = { id: Number(req.headers["x-test-actor"] || 1), permissions };
      next();
    });
    app.use("/api/notifications", createNotificationsRouter(pool as unknown as Database, async () => { throw new Error("Provider calls forbidden"); }));
    app.use((error: any, _req: any, res: any, _next: any) =>
      res.status(error.name === "ZodError" ? 400 : error.status ?? 500).json({ message: error.message }));
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  beforeEach(async () => {
    await pool.query(`TRUNCATE users,sections,notification_templates,notification_consents,notification_messages,
      notification_batches,integration_audit,customers,orders,production_orders,shift_definitions,user_shift_assignments,
      attendance_sessions,attendance_events RESTART IDENTITY CASCADE;
      INSERT INTO sections VALUES('S1','Factory','المصنع');
      INSERT INTO users VALUES(1,'admin','Admin','المسؤول',NULL,'active','S1'),
        (2,'worker','Worker','الموظف','0551234567','active','S1'),(3,'other','Other','آخر','0551234568','active','S1');
      INSERT INTO notification_consents(user_id,consented,phone,recorded_by) VALUES
        (2,true,'966551234567',1),(3,true,'966551234568',1);
      INSERT INTO notification_templates(meta_id,name,language,status,category,body,parameter_count,supported,components)
        VALUES('meta1','variable_notice','ar','APPROVED','UTILITY','Hello {{1}}.',1,true,'[]');
      INSERT INTO customers VALUES('C1','Customer','العميل','CU-1','0550000000');
      INSERT INTO orders VALUES(7,'O-7','waiting','C1','2026-01-01T22:00:00Z','2026-01-10');
      INSERT INTO production_orders VALUES(9,'PO-9','active',1234.50);
      INSERT INTO shift_definitions VALUES('night','ليلي','Night','22:00','06:00',30,15);
      INSERT INTO user_shift_assignments VALUES(1,2,'night','2025-01-01T00:00:00Z',NULL);
      INSERT INTO attendance_sessions VALUES(1,2,'2026-01-01','2026-01-01T19:00:00Z','2026-01-02T03:00:00Z',450,
        '2026-01-01T19:00:00Z','2026-01-02T04:00:00Z');
      INSERT INTO attendance_events VALUES
        (1,2,1,1,'check_in','2026-01-01T19:00:00Z'),(2,2,1,1,'break_start','2026-01-01T23:00:00Z'),
        (3,2,1,1,'break_end','2026-01-01T23:30:00Z'),(4,2,1,1,'check_out','2026-01-02T04:00:00Z');`);
    await pool.query(`UPDATE notification_settings SET waba_id='123',phone_number_id='456',enabled=true,app_secret_ciphertext=$1,verify_token_ciphertext=$2`,
      [encryptCredential("test-app-secret-value", "whatsapp:app_secret", secret), encryptCredential("test-verification-value", "whatsapp:verify_token", secret)]);
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
    jest.restoreAllMocks();
  });
  const templates = async () => (await (await request("/templates")).json()).rows;
  async function configure(sources: string[]) {
    await pool.query("UPDATE notification_templates SET parameter_count=$1,body=$2 WHERE id=1",
      [sources.length, `Hello ${sources.map((_, i) => `{{${i + 1}}}`).join(" / ")}.`]);
    const t = (await templates())[0];
    const response = await request("/templates/1/variables", "PUT", {
      sources, template_signature: t.template_signature, expected_revision: t.variable_mapping?.revision ?? null,
    });
    expect(response.status).toBe(200);
    return response.json();
  }
  const message = (mapping: any, variable_values: any[], extra: any = {}) => ({
    template_id: 1, user_ids: [2], category: "administrative", parameters: [],
    ...(mapping ? { mapping_revision: mapping.variable_mapping.revision } : {}),
    variable_values, ...extra,
  });
  async function preview(input: any, permissions?: string[]) {
    const response = await request("/messages/preview", "POST", input, permissions);
    expect(response.status).toBe(200);
    return response.json();
  }
  const send = (input: any, proof: any, id = randomUUID(), permissions?: string[], actor = 1) =>
    request("/messages", "POST", { ...input, preview_token: proof.preview_token, request_id: id, confirmed: true }, permissions, actor);

  it("persists per-template/language mappings, audits saves, and prevents concurrent lost updates", async () => {
    const saved = await configure(["username"]);
    expect((await templates())[0].variable_mapping).toEqual(saved.variable_mapping);
    const update = { sources: ["recipient_name"], template_signature: saved.template_signature, expected_revision: saved.variable_mapping.revision };
    const results = await Promise.all([request("/templates/1/variables", "PUT", update), request("/templates/1/variables", "PUT", update)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await pool.query("SELECT action FROM integration_audit")).rows).toHaveLength(2);
    await pool.query(`INSERT INTO notification_templates(meta_id,name,language,status,category,body,parameter_count,supported,components)
      VALUES('meta2','variable_notice','en','APPROVED','UTILITY','Hello {{1}}.',1,true,'[]')`);
    expect((await templates()).find((t: any) => t.language === "en").variable_mapping).toBeNull();
  });
  it.each([[], ["view_notifications"], ["send_notifications"]].map(permissions => ({ permissions })))("restricts mapping writes for $permissions", async ({ permissions }) => {
    const t = (await templates())[0];
    expect((await request("/templates/1/variables", "PUT", {
      sources: ["username"], template_signature: t.template_signature, expected_revision: null,
    }, permissions)).status).toBe(permissions.length ? 403 : 401);
  });
  it("rejects unknown/password fields, wrong counts, forged signatures and malformed revisions", async () => {
    const t = (await templates())[0];
    for (const [sources, signature, status] of [
      [["password"], t.template_signature, 400], [["username", "phone"], t.template_signature, 409],
      [["username"], "a".repeat(64), 409],
    ] as const) expect((await request("/templates/1/variables", "PUT",
      { sources, template_signature: signature, expected_revision: null })).status).toBe(status);
  });
  it("preserves mappings during unchanged Meta sync and invalidates changed text/count", async () => {
    const saved = await configure(["username"]);
    const t = (await templates())[0];
    const remote = { id: t.meta_id, name: t.name, language: t.language, status: "APPROVED", category: "UTILITY",
      components: [{ type: "BODY", text: t.body }] };
    await saveTemplate(pool as unknown as Database, remote);
    expect((await templates())[0].variable_mapping).toEqual(saved.variable_mapping);
    await saveTemplate(pool as unknown as Database, { ...remote, components: [{ type: "BODY", text: "Changed {{1}}." }] });
    expect((await templates())[0].variable_mapping.valid).toBe(false);
    expect((await request("/messages/preview", "POST", message(saved, [{ mode: "auto" }]))).status).toBe(409);
  });
  it("shares three-field defaults with the current editor without bypassing preview confirmation", async () => {
    const original = (await templates())[0];
    const saved = await request("/templates/1/binding", "PUT", { sources: ["username"], revision: original.revision });
    expect(saved.status).toBe(200);
    const t = (await templates())[0];
    expect(t.variable_mapping).toMatchObject({ sources: ["username"], valid: true });
    expect(t.parameter_binding).toMatchObject({ sources: ["username"], needs_review: false });
    const input = message(t, [{ mode: "auto" }]);
    expect((await request("/messages", "POST", { ...input, request_id: randomUUID(), confirmed: true })).status).toBe(409);
    const proof = await preview(input);
    expect(proof.recipients[0].parameters).toEqual(["worker"]);
    await configure(["phone"]);
    expect((await templates())[0].parameter_binding.needs_review).toBe(true);
    expect((await templates())[0].variable_mapping.sources).toEqual(["phone"]);
    expect((await send(input, proof)).status).toBe(409);
  });
  it.each(["PAUSED", "REJECTED", "REMOVED", "HEADER"])("requires explicit review of editor mappings after a synchronized %s change", async change => {
    const t = await configure(["username"]);
    const remote = { id: t.meta_id, name: t.name, language: t.language, status: "APPROVED", category: "UTILITY",
      components: [{ type: "BODY", text: t.body }] };
    const sync = (data: unknown[]) => syncTemplates(pool as unknown as Database, async () => ({ data }));
    await sync([remote]);
    expect((await templates())[0].variable_mapping.valid).toBe(true);
    await sync(change === "REMOVED" ? [] : [{ ...remote,
      ...(change === "HEADER" ? { components: [...remote.components, { type: "HEADER", format: "TEXT", text: "New header" }] } : { status: change }),
    }]);
    expect((await templates())[0].variable_mapping.valid).toBe(false);
    await sync([remote]);
    expect((await templates())[0].variable_mapping.valid).toBe(false);
    expect((await configure(["phone"])).variable_mapping.valid).toBe(true);
  });
  it("rejects edits to editor mappings while the template is unapproved", async () => {
    await pool.query("UPDATE notification_templates SET status='PAUSED' WHERE id=1");
    const t = (await templates())[0];
    expect((await request("/templates/1/variables", "PUT", {
      sources: ["username"], template_signature: t.template_signature, expected_revision: null,
    })).status).toBe(409);
  });
  it("resolves recipient and section values individually and safely preserves literal substitutions", async () => {
    const t = await configure(["recipient_name", "username", "phone", "section_name", "custom_text"]);
    const input = message(t, [...Array(4).fill({ mode: "auto" }), { mode: "manual", value: "$& {{1}} <b>literal</b>" }], { user_ids: [2, 3] });
    const p = await preview(input);
    expect(p.recipients.map((r: any) => r.parameters)).toEqual([
      ["الموظف", "worker", "966551234567", "المصنع", "$& {{1}} <b>literal</b>"],
      ["آخر", "other", "966551234568", "المصنع", "$& {{1}} <b>literal</b>"],
    ]);
    expect((await send(input, p)).status).toBe(202);
    expect((await pool.query("SELECT body FROM notification_messages ORDER BY user_id")).rows.map(r => r.body)).toEqual(p.recipients.map((r: any) => r.body));
  });
  it.each([
    ["customer_name", "customer", "C1", "العميل", ["send_notifications", "view_orders"]],
    ["order_number", "order", "7", "O-7", ["send_notifications", "manage_production"]],
    ["production_order_number", "production", "9", "PO-9", ["send_notifications", "view_production"]],
    ["production_quantity", "production", "9", "1234.50", ["send_notifications", "view_production"]],
    ["delivery_date", "order", "7", "2026-01-10", ["send_notifications", "view_orders"]],
    ["order_date", "order", "7", "2026-01-02", ["send_notifications", "view_orders"]],
  ])("resolves %s with owning-module read permission", async (source, kind, id, expected, permissions) => {
    const t = await configure([source as string]);
    const list = await request(`/variables/options?kind=${kind}&language=ar&search=`, "GET", undefined, permissions as string[]);
    expect(list.status).toBe(200);
    expect((await list.json()).rows.some((r: any) => r.id === id)).toBe(true);
    const p = await preview(message(t, [{ mode: "record", value: id }]), permissions as string[]);
    expect(p.recipients[0].parameters).toEqual([expected]);
  });
  it.each(["customer_name", "order_number", "production_quantity", "shift_name", "work_hours"])(
    "blocks module leaks and manual permission bypass for %s", async source => {
      const t = await configure([source]);
      for (const slot of [{ mode: "auto" }, { mode: "record", value: "1" }, { mode: "manual", value: "12:00" }]) {
        expect((await request("/messages/preview", "POST", message(t, [slot], { attendance_date: "2026-01-01" }), ["send_notifications"])).status).toBe(403);
      }
    });
  it.each(["customer", "order", "production"])("denies record lookup without module permission: %s", async kind => {
    expect((await request(`/variables/options?kind=${kind}`, "GET", undefined, ["send_notifications"])).status).toBe(403);
  });
  it("uses Riyadh date/time and Gregorian weekday/month/year with a stable preview reference", async () => {
    const t = await configure(["date", "time", "day", "month", "year"]);
    const input = message(t, Array(5).fill({ mode: "auto" }));
    const p = await preview(input);
    expect(p.recipients[0].parameters[0]).toBe(new Date(Date.now() + 10800000).toISOString().slice(0, 10));
    expect(p.recipients[0].parameters[1]).toMatch(/^\d\d:\d\d$/);
    expect(p.recipients[0].parameters[4]).toMatch(/^20\d\d$/);
    expect((await send(input, p)).status).toBe(202);
    const dateInput = message(t, [
      { mode: "manual", value: "2026-01-01" }, { mode: "manual", value: "23:59" },
      ...Array(3).fill({ mode: "manual", value: "2026-01-01" }),
    ]);
    const dated = await preview(dateInput);
    expect(dated.recipients[0].parameters).toEqual(["2026-01-01", "23:59", "الخميس", "يناير", "2026"]);
  });
  it.each([
    ["custom_number", "1,234"], ["custom_number", "Infinity"], ["custom_date", "2026-02-30"],
    ["custom_time", "25:00"], ["custom_duration", "8:90"], ["custom_text", "bad\ntext"],
    ["custom_text", "     "], ["custom_text", ""],
  ])("validates typed manual %s value %s", async (source, value) => {
    const t = await configure([source]);
    expect((await request("/messages/preview", "POST", message(t, [{ mode: "manual", value }]))).status).toBe(400);
  });
  it("requires record/custom values, rejects missing/deleted IDs and invalid automatic payloads", async () => {
    const t = await configure(["order_number"]);
    for (const [value, status] of [
      [{ mode: "auto" }, 400], [{ mode: "record", value: "1 OR 1=1" }, 400], [{ mode: "record", value: "999" }, 404],
    ] as const) expect((await request("/messages/preview", "POST", message(t, [value]))).status).toBe(status);
    const custom = await configure(["custom_text"]);
    expect((await request("/messages/preview", "POST", message(custom, [{ mode: "auto" }]))).status).toBe(400);
  });
  it("uses the selected overnight shift accounting day and existing net-work/overtime engine", async () => {
    const t = await configure(["shift_name", "shift_start", "shift_end", "check_in", "check_out", "work_hours", "overtime_hours"]);
    const input = message(t, Array(7).fill({ mode: "auto" }), { attendance_date: "2026-01-01" });
    const p = await preview(input);
    expect(p.recipients[0].parameters).toEqual(["ليلي", "22:00", "06:00", "22:00", "07:00", "8:30", "1:00"]);
    const nextDay = await preview({ ...input, attendance_date: "2026-01-02" });
    expect(nextDay.recipients[0].eligible).toBe(false);
    expect(nextDay.recipients[0].parameters.slice(3)).toEqual(["", "", "", ""]);
  });
  it("blocks unfinished hours, missing attendance dates and data missing for any recipient atomically", async () => {
    const t = await configure(["work_hours", "overtime_hours"]);
    const input = message(t, [{ mode: "auto" }, { mode: "auto" }], { attendance_date: "2026-01-01", user_ids: [2, 3] });
    const p = await preview(input);
    expect(p.recipients[1].eligible).toBe(false);
    expect((await send(input, p)).status).toBe(409);
    expect((await pool.query("SELECT * FROM notification_messages")).rowCount).toBe(0);
    await pool.query("UPDATE attendance_sessions SET check_out_at=NULL");
    expect((await preview({ ...input, user_ids: [2] })).recipients[0].eligible).toBe(false);
    expect((await request("/messages/preview", "POST", { ...input, attendance_date: undefined })).status).toBe(400);
  });
  it("blocks send without preview and rejects tampered, wrong-actor and expired proofs", async () => {
    const t = await configure(["username"]);
    const input = message(t, [{ mode: "auto" }]), p = await preview(input);
    expect((await send(input, {})).status).toBe(409);
    expect((await send(input, { preview_token: p.preview_token + "x" })).status).toBe(409);
    expect((await send(input, p, randomUUID(), ["admin"], 2)).status).toBe(409);
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 901000);
    expect((await send(input, p)).status).toBe(409);
    clock.mockRestore();
  });
  it.each(["user", "record", "mapping", "input"])("rejects a changed %s after preview", async change => {
    const source = change === "record" ? "order_number" : "username";
    const t = await configure([source]);
    const input = message(t, [change === "record" ? { mode: "record", value: "7" } : { mode: "auto" }]);
    const p = await preview(input);
    if (change === "user") await pool.query("UPDATE users SET username='changed' WHERE id=2");
    if (change === "record") await pool.query("UPDATE orders SET order_number='O-new' WHERE id=7");
    if (change === "mapping") await configure(["recipient_name"]);
    if (change === "input") input.variable_values = [{ mode: "manual", value: "forged" }];
    expect((await send(input, p)).status).toBe(409);
    expect((await pool.query("SELECT * FROM notification_messages")).rowCount).toBe(0);
  });
  it("prevents legacy web clients bypassing saved mappings while allowing unmapped legacy callers", async () => {
    const old = { template_id: 1, user_ids: [2], parameters: ["legacy"], category: "administrative" };
    expect((await request("/messages/preview", "POST", old)).status).toBe(200);
    await configure(["username"]);
    expect((await request("/messages/preview", "POST", old)).status).toBe(409);
  });
  it("rechecks module permission and recorded consent at confirmation", async () => {
    const t = await configure(["order_number"]);
    const input = message(t, [{ mode: "record", value: "7" }]), p = await preview(input, ["send_notifications", "view_orders"]);
    expect((await send(input, p, randomUUID(), ["send_notifications"])).status).toBe(403);
    await pool.query("UPDATE notification_consents SET consented=false WHERE user_id=2");
    expect((await send(input, p, randomUUID(), ["send_notifications", "view_orders"])).status).toBe(409);
    expect((await pool.query("SELECT * FROM notification_messages")).rowCount).toBe(0);
  });
  it("keeps existing template listing and legacy preview usable before the additive migration", async () => {
    await pool.query("ALTER TABLE notification_template_variables RENAME TO variables_not_migrated");
    try {
      const t = (await templates())[0];
      expect(t.variable_mapping).toBeNull();
      expect((await request("/templates/1/variables", "PUT", {
        sources: ["username"], template_signature: t.template_signature, expected_revision: null,
      })).status).toBe(503);
      expect((await request("/messages/preview", "POST", {
        template_id: 1, user_ids: [2], parameters: ["Legacy employee"], category: "administrative",
      })).status).toBe(200);
    } finally {
      await pool.query("ALTER TABLE variables_not_migrated RENAME TO notification_template_variables");
    }
  });
  it("supports zero-variable templates and deduplicates an already committed retry", async () => {
    await pool.query("UPDATE notification_templates SET body='Hello.',parameter_count=0");
    const input = message(null, []), p = await preview(input), id = randomUUID();
    expect((await send(input, p, id)).status).toBe(202);
    await pool.query("UPDATE users SET display_name='Changed' WHERE id=2");
    const retry = await send(input, p, id);
    expect(retry.status).toBe(202);
    expect((await retry.json()).duplicate).toBe(true);
    expect((await pool.query("SELECT * FROM notification_messages")).rowCount).toBe(1);
  });
  it("uses English-only labels and values when template and selector language is English", async () => {
    await pool.query("UPDATE notification_templates SET language='en'");
    await pool.query("UPDATE customers SET name_ar='اسم عربي'");
    const t = await configure(["recipient_name", "section_name", "customer_name", "order_status", "shift_name"]);
    const p = await preview(message(t, [{ mode: "auto" }, { mode: "auto" }, { mode: "record", value: "C1" },
      { mode: "record", value: "7" }, { mode: "auto" }], { attendance_date: "2026-01-01" }));
    expect(p.recipients[0].parameters).toEqual(["Worker", "Factory", "Customer", "Waiting", "Night"]);
    expect((await (await request("/variables/options?kind=customer&language=en")).json()).rows[0].label).toBe("Customer");
  });
});
