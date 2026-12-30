import { activeProduction } from "../order-archive";
import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requirePermission } from "../auth";
import { pool } from "../db";
import {
  CONNECTION_AUTH_TYPES,
  CONNECTION_DIRECTIONS,
  CONNECTION_PROVIDERS,
  INTEGRATION_SCOPES,
  MCP_TRANSPORTS,
  WEBHOOK_EVENT_TYPES,
  type IntegrationScope,
} from "../../shared/notifications";
import { audit, endpoint, httpError, transaction, type Database } from "./common";
import { assertSafeOutboundUrl, decryptCredential, encryptCredential, mintApiKey } from "./security";
import { authenticateIntegrationBearer, MCP_TOOL_CATALOG } from "./mcp-server";
import { testExternalMcpServer } from "./mcp-client";
import { deliverWebhookOnce } from "./webhooks";

const PRODUCTION_ORIGIN = "https://v2.mpbf.net";

function getRuntimeOrigins() {
  const devDomain = (process.env.REPLIT_DEV_DOMAIN || "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return {
    production: PRODUCTION_ORIGIN,
    development: devDomain ? `https://${devDomain}` : null,
    current_environment: process.env.NODE_ENV === "production" ? "production" : "development",
  };
}

const keyProjection =
  "id,name,description,prefix,scopes,rate_limit_per_min,allowed_ips,expires_at,revoked_at,last_used_at,created_at";
const connectionProjection =
  "id,name,provider,direction,auth_type,auth_header_name,timeout_ms,notes,base_url,enabled,(secret_ciphertext IS NOT NULL) AS has_secret,last_tested_at,last_test_status,last_test_message,created_at,updated_at";
const webhookProjection =
  "id,name,target_url,events,enabled,(signing_secret_ciphertext IS NOT NULL) AS has_signing_secret,custom_headers,last_triggered_at,last_status_code,last_error,created_at,updated_at";
const mcpServerProjection =
  "id,name,transport,server_url,auth_type,auth_header_name,enabled,(secret_ciphertext IS NOT NULL) AS has_secret,notes,cached_tools,last_tested_at,last_test_status,last_test_message,created_at,updated_at";

const idSchema = z.coerce.number().int().positive().max(2147483647);

const httpsUrlSchema = z.string().url().max(1000).refine((v) => {
  const url = new URL(v);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash;
}, "Use an HTTPS URL without embedded credentials");

const connectionInput = z.object({
  name: z.string().trim().min(1).max(100),
  provider: z.enum(CONNECTION_PROVIDERS),
  direction: z.enum(CONNECTION_DIRECTIONS).default("outbound"),
  auth_type: z.enum(CONNECTION_AUTH_TYPES).default("bearer"),
  auth_header_name: z.preprocess((v) => (v === "" ? null : v), z.string().trim().regex(/^[A-Za-z0-9-]+$/).max(80).nullable().optional()),
  timeout_ms: z.coerce.number().int().min(1000).max(30000).default(10000),
  notes: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(300).nullable().optional()),
  base_url: z.preprocess((v) => (v === "" ? null : v), httpsUrlSchema.nullable().optional()),
  enabled: z.boolean(),
  secret: z.string().min(1).max(16384).optional(),
}).strict();

const webhookInput = z.object({
  name: z.string().trim().min(1).max(100),
  target_url: httpsUrlSchema,
  events: z.array(z.enum(WEBHOOK_EVENT_TYPES)).min(1).max(WEBHOOK_EVENT_TYPES.length).refine((v) => new Set(v).size === v.length),
  enabled: z.boolean(),
  signing_secret: z.string().min(8).max(4096).optional(),
  custom_headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/).max(60), z.string().max(400)).default({}),
}).strict();

const mcpServerInput = z.object({
  name: z.string().trim().min(1).max(100),
  transport: z.enum(MCP_TRANSPORTS).default("streamable_http"),
  server_url: httpsUrlSchema,
  auth_type: z.enum(["none", "bearer", "api_key_header"]).default("bearer"),
  auth_header_name: z.preprocess((v) => (v === "" ? null : v), z.string().trim().regex(/^[A-Za-z0-9-]+$/).max(80).nullable().optional()),
  enabled: z.boolean(),
  notes: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(300).nullable().optional()),
  secret: z.string().min(1).max(16384).optional(),
}).strict();

