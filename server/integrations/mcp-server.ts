import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { IntegrationScope, McpToolSummary } from "../../shared/notifications";
import { endpoint, httpError, type Database } from "./common";
import { hashKey } from "./security";

export const MCP_TOOL_CATALOG: McpToolSummary[] = [
  { name: "mpbf_system_overview", scope: "mcp:access", description: "Factory summary counts for active orders, production orders, customers, machines, and employees." },
  { name: "mpbf_list_orders", scope: "orders:read", description: "List customer orders with optional status filter and pagination." },
  { name: "mpbf_list_production", scope: "production:read", description: "List production orders and planned/final quantities with optional status filter." },
  { name: "mpbf_list_customers", scope: "customers:read", description: "List active customers with optional search query." },
  { name: "mpbf_list_inventory", scope: "warehouse:read", description: "Inspect finished goods inventory and active raw material balances (kg)." },
  { name: "mpbf_list_machines", scope: "machines:read", description: "List factory machines, types, sections, and operating status." },
  { name: "mpbf_list_users", scope: "users:read", description: "List active employee directory names and usernames (no credentials)." },
  { name: "mpbf_attendance_summary", scope: "attendance:read", description: "Read recent daily attendance sessions by date." },
];

type AuthenticatedKey = {
  id: number;
  name: string;
  scopes: IntegrationScope[];
};

function matchesAllowedIps(allowedIps: string | null | undefined, reqIp: string | undefined): boolean {
  if (!allowedIps || !allowedIps.trim()) return true;
  const list = allowedIps.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!list.length) return true;
  const normalized = (reqIp || "").replace(/^::ffff:/, "");
  return list.includes(normalized);
}

