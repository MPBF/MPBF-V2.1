import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requirePermission } from "../auth";
import { pool } from "../db";
import { INTEGRATION_SCOPES, type IntegrationScope } from "../../shared/notifications";
import { audit, endpoint, httpError, transaction, type Database } from "./common";
import { encryptCredential, hashKey, mintApiKey } from "./security";

const keyProjection = "id,name,prefix,scopes,expires_at,revoked_at,last_used_at,created_at";
const connectionProjection = "id,name,provider,base_url,enabled,(secret_ciphertext IS NOT NULL) AS has_secret,created_at,updated_at";
const id = z.coerce.number().int().positive().max(2147483647);
const connectionInput = z.object({
  name: z.string().trim().min(1).max(100),
  provider: z.enum(["generic", "whatsapp", "sms", "other"]),
  base_url: z.preprocess(v => v === "" ? null : v, z.string().url().max(1000).refine(v => {
    const url = new URL(v);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  }, "Use an HTTPS URL without credentials or query parameters").nullable().optional()),
  enabled: z.boolean(),
  secret: z.string().min(1).max(16384).optional(),
}).strict();

export function createIntegrationRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  router.use(requirePermission("admin"));
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/keys", endpoint(async (_req, res) => {
    const { rows } = await db.query(`SELECT ${keyProjection} FROM integration_api_keys ORDER BY id DESC LIMIT 500`);
    res.json({ rows, scopes: INTEGRATION_SCOPES });
  }));
  router.post("/keys", endpoint(async (req, res) => {
    const input = z.object({
      name: z.string().trim().min(1).max(100),
      scopes: z.array(z.enum(INTEGRATION_SCOPES)).min(1).max(3).refine(v => new Set(v).size === v.length),
      expires_at: z.string().datetime({ offset: true }).refine(v => {
        const duration = Date.parse(v) - Date.now();
        return duration > 0 && duration <= 366 * 86400000;
      }, "Choose an expiry within one year"),
    }).strict().parse(req.body);
    const minted = mintApiKey();
    const key = await transaction(db, async tx => {
      const { rows } = await tx.query(`INSERT INTO integration_api_keys(name,prefix,key_hash,scopes,expires_at,created_by)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING ${keyProjection}`,
      [input.name, minted.prefix, minted.hash, input.scopes, input.expires_at, req.user!.id]);
      await audit(tx, req.user!.id, "api_key.created", `api_key:${rows[0].id}`);
      return rows[0];
    });
    res.status(201).json({ key, token: minted.token });
  }));
  router.post("/keys/:id/revoke", endpoint(async (req, res) => {
    const keyId = id.parse(req.params.id);
    await transaction(db, async tx => {
      const { rows } = await tx.query(`UPDATE integration_api_keys SET revoked_at=COALESCE(revoked_at,clock_timestamp())
        WHERE id=$1 RETURNING id`, [keyId]);
      if (!rows.length) throw httpError(404, "المفتاح غير موجود", "Key not found");
      await audit(tx, req.user!.id, "api_key.revoked", `api_key:${keyId}`);
    });
    res.json({ success: true });
  }));
  router.get("/connections", endpoint(async (_req, res) => {
    res.json({ rows: (await db.query(`SELECT ${connectionProjection} FROM integration_external_connections ORDER BY created_at DESC LIMIT 500`)).rows });
  }));
  router.post("/connections", endpoint(async (req, res) => {
    const input = connectionInput.parse(req.body), connectionId = randomUUID();
    const row = await transaction(db, async tx => {
      const secret = input.secret ? encryptCredential(input.secret, `external:${connectionId}`) : null;
      const { rows } = await tx.query(`INSERT INTO integration_external_connections
        (id,name,provider,base_url,enabled,secret_ciphertext,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)
        RETURNING ${connectionProjection}`, [connectionId, input.name, input.provider, input.base_url ?? null,
        input.enabled, secret, req.user!.id]);
      await audit(tx, req.user!.id, "connection.created", `connection:${connectionId}`);
      return rows[0];
    });
    res.status(201).json(row);
  }));
  router.put("/connections/:id", endpoint(async (req, res) => {
    const connectionId = z.string().uuid().parse(req.params.id);
    const input = connectionInput.parse(req.body);
    const row = await transaction(db, async tx => {
      const secret = input.secret ? encryptCredential(input.secret, `external:${connectionId}`) : null;
      const { rows } = await tx.query(`UPDATE integration_external_connections SET name=$2,provider=$3,
        base_url=$4,enabled=$5,secret_ciphertext=COALESCE($6,secret_ciphertext),updated_at=clock_timestamp()
        WHERE id=$1 RETURNING ${connectionProjection}`,
      [connectionId, input.name, input.provider, input.base_url ?? null, input.enabled, secret]);
      if (!rows.length) throw httpError(404, "الاتصال غير موجود", "Connection not found");
      await audit(tx, req.user!.id, "connection.updated", `connection:${connectionId}`);
      return rows[0];
    });
    res.json(row);
  }));
  router.delete("/connections/:id", endpoint(async (req, res) => {
    const connectionId = z.string().uuid().parse(req.params.id);
    await transaction(db, async tx => {
      const { rows } = await tx.query("DELETE FROM integration_external_connections WHERE id=$1 RETURNING id", [connectionId]);
      if (!rows.length) throw httpError(404, "الاتصال غير موجود", "Connection not found");
      await audit(tx, req.user!.id, "connection.deleted", `connection:${connectionId}`);
    });
    res.json({ success: true });
  }));
  router.get("/audit", endpoint(async (req, res) => {
    const limit = z.coerce.number().int().min(1).max(100).default(30).parse(req.query.limit);
    res.json({ rows: (await db.query("SELECT id,actor_id,action,resource,created_at FROM integration_audit ORDER BY id DESC LIMIT $1", [limit])).rows });
  }));
  router.get("/docs", (_req, res) => res.json({
    base_path: "/api/integration/v1", rate_limit: 120,
    endpoints: [
      { path: "/users", scope: "users:read", description: "Active user IDs and display names only; no credentials or personal identifiers." },
      { path: "/orders", scope: "orders:read", description: "Order IDs, numbers, status and dates; paginated." },
      { path: "/production", scope: "production:read", description: "Production order IDs, numbers, status and planned quantities; paginated." },
    ],
  }));
  return router;
}