const REST_ENDPOINTS_DOCS = [
  { path: "/users", scope: "users:read", description: "Active employee IDs, usernames, and display names (no credentials or personal identifiers)." },
  { path: "/orders", scope: "orders:read", description: "Customer orders with IDs, numbers, statuses, creation and delivery dates; paginated." },
  { path: "/production", scope: "production:read", description: "Production orders with planned/final quantities, overrun percentage, and statuses; paginated." },
  { path: "/customers", scope: "customers:read", description: "Active customer directory (IDs, codes, names, cities); paginated." },
  { path: "/warehouse", scope: "warehouse:read", description: "Active raw material balances and finished goods inventory totals in kilograms." },
  { path: "/machines", scope: "machines:read", description: "Factory machines with type, section, operating status, and width limits." },
  { path: "/attendance", scope: "attendance:read", description: "Recent daily attendance sessions (shift date, status, check-in and check-out times)." },
] as const;

function buildOpenApiSpec() {
  const origins = getRuntimeOrigins();
  const paths: Record<string, unknown> = {};
  for (const ep of REST_ENDPOINTS_DOCS) {
    paths[`/api/integration/v1${ep.path}`] = {
      get: {
        summary: ep.description,
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, maximum: 100000, default: 0 } },
        ],
        responses: {
          "200": { description: `Scoped read response (requires ${ep.scope})` },
          "401": { description: "Missing, expired, or revoked Bearer API key" },
          "403": { description: "Insufficient scope or IP not allowed" },
          "429": { description: "Per-key rate limit exceeded" },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "MPBF Factory ERP Integration API",
      version: "2.0.0",
      description: "Scoped read-only REST API v1 and Streamable HTTP MCP Server for Modern Plastic Bag Factory.",
    },
    servers: [
      { url: origins.production, description: "Production" },
      ...(origins.development ? [{ url: origins.development, description: "Development (private)" }] : []),
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "mpbf_<token>",
        },
      },
    },
    paths,
  };
}