export async function authenticateIntegrationBearer(
  db: Database,
  req: Request,
  res: Response,
  requiredScope?: IntegrationScope,
): Promise<AuthenticatedKey> {
  const token = /^Bearer (mpbf_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
  if (!token) {
    res.set("WWW-Authenticate", 'Bearer realm="mpbf-mcp", error="invalid_token"');
    throw httpError(401, "مفتاح ربط صالح مطلوب", "A valid MPBF Bearer API key is required");
  }
  const { rows } = await db.query(
    `UPDATE integration_api_keys k
     SET last_used_at = clock_timestamp(),
         window_count = CASE WHEN window_started_at < clock_timestamp() - interval '1 minute' THEN 1 ELSE window_count + 1 END,
         window_started_at = CASE WHEN window_started_at < clock_timestamp() - interval '1 minute' THEN clock_timestamp() ELSE window_started_at END
     WHERE key_hash = $1
       AND revoked_at IS NULL
       AND expires_at > clock_timestamp()
       AND EXISTS (
         SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.id = k.created_by AND u.status = 'active' AND r.permissions::jsonb @> '["admin"]'::jsonb
       )
     RETURNING id, name, scopes, window_count, rate_limit_per_min, allowed_ips`,
    [hashKey(token)],
  );
  if (!rows.length) {
    res.set("WWW-Authenticate", 'Bearer realm="mpbf-mcp", error="invalid_token"');
    throw httpError(401, "مفتاح الربط منتهي أو ملغى", "The integration key is invalid, expired, or revoked");
  }
  const row = rows[0];
  if (!matchesAllowedIps(row.allowed_ips, req.ip)) {
    throw httpError(403, "عنوان IP غير مصرح له باستخدام هذا المفتاح", "Client IP is not in this key's allowlist");
  }
  const limit = Number(row.rate_limit_per_min) || 120;
  if (row.window_count > limit) {
    res.set("Retry-After", "60");
    throw httpError(429, "تم تجاوز حد الطلبات", "Integration request limit exceeded");
  }
  const scopes = (row.scopes || []) as IntegrationScope[];
  if (requiredScope && !scopes.includes(requiredScope)) {
    throw httpError(403, "المفتاح لا يملك الصلاحية المطلوبة", `The key does not grant required scope: ${requiredScope}`);
  }
  return { id: row.id, name: row.name, scopes };
}

function buildScopedMcpServer(db: Database, key: AuthenticatedKey) {
  const server = new McpServer({
    name: "mpbf-factory-erp",
    version: "2.0.0",
  });

  const hasScope = (scope: IntegrationScope) => key.scopes.includes(scope);
  const readOnlyAnnotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  const jsonText = (data: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  });

  server.registerTool(
    "mpbf_system_overview",
    {
      title: "MPBF System Overview",
      description: "Returns high-level read-only counts for orders, production orders, active customers, machines, and active users.",
      inputSchema: {},
      annotations: readOnlyAnnotations,
    },
    async () => {
      const [orders, prod, customers, machines, users] = await Promise.all([
        db.query("SELECT status, COUNT(*)::int AS count FROM orders GROUP BY status"),
        db.query("SELECT status, COUNT(*)::int AS count FROM production_orders GROUP BY status"),
        db.query("SELECT COUNT(*)::int AS count FROM customers WHERE is_active = true"),
        db.query("SELECT status, COUNT(*)::int AS count FROM machines GROUP BY status"),
        db.query("SELECT COUNT(*)::int AS count FROM users WHERE status = 'active'"),
      ]);
      return jsonText({
        orders_by_status: orders.rows,
        production_orders_by_status: prod.rows,
        active_customers: customers.rows[0]?.count ?? 0,
        machines_by_status: machines.rows,
        active_users: users.rows[0]?.count ?? 0,
        granted_scopes: key.scopes,
      });
    },
  );

  if (hasScope("orders:read")) {
    server.registerTool(
      "mpbf_list_orders",
      {
        title: "List Customer Orders",
        description: "List customer orders with optional status filter and pagination.",
        inputSchema: {
          status: z.string().max(40).optional().describe("Optional order status filter (e.g. waiting, in_production, completed)"),
          limit: z.number().int().min(1).max(100).default(25),
          offset: z.number().int().min(0).default(0),
        },
        annotations: readOnlyAnnotations,
      },
      async ({ status, limit, offset }) => {
        const params: unknown[] = [];
        let where = "";
        if (status) {
          params.push(status);
          where = `WHERE o.status = $${params.length}`;
        }
        params.push(limit, offset);
        const { rows } = await db.query(
          `SELECT o.id, o.order_number, o.status, o.created_at, o.delivery_date,
                  c.name AS customer_name, c.name_ar AS customer_name_ar
           FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
           ${where}
           ORDER BY o.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params,
        );
        return jsonText({ rows, limit, offset });
      },
    );
  }

  if (hasScope("production:read")) {
    server.registerTool(
      "mpbf_list_production",
      {
        title: "List Production Orders",
        description: "List production orders with planned and final kilogram quantities.",
        inputSchema: {
          status: z.string().max(40).optional().describe("Optional production order status filter"),
          limit: z.number().int().min(1).max(100).default(25),
          offset: z.number().int().min(0).default(0),
        },
        annotations: readOnlyAnnotations,
      },
      async ({ status, limit, offset }) => {
        const params: unknown[] = [];
        let where = "";
        if (status) {
          params.push(status);
          where = `WHERE status = $${params.length}`;
        }
        params.push(limit, offset);
        const { rows } = await db.query(
          `SELECT id, order_id, production_order_number, status, quantity_kg, final_quantity_kg, overrun_percentage, created_at
           FROM production_orders ${where}
           ORDER BY id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params,
        );
        return jsonText({ rows, limit, offset });
      },
    );
  }

  if (hasScope("customers:read")) {
    server.registerTool(
      "mpbf_list_customers",
      {
        title: "List Customers",
        description: "List active customers with optional name or code search.",
        inputSchema: {
          search: z.string().max(100).optional().describe("Optional search substring on customer name or code"),
          limit: z.number().int().min(1).max(100).default(25),
          offset: z.number().int().min(0).default(0),
        },
        annotations: readOnlyAnnotations,
      },
      async ({ search, limit, offset }) => {
        const params: unknown[] = [];
        let where = "WHERE is_active = true";
        if (search && search.trim()) {
          params.push(`%${search.trim()}%`);
          where += ` AND (name ILIKE $${params.length} OR name_ar ILIKE $${params.length} OR code ILIKE $${params.length})`;
        }
        params.push(limit, offset);
        const { rows } = await db.query(
          `SELECT id, code, name, name_ar, city, is_active, created_at
           FROM customers ${where}
           ORDER BY id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params,
        );
        return jsonText({ rows, limit, offset });
      },
    );
  }

  if (hasScope("warehouse:read")) {
    server.registerTool(
      "mpbf_list_inventory",
      {
        title: "List Warehouse Inventory",
        description: "Read active raw material balances and finished goods inventory totals in kilograms.",
        inputSchema: {
          limit: z.number().int().min(1).max(100).default(25),
        },
        annotations: readOnlyAnnotations,
      },
      async ({ limit }) => {
        const [rawMaterials, finished] = await Promise.all([
          db.query(
            `SELECT id, code, name, name_ar, quantity_kg
             FROM factory_raw_materials WHERE is_active = true
             ORDER BY quantity_kg DESC LIMIT $1`,
            [limit],
          ),
          db.query(
            `SELECT fi.id, fi.production_order_id, po.production_order_number, fi.quantity_kg
             FROM factory_inventory fi
             LEFT JOIN production_orders po ON po.id = fi.production_order_id
             WHERE fi.quantity_kg > 0
             ORDER BY fi.id DESC LIMIT $1`,
            [limit],
          ),
        ]);
        return jsonText({ raw_materials: rawMaterials.rows, finished_goods: finished.rows });
      },
    );
  }

  if (hasScope("machines:read")) {
    server.registerTool(
      "mpbf_list_machines",
      {
        title: "List Factory Machines",
        description: "List factory machines with type, status, section, and capacity metadata.",
        inputSchema: {
          limit: z.number().int().min(1).max(100).default(50),
        },
        annotations: readOnlyAnnotations,
      },
      async ({ limit }) => {
        const { rows } = await db.query(
          `SELECT id, name, name_ar, type, section_id, status, min_width_cm, max_width_cm
           FROM machines ORDER BY id LIMIT $1`,
          [limit],
        );
        return jsonText({ rows });
      },
    );
  }

  if (hasScope("users:read")) {
    server.registerTool(
      "mpbf_list_users",
      {
        title: "List Active Employees",
        description: "List active employee IDs, usernames, and display names (no credentials or personal data).",
        inputSchema: {
          limit: z.number().int().min(1).max(100).default(50),
          offset: z.number().int().min(0).default(0),
        },
        annotations: readOnlyAnnotations,
      },
      async ({ limit, offset }) => {
        const { rows } = await db.query(
          `SELECT id, username, display_name, display_name_ar
           FROM users WHERE status = 'active'
           ORDER BY id LIMIT $1 OFFSET $2`,
          [limit, offset],
        );
        return jsonText({ rows, limit, offset });
      },
    );
  }

  if (hasScope("attendance:read")) {
    server.registerTool(
      "mpbf_attendance_summary",
      {
        title: "Daily Attendance Summary",
        description: "Read recent daily attendance sessions (shift date, status, check-in/out times).",
        inputSchema: {
          shift_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Optional YYYY-MM-DD shift date"),
          limit: z.number().int().min(1).max(100).default(30),
        },
        annotations: readOnlyAnnotations,
      },
      async ({ shift_date, limit }) => {
        const params: unknown[] = [];
        let where = "";
        if (shift_date) {
          params.push(shift_date);
          where = `WHERE s.shift_date = $${params.length}`;
        }
        params.push(limit);
        const { rows } = await db.query(
          `SELECT s.id, s.user_id, u.display_name, u.display_name_ar, s.shift_date,
                  s.session_status, s.check_in_at, s.check_out_at
           FROM attendance_sessions s
           LEFT JOIN users u ON u.id = s.user_id
           ${where}
           ORDER BY s.shift_date DESC, s.id DESC LIMIT $${params.length}`,
          params,
        );
        return jsonText({ rows });
      },
    );
  }

  return server;
}

export function createMcpServerRouter(db: Database) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  // GET returns lightweight MCP server metadata (discovery / health check)
  router.get("/", (_req, res) => {
    res.json({
      ok: true,
      protocol: "mcp",
      transport: "streamable-http",
      server: "mpbf-factory-erp",
      version: "2.0.0",
      auth: "Bearer mpbf_<key> (requires scope mcp:access)",
      tools_count: MCP_TOOL_CATALOG.length,
    });
  });

  // POST handles stateless Streamable HTTP MCP JSON-RPC requests
  router.post("/", endpoint(async (req, res) => {
    const key = await authenticateIntegrationBearer(db, req, res, "mcp:access");
    const server = buildScopedMcpServer(db, key);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }));

  router.delete("/", (_req, res) => {
    res.status(405).json({ error: "Stateless MCP server does not require session termination." });
  });

  return router;
}