export function createScopedApiRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  const auth = (scope: IntegrationScope): RequestHandler => (req, res, next) => { void (async () => {
    const token = /^Bearer (mpbf_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token) throw httpError(401, "مفتاح ربط صالح مطلوب", "A valid integration key is required");
    const { rows } = await db.query(`UPDATE integration_api_keys k SET last_used_at=clock_timestamp(),
      window_count=CASE WHEN window_started_at<clock_timestamp()-interval '1 minute' THEN 1 ELSE window_count+1 END,
      window_started_at=CASE WHEN window_started_at<clock_timestamp()-interval '1 minute' THEN clock_timestamp() ELSE window_started_at END
      WHERE key_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()
      AND EXISTS(SELECT 1 FROM users u JOIN roles r ON r.id=u.role_id
        WHERE u.id=k.created_by AND u.status='active' AND r.permissions::jsonb @> '["admin"]'::jsonb)
      RETURNING scopes,window_count`, [hashKey(token)]);
    if (!rows.length) throw httpError(401, "مفتاح الربط منتهي أو ملغى", "The integration key is invalid, expired or revoked");
    if (rows[0].window_count > 120) {
      res.set("Retry-After", "60");
      throw httpError(429, "تم تجاوز حد الطلبات", "Integration request limit exceeded");
    }
    if (!rows[0].scopes.includes(scope)) throw httpError(403, "المفتاح لا يسمح بهذه البيانات", "The key does not grant this scope");
    next();
  })().catch(next); };
  const pagination = (query: Record<string, unknown>) => z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
  }).parse(query);
  for (const [path, scope, table, projection, condition] of [
    ["/users", "users:read", "users", "id,username,display_name,display_name_ar", "WHERE status='active'"],
    ["/orders", "orders:read", "orders", "id,order_number,status,created_at,delivery_date", ""],
    ["/production", "production:read", "production_orders", "id,order_id,production_order_number,status,quantity_kg,final_quantity_kg", ""],
  ] as const) router.get(path, auth(scope), endpoint(async (req, res) => {
    const { limit, offset } = pagination(req.query);
    const { rows } = await db.query(`SELECT ${projection} FROM ${table} ${condition} ORDER BY id LIMIT $1 OFFSET $2`, [limit, offset]);
    res.json({ rows, limit, offset });
  }));
  return router;
}