export function createIntegrationRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  router.use(requirePermission("admin", "manage_api_integrations"));
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

  // Unified Overview & Runtime Endpoints
  router.get("/overview", endpoint(async (_req, res) => {
    const origins = getRuntimeOrigins();
    const [keysCount, connCount, webhookCount, mcpCount] = await Promise.all([
      db.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE revoked_at IS NULL AND expires_at > clock_timestamp())::int AS active FROM integration_api_keys`),
      db.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE enabled = true)::int AS active FROM integration_external_connections`),
      db.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE enabled = true)::int AS active FROM integration_webhooks`),
      db.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE enabled = true)::int AS active FROM integration_mcp_servers`),
    ]);
    const makeLinks = (path: string) => ({
      path,
      production: `${origins.production}${path}`,
      development: origins.development ? `${origins.development}${path}` : null,
    });
    res.json({
      environment: origins.current_environment,
      counts: {
        keys: keysCount.rows[0] || { total: 0, active: 0 },
        connections: connCount.rows[0] || { total: 0, active: 0 },
        webhooks: webhookCount.rows[0] || { total: 0, active: 0 },
        mcp_servers: mcpCount.rows[0] || { total: 0, active: 0 },
      },
      endpoints: {
        rest_api: makeLinks("/api/integration/v1"),
        mcp_server: makeLinks("/api/mcp"),
        openapi: makeLinks("/api/integrations/openapi.json"),
        whatsapp_webhook: makeLinks("/api/notifications/webhook"),
        sms_webhook: makeLinks("/api/notifications/sms/webhook"),
      },
      mcp_tools: MCP_TOOL_CATALOG,
      scopes: INTEGRATION_SCOPES,
      webhook_events: WEBHOOK_EVENT_TYPES,
    });
  }));

  // API Keys CRUD + Rotate
  router.get("/keys", endpoint(async (_req, res) => {
    const { rows } = await db.query(`SELECT ${keyProjection} FROM integration_api_keys ORDER BY id DESC LIMIT 500`);
    res.json({ rows, scopes: INTEGRATION_SCOPES });
  }));

  router.post("/keys", endpoint(async (req, res) => {
    const input = z.object({
      name: z.string().trim().min(1).max(100),
      description: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(240).nullable().optional()),
      scopes: z.array(z.enum(INTEGRATION_SCOPES)).min(1).max(INTEGRATION_SCOPES.length).refine((v) => new Set(v).size === v.length)
        .refine((v) => v.length === 1 || !v.includes("erp:sync"), "The ERP sync scope needs its own key"),
      rate_limit_per_min: z.coerce.number().int().min(10).max(1000).default(120),
      allowed_ips: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(500).nullable().optional()),
      expires_at: z.string().datetime({ offset: true }).refine((v) => {
        const duration = Date.parse(v) - Date.now();
        return duration > 0 && duration <= 366 * 86400000;
      }, "Choose an expiry within one year"),
    }).strict().parse(req.body);
    const minted = mintApiKey();
    const key = await transaction(db, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO integration_api_keys(name,description,prefix,key_hash,scopes,rate_limit_per_min,allowed_ips,expires_at,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${keyProjection}`,
        [input.name, input.description ?? null, minted.prefix, minted.hash, input.scopes, input.rate_limit_per_min, input.allowed_ips ?? null, input.expires_at, req.user!.id],
      );
      await audit(tx, req.user!.id, "api_key.created", `api_key:${rows[0].id}`);
      return rows[0];
    });
    res.status(201).json({ key, token: minted.token });
  }));

  router.post("/keys/:id/revoke", endpoint(async (req, res) => {
    const keyId = idSchema.parse(req.params.id);
    await transaction(db, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE integration_api_keys SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE id=$1 RETURNING id`,
        [keyId],
      );
      if (!rows.length) throw httpError(404, "المفتاح غير موجود", "Key not found");
      await audit(tx, req.user!.id, "api_key.revoked", `api_key:${keyId}`);
    });
    res.json({ success: true });
  }));

  router.post("/keys/:id/rotate", endpoint(async (req, res) => {
    const keyId = idSchema.parse(req.params.id);
    const minted = mintApiKey();
    const rotated = await transaction(db, async (tx) => {
      const existing = await tx.query(
        `SELECT id,name,description,scopes,rate_limit_per_min,allowed_ips,expires_at,revoked_at
         FROM integration_api_keys WHERE id=$1 FOR UPDATE`,
        [keyId],
      );
      if (!existing.rows.length) throw httpError(404, "المفتاح غير موجود", "Key not found");
      const old = existing.rows[0];
      if (old.revoked_at) throw httpError(409, "لا يمكن تدوير مفتاح ملغى", "Cannot rotate a revoked key");
      await tx.query(`UPDATE integration_api_keys SET revoked_at = clock_timestamp() WHERE id = $1`, [keyId]);
      const nextExpiry = Date.parse(old.expires_at) > Date.now()
        ? old.expires_at
        : new Date(Date.now() + 90 * 86400000).toISOString();
      const { rows } = await tx.query(
        `INSERT INTO integration_api_keys(name,description,prefix,key_hash,scopes,rate_limit_per_min,allowed_ips,expires_at,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${keyProjection}`,
        [old.name, old.description, minted.prefix, minted.hash, old.scopes, old.rate_limit_per_min, old.allowed_ips, nextExpiry, req.user!.id],
      );
      await audit(tx, req.user!.id, "api_key.rotated", `api_key:${keyId}->${rows[0].id}`);
      return rows[0];
    });
    res.status(201).json({ key: rotated, token: minted.token });
  }));

  // External Connections CRUD + Live Test
  router.get("/connections", endpoint(async (_req, res) => {
    res.json({ rows: (await db.query(`SELECT ${connectionProjection} FROM integration_external_connections ORDER BY created_at DESC LIMIT 500`)).rows });
  }));

  router.post("/connections", endpoint(async (req, res) => {
    const input = connectionInput.parse(req.body);
    const connectionId = randomUUID();
    const row = await transaction(db, async (tx) => {
      const secret = input.secret ? encryptCredential(input.secret, `external:${connectionId}`) : null;
      const { rows } = await tx.query(
        `INSERT INTO integration_external_connections
          (id,name,provider,direction,auth_type,auth_header_name,timeout_ms,notes,base_url,enabled,secret_ciphertext,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING ${connectionProjection}`,
        [
          connectionId, input.name, input.provider, input.direction, input.auth_type,
          input.auth_header_name ?? null, input.timeout_ms, input.notes ?? null,
          input.base_url ?? null, input.enabled, secret, req.user!.id,
        ],
      );
      await audit(tx, req.user!.id, "connection.created", `connection:${connectionId}`);
      return rows[0];
    });
    res.status(201).json(row);
  }));

  router.put("/connections/:id", endpoint(async (req, res) => {
    const connectionId = z.string().uuid().parse(req.params.id);
    const input = connectionInput.parse(req.body);
    const row = await transaction(db, async (tx) => {
      const secret = input.secret ? encryptCredential(input.secret, `external:${connectionId}`) : null;
      const { rows } = await tx.query(
        `UPDATE integration_external_connections
         SET name=$2,provider=$3,direction=$4,auth_type=$5,auth_header_name=$6,timeout_ms=$7,notes=$8,
             base_url=$9,enabled=$10,secret_ciphertext=COALESCE($11,secret_ciphertext),updated_at=clock_timestamp()
         WHERE id=$1 RETURNING ${connectionProjection}`,
        [
          connectionId, input.name, input.provider, input.direction, input.auth_type,
          input.auth_header_name ?? null, input.timeout_ms, input.notes ?? null,
          input.base_url ?? null, input.enabled, secret,
        ],
      );
      if (!rows.length) throw httpError(404, "الاتصال غير موجود", "Connection not found");
      await audit(tx, req.user!.id, "connection.updated", `connection:${connectionId}`);
      return rows[0];
    });
    res.json(row);
  }));

  router.delete("/connections/:id", endpoint(async (req, res) => {
    const connectionId = z.string().uuid().parse(req.params.id);
    await transaction(db, async (tx) => {
      const { rows } = await tx.query("DELETE FROM integration_external_connections WHERE id=$1 RETURNING id", [connectionId]);
      if (!rows.length) throw httpError(404, "الاتصال غير موجود", "Connection not found");
      await audit(tx, req.user!.id, "connection.deleted", `connection:${connectionId}`);
    });
    res.json({ success: true });
  }));

  router.post("/connections/:id/test", endpoint(async (req, res) => {
    const connectionId = z.string().uuid().parse(req.params.id);
    const { rows } = await db.query(
      `SELECT id,base_url,auth_type,auth_header_name,timeout_ms,secret_ciphertext
       FROM integration_external_connections WHERE id=$1`,
      [connectionId],
    );
    if (!rows.length) throw httpError(404, "الاتصال غير موجود", "Connection not found");
    const conn = rows[0];
    if (!conn.base_url) throw httpError(400, "لا يوجد رابط HTTPS مسجل لهذا الاتصال", "No HTTPS base URL configured");
    const safeUrl = await assertSafeOutboundUrl(conn.base_url);
    const headers: Record<string, string> = { "User-Agent": "MPBF-Connector-Health/2.0" };
    if (conn.secret_ciphertext && conn.auth_type !== "none") {
      const secret = decryptCredential(conn.secret_ciphertext, `external:${conn.id}`);
      if (conn.auth_type === "bearer") headers.Authorization = `Bearer ${secret}`;
      else if (conn.auth_type === "basic") headers.Authorization = `Basic ${Buffer.from(secret).toString("base64")}`;
      else if (conn.auth_type === "api_key_header" || conn.auth_type === "custom_header") {
        headers[(conn.auth_header_name || "X-API-Key").trim() || "X-API-Key"] = secret;
      }
    }
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(Math.max(Number(conn.timeout_ms) || 10000, 1000), 15000));
    let ok = false;
    let statusLabel = "failed";
    let message = "";
    try {
      let response = await fetch(safeUrl.toString(), { method: "HEAD", headers, redirect: "error", signal: controller.signal });
      if (response.status === 405) {
        response = await fetch(safeUrl.toString(), { method: "GET", headers, redirect: "error", signal: controller.signal });
      }
      ok = response.status < 500;
      statusLabel = response.ok ? "ok" : `http_${response.status}`;
      message = `HTTP ${response.status} (${Date.now() - startedAt}ms)`;
    } catch (error) {
      message = (error instanceof Error ? error.message : "Network error").slice(0, 220);
    } finally {
      clearTimeout(timer);
    }
    await db.query(
      `UPDATE integration_external_connections
       SET last_tested_at = clock_timestamp(), last_test_status = $2, last_test_message = $3, updated_at = clock_timestamp()
       WHERE id = $1`,
      [connectionId, statusLabel, message],
    );
    await audit(db, req.user!.id, "connection.tested", `connection:${connectionId}:${statusLabel}`);
    res.json({ ok, status: statusLabel, message, latency_ms: Date.now() - startedAt });
  }));

  // Outbound Webhooks CRUD + Test + Deliveries
  router.get("/webhooks", endpoint(async (_req, res) => {
    const { rows } = await db.query(`SELECT ${webhookProjection} FROM integration_webhooks ORDER BY created_at DESC LIMIT 200`);
    res.json({ rows, events: WEBHOOK_EVENT_TYPES });
  }));

  router.post("/webhooks", endpoint(async (req, res) => {
    const input = webhookInput.parse(req.body);
    await assertSafeOutboundUrl(input.target_url);
    const webhookId = randomUUID();
    const row = await transaction(db, async (tx) => {
      const secret = input.signing_secret ? encryptCredential(input.signing_secret, `webhook:${webhookId}`) : null;
      const { rows } = await tx.query(
        `INSERT INTO integration_webhooks(id,name,target_url,events,enabled,signing_secret_ciphertext,custom_headers,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING ${webhookProjection}`,
        [webhookId, input.name, input.target_url, input.events, input.enabled, secret, JSON.stringify(input.custom_headers || {}), req.user!.id],
      );
      await audit(tx, req.user!.id, "webhook.created", `webhook:${webhookId}`);
      return rows[0];
    });
    res.status(201).json(row);
  }));

  router.put("/webhooks/:id", endpoint(async (req, res) => {
    const webhookId = z.string().uuid().parse(req.params.id);
    const input = webhookInput.parse(req.body);
    await assertSafeOutboundUrl(input.target_url);
    const row = await transaction(db, async (tx) => {
      const secret = input.signing_secret ? encryptCredential(input.signing_secret, `webhook:${webhookId}`) : null;
      const { rows } = await tx.query(
        `UPDATE integration_webhooks
         SET name=$2,target_url=$3,events=$4,enabled=$5,
             signing_secret_ciphertext=COALESCE($6,signing_secret_ciphertext),
             custom_headers=$7::jsonb,updated_at=clock_timestamp()
         WHERE id=$1 RETURNING ${webhookProjection}`,
        [webhookId, input.name, input.target_url, input.events, input.enabled, secret, JSON.stringify(input.custom_headers || {})],
      );
      if (!rows.length) throw httpError(404, "الـ Webhook غير موجود", "Webhook not found");
      await audit(tx, req.user!.id, "webhook.updated", `webhook:${webhookId}`);
      return rows[0];
    });
    res.json(row);
  }));

  router.delete("/webhooks/:id", endpoint(async (req, res) => {
    const webhookId = z.string().uuid().parse(req.params.id);
    await transaction(db, async (tx) => {
      const { rows } = await tx.query("DELETE FROM integration_webhooks WHERE id=$1 RETURNING id", [webhookId]);
      if (!rows.length) throw httpError(404, "الـ Webhook غير موجود", "Webhook not found");
      await audit(tx, req.user!.id, "webhook.deleted", `webhook:${webhookId}`);
    });
    res.json({ success: true });
  }));

  router.post("/webhooks/:id/test", endpoint(async (req, res) => {
    const webhookId = z.string().uuid().parse(req.params.id);
    const { rows } = await db.query(
      `SELECT id,name,target_url,signing_secret_ciphertext,custom_headers FROM integration_webhooks WHERE id=$1`,
      [webhookId],
    );
    if (!rows.length) throw httpError(404, "الـ Webhook غير موجود", "Webhook not found");
    const result = await deliverWebhookOnce(db, rows[0], "system.test", {
      test: true,
      webhook_name: rows[0].name,
      triggered_by: req.user!.id,
    });
    await audit(db, req.user!.id, "webhook.tested", `webhook:${webhookId}:${result.success ? "ok" : "failed"}`);
    res.json(result);
  }));

  router.get("/webhooks/deliveries", endpoint(async (req, res) => {
    const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit);
    const { rows } = await db.query(
      `SELECT d.id, d.webhook_id, w.name AS webhook_name, d.event_type, d.status_code, d.success, d.duration_ms, d.response_snippet, d.created_at
       FROM integration_webhook_deliveries d
       LEFT JOIN integration_webhooks w ON w.id = d.webhook_id
       ORDER BY d.id DESC LIMIT $1`,
      [limit],
    );
    res.json({ rows });
  }));

  // Outbound MCP Servers CRUD + Live Tool Discovery
  router.get("/mcp-servers", endpoint(async (_req, res) => {
    const { rows } = await db.query(`SELECT ${mcpServerProjection} FROM integration_mcp_servers ORDER BY created_at DESC LIMIT 200`);
    res.json({ rows, builtin_tools: MCP_TOOL_CATALOG });
  }));

  router.post("/mcp-servers", endpoint(async (req, res) => {
    const input = mcpServerInput.parse(req.body);
    await assertSafeOutboundUrl(input.server_url);
    const mcpId = randomUUID();
    const row = await transaction(db, async (tx) => {
      const secret = input.secret ? encryptCredential(input.secret, `mcp:${mcpId}`) : null;
      const { rows } = await tx.query(
        `INSERT INTO integration_mcp_servers(id,name,transport,server_url,auth_type,auth_header_name,secret_ciphertext,enabled,notes,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${mcpServerProjection}`,
        [mcpId, input.name, input.transport, input.server_url, input.auth_type, input.auth_header_name ?? null, secret, input.enabled, input.notes ?? null, req.user!.id],
      );
      await audit(tx, req.user!.id, "mcp_server.created", `mcp_server:${mcpId}`);
      return rows[0];
    });
    res.status(201).json(row);
  }));

  router.put("/mcp-servers/:id", endpoint(async (req, res) => {
    const mcpId = z.string().uuid().parse(req.params.id);
    const input = mcpServerInput.parse(req.body);
    await assertSafeOutboundUrl(input.server_url);
    const row = await transaction(db, async (tx) => {
      const secret = input.secret ? encryptCredential(input.secret, `mcp:${mcpId}`) : null;
      const { rows } = await tx.query(
        `UPDATE integration_mcp_servers
         SET name=$2,transport=$3,server_url=$4,auth_type=$5,auth_header_name=$6,
             secret_ciphertext=COALESCE($7,secret_ciphertext),enabled=$8,notes=$9,updated_at=clock_timestamp()
         WHERE id=$1 RETURNING ${mcpServerProjection}`,
        [mcpId, input.name, input.transport, input.server_url, input.auth_type, input.auth_header_name ?? null, secret, input.enabled, input.notes ?? null],
      );
      if (!rows.length) throw httpError(404, "خادم MCP غير موجود", "MCP server not found");
      await audit(tx, req.user!.id, "mcp_server.updated", `mcp_server:${mcpId}`);
      return rows[0];
    });
    res.json(row);
  }));

  router.delete("/mcp-servers/:id", endpoint(async (req, res) => {
    const mcpId = z.string().uuid().parse(req.params.id);
    await transaction(db, async (tx) => {
      const { rows } = await tx.query("DELETE FROM integration_mcp_servers WHERE id=$1 RETURNING id", [mcpId]);
      if (!rows.length) throw httpError(404, "خادم MCP غير موجود", "MCP server not found");
      await audit(tx, req.user!.id, "mcp_server.deleted", `mcp_server:${mcpId}`);
    });
    res.json({ success: true });
  }));

  router.post("/mcp-servers/:id/test", endpoint(async (req, res) => {
    const mcpId = z.string().uuid().parse(req.params.id);
    const { rows } = await db.query(
      `SELECT id,transport,server_url,auth_type,auth_header_name,secret_ciphertext
       FROM integration_mcp_servers WHERE id=$1`,
      [mcpId],
    );
    if (!rows.length) throw httpError(404, "خادم MCP غير موجود", "MCP server not found");
    const srv = rows[0];
    const secret = srv.secret_ciphertext ? decryptCredential(srv.secret_ciphertext, `mcp:${srv.id}`) : null;
    const result = await testExternalMcpServer({
      serverUrl: srv.server_url,
      transport: srv.transport,
      authType: srv.auth_type,
      authHeaderName: srv.auth_header_name,
      secret,
    });
    await db.query(
      `UPDATE integration_mcp_servers
       SET cached_tools = CASE WHEN $2 THEN $3::jsonb ELSE cached_tools END,
           last_tested_at = clock_timestamp(),
           last_test_status = $4,
           last_test_message = $5,
           updated_at = clock_timestamp()
       WHERE id = $1`,
      [mcpId, result.ok, JSON.stringify(result.tools), result.ok ? "ok" : "failed", result.message],
    );
    await audit(db, req.user!.id, "mcp_server.tested", `mcp_server:${mcpId}:${result.ok ? "ok" : "failed"}`);
    res.json(result);
  }));

  // Audit, Docs & OpenAPI 3.1
  router.get("/audit", endpoint(async (req, res) => {
    const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit);
    res.json({ rows: (await db.query("SELECT id,actor_id,action,resource,created_at FROM integration_audit ORDER BY id DESC LIMIT $1", [limit])).rows });
  }));

  router.get("/docs", (_req, res) => res.json({
    base_path: "/api/integration/v1",
    mcp_path: "/api/mcp",
    rate_limit: 120,
    endpoints: REST_ENDPOINTS_DOCS,
  }));

  router.get("/openapi.json", (_req, res) => {
    res.json(buildOpenApiSpec());
  });

  return router;
}

export function createScopedApiRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

  const auth = (scope: IntegrationScope): RequestHandler => (req, res, next) => {
    void authenticateIntegrationBearer(db, req, res, scope).then(() => next()).catch(next);
  };

  const pagination = (query: Record<string, unknown>) => z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
  }).parse(query);

  for (const [path, scope, table, projection, condition] of [
    ["/users", "users:read", "users", "id,username,display_name,display_name_ar", "WHERE status='active'"],
    ["/orders", "orders:read", "orders", "id,order_number,customer_id,status,created_at,delivery_date", "WHERE archived_at IS NULL"],
    ["/production", "production:read", "production_orders", "id,order_id,production_order_number,status,quantity_kg,final_quantity_kg,overrun_percentage,created_at", `WHERE ${activeProduction("production_orders.id")}`],
    ["/customers", "customers:read", "customers", "id,code,name,name_ar,city,is_active,created_at", "WHERE is_active=true"],
    ["/machines", "machines:read", "machines", "id,name,name_ar,type,section_id,status,min_width_cm,max_width_cm", ""],
    ["/attendance", "attendance:read", "attendance_sessions", "id,user_id,shift_date,session_status,check_in_at,check_out_at", ""],
  ] as const) {
    router.get(path, auth(scope), endpoint(async (req, res) => {
      const { limit, offset } = pagination(req.query);
      const { rows } = await db.query(`SELECT ${projection} FROM ${table} ${condition} ORDER BY id DESC LIMIT $1 OFFSET $2`, [limit, offset]);
      res.json({ rows, limit, offset });
    }));
  }

  router.get("/warehouse", auth("warehouse:read"), endpoint(async (req, res) => {
    const { limit, offset } = pagination(req.query);
    const [rawMaterials, finishedGoods] = await Promise.all([
      db.query(
        `SELECT id,code,name,name_ar,quantity_kg FROM factory_raw_materials WHERE is_active=true ORDER BY id DESC LIMIT $1 OFFSET $2`,
        [limit, offset],
      ),
      db.query(
        `SELECT fi.id,fi.production_order_id,po.production_order_number,fi.quantity_kg
         FROM factory_inventory fi LEFT JOIN production_orders po ON po.id=fi.production_order_id
         WHERE fi.quantity_kg > 0 AND ${activeProduction("fi.production_order_id")} ORDER BY fi.id DESC LIMIT $1 OFFSET $2`,
        [limit, offset],
      ),
    ]);
    res.json({ raw_materials: rawMaterials.rows, finished_goods: finishedGoods.rows, limit, offset });
  }));

  return router;
}
