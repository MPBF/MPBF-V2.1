import { activeProduction } from "../order-archive";
import os from "node:os";
import { Router } from "express";
import { requirePermission } from "../auth";
import { pool, sessionPool } from "../db";
import { audit, endpoint, httpError, type Database } from "../integrations/common";
import {
  clearRecentErrors,
  getMonitoringSnapshot,
  getRecentDbMutations,
  hashSessionId,
  refreshPendingGeolocations,
  type DbChangeAction,
  type DbChangeDomain,
  type DbChangeEvent,
} from "./tracker";

export function createMonitoringRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  router.use(requirePermission("admin", "view_system_monitoring"));
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/overview", endpoint(async (req, res) => {
    const tracker = getMonitoringSnapshot();
    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const cpus = os.cpus();

    const dbPingStart = Date.now();
    let dbHealthy = false;
    let dbLatencyMs = 0;
    let dbVersion = "";
    let dbSizeBytes = 0;
    let dbConnections: Array<{ state: string; count: number }> = [];
    let topTables: Array<{ table_name: string; row_estimate: number; total_bytes: number; table_bytes: number; index_bytes: number }> = [];
    let activeSessionsCount = 0;
    let persistedSessions: Array<{
      sid_prefix: string;
      sid_hash: string;
      user_id: number | null;
      username: string | null;
      display_name: string | null;
      display_name_ar: string | null;
      role_name: string | null;
      role_name_ar: string | null;
      expire: string;
      is_current: boolean;
    }> = [];

    const currentSid = typeof (req as any).sessionID === "string" ? (req as any).sessionID : "";
    const currentSidHash = currentSid ? hashSessionId(currentSid) : "";

    try {
      const ping = await db.query("SELECT version() AS ver, pg_database_size(current_database())::bigint AS db_bytes");
      dbLatencyMs = Date.now() - dbPingStart;
      dbHealthy = true;
      dbVersion = String(ping.rows[0]?.ver || "").split(",")[0] || "PostgreSQL";
      dbSizeBytes = Number(ping.rows[0]?.db_bytes || 0);

      const [actRes, tblRes, sessRes] = await Promise.all([
        db.query(`
          SELECT COALESCE(state, 'other') AS state, count(*)::int AS count
          FROM pg_stat_activity
          WHERE datname = current_database()
          GROUP BY 1
          ORDER BY count DESC
        `).catch(() => ({ rows: [] })),
        db.query(`
          SELECT
            relname AS table_name,
            GREATEST(n_live_tup, 0)::bigint AS row_estimate,
            pg_total_relation_size(relid)::bigint AS total_bytes,
            pg_relation_size(relid)::bigint AS table_bytes,
            pg_indexes_size(relid)::bigint AS index_bytes
          FROM pg_stat_user_tables
          ORDER BY pg_total_relation_size(relid) DESC
          LIMIT 25
        `).catch(() => ({ rows: [] })),
        db.query(`
          SELECT
            s.sid,
            s.expire,
            (s.sess::jsonb ->> 'userId')::int AS user_id,
            u.username,
            u.display_name,
            u.display_name_ar,
            r.name AS role_name,
            r.name_ar AS role_name_ar
          FROM sessions s
          LEFT JOIN users u ON u.id = NULLIF(s.sess::jsonb ->> 'userId', '')::int
          LEFT JOIN roles r ON r.id = u.role_id
          WHERE s.expire > NOW()
          ORDER BY s.expire DESC
          LIMIT 100
        `).catch(() => ({ rows: [] })),
      ]);

      dbConnections = actRes.rows.map((r: any) => ({ state: String(r.state), count: Number(r.count) }));
      topTables = tblRes.rows.map((r: any) => ({
        table_name: String(r.table_name),
        row_estimate: Number(r.row_estimate || 0),
        total_bytes: Number(r.total_bytes || 0),
        table_bytes: Number(r.table_bytes || 0),
        index_bytes: Number(r.index_bytes || 0),
      }));
      activeSessionsCount = sessRes.rows.length;
      persistedSessions = sessRes.rows.map((r: any) => {
        const sid = String(r.sid || "");
        const sidHash = hashSessionId(sid);
        return {
          sid_prefix: sid.slice(0, 8),
          sid_hash: sidHash,
          user_id: r.user_id ? Number(r.user_id) : null,
          username: r.username ?? null,
          display_name: r.display_name ?? null,
          display_name_ar: r.display_name_ar ?? null,
          role_name: r.role_name ?? null,
          role_name_ar: r.role_name_ar ?? null,
          expire: r.expire ? new Date(r.expire).toISOString() : "",
          is_current: !!currentSidHash && sidHash === currentSidHash,
        };
      });
    } catch {
      dbHealthy = false;
      dbLatencyMs = Date.now() - dbPingStart;
    }

    // Component health checks (read-only, non-blocking)
    const [waRes, integRes, usersRes, ordersRes] = await Promise.all([
      db.query(`SELECT enabled, (waba_id IS NOT NULL AND waba_id <> '') AS has_waba, (phone_number_id IS NOT NULL AND phone_number_id <> '') AS has_phone FROM notification_settings WHERE id=1`).catch(() => ({ rows: [] })),
      db.query(`
        SELECT
          (SELECT count(*)::int FROM integration_api_keys WHERE revoked_at IS NULL AND expires_at > now()) AS active_keys,
          (SELECT count(*)::int FROM integration_webhooks WHERE enabled = true) AS active_webhooks,
          (SELECT count(*)::int FROM integration_mcp_servers WHERE enabled = true) AS active_mcp
      `).catch(() => ({ rows: [] })),
      db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'active')::int AS active FROM users`).catch(() => ({ rows: [] })),
      db.query(`SELECT count(*)::int AS total FROM orders WHERE archived_at IS NULL`).catch(() => ({ rows: [] })),
    ]);

    const waRow = waRes.rows[0] || {};
    const integRow = integRes.rows[0] || {};
    const usersRow = usersRes.rows[0] || {};
    const ordersRow = ordersRes.rows[0] || {};

    const components = [
      {
        id: "express_server",
        name_ar: "خادم التطبيق (Express / Node)",
        name_en: "Application Server (Express / Node)",
        status: tracker.event_loop_lag_ms > 250 ? "degraded" : "healthy",
        detail_ar: `Node ${process.version} · تأخر الحلقة ${tracker.event_loop_lag_ms} مللي ثانية`,
        detail_en: `Node ${process.version} · Event loop lag ${tracker.event_loop_lag_ms}ms`,
      },
      {
        id: "postgres_main",
        name_ar: "قاعدة البيانات الرئيسية (PostgreSQL)",
        name_en: "Primary Database (PostgreSQL)",
        status: !dbHealthy ? "down" : dbLatencyMs > 300 ? "degraded" : "healthy",
        detail_ar: dbHealthy ? `استجابة ${dbLatencyMs} مللي ثانية · الاتصالات: ${pool.totalCount} (خامل ${pool.idleCount})` : "فشل الاتصال بقاعدة البيانات",
        detail_en: dbHealthy ? `${dbLatencyMs}ms ping · Pool ${pool.totalCount} (idle ${pool.idleCount})` : "Database connection failed",
      },
      {
        id: "session_store",
        name_ar: "مخزن الجلسات (PG Sessions)",
        name_en: "Session Store (PG Sessions)",
        status: dbHealthy ? "healthy" : "down",
        detail_ar: `${activeSessionsCount} جلسة نشطة · Pool ${sessionPool.totalCount}`,
        detail_en: `${activeSessionsCount} active sessions · Pool ${sessionPool.totalCount}`,
      },
      {
        id: "whatsapp_cloud",
        name_ar: "واتساب (Meta Cloud API)",
        name_en: "WhatsApp (Meta Cloud API)",
        status: waRow.has_waba && waRow.has_phone ? (waRow.enabled ? "healthy" : "degraded") : "inactive",
        detail_ar: waRow.has_waba && waRow.has_phone
          ? (waRow.enabled ? "مهيأ ومفعّل للإرسال" : "مهيأ للاستقبال (الإرسال الخارجي متوقف)")
          : "غير مهيأ بعد",
        detail_en: waRow.has_waba && waRow.has_phone
          ? (waRow.enabled ? "Configured & outbound enabled" : "Configured for webhooks (outbound paused)")
          : "Not configured",
      },
      {
        id: "taqnyat_sms",
        name_ar: "الرسائل النصية (Taqnyat SMS)",
        name_en: "SMS Gateway (Taqnyat)",
        status: process.env.TAQNYAT_API_KEY ? "healthy" : "inactive",
        detail_ar: process.env.TAQNYAT_API_KEY ? "مفتاح API متوفر وجاهز" : "مفتاح TAQNYAT_API_KEY غير مضاف",
        detail_en: process.env.TAQNYAT_API_KEY ? "API key configured" : "TAQNYAT_API_KEY not configured",
      },
      {
        id: "mcp_integrations",
        name_ar: "مركز API و MCP و Webhooks",
        name_en: "API, MCP & Webhooks Hub",
        status: "healthy",
        detail_ar: `${integRow.active_keys ?? 0} مفاتيح · ${integRow.active_webhooks ?? 0} Webhooks · ${integRow.active_mcp ?? 0} خوادم MCP`,
        detail_en: `${integRow.active_keys ?? 0} keys · ${integRow.active_webhooks ?? 0} webhooks · ${integRow.active_mcp ?? 0} MCP servers`,
      },
      {
        id: "environment_isolation",
        name_ar: "عزل البيئات (تطوير / إنتاج)",
        name_en: "Environment Isolation",
        status: "healthy",
        detail_ar: `البيئة: ${process.env.NODE_ENV === "production" ? "الإنتاج" : "التطوير"} · مزامنة الأرشيف: ${process.env.WHATSAPP_ARCHIVE_SYNC_ENABLED === "true" ? "مفعّلة" : "معزولة"}`,
        detail_en: `Env: ${process.env.NODE_ENV || "development"} · Archive sync: ${process.env.WHATSAPP_ARCHIVE_SYNC_ENABLED === "true" ? "enabled" : "isolated"}`,
      },
    ];

    res.json({
      generated_at: new Date().toISOString(),
      environment: process.env.NODE_ENV === "production" ? "production" : "development",
      server: {
        node_version: process.version,
        platform: `${os.platform()} / ${os.arch()}`,
        hostname: os.hostname(),
        pid: process.pid,
        uptime_seconds: Math.floor(process.uptime()),
        started_at: tracker.started_at,
        cpu_cores: cpus.length,
        cpu_model: cpus[0]?.model || "",
        load_avg: os.loadavg().map((n) => Number(n.toFixed(2))),
        event_loop_lag_ms: tracker.event_loop_lag_ms,
        memory: {
          rss_bytes: mem.rss,
          heap_used_bytes: mem.heapUsed,
          heap_total_bytes: mem.heapTotal,
          external_bytes: mem.external,
          system_total_bytes: totalMem,
          system_free_bytes: freeMem,
        },
      },
      database: {
        healthy: dbHealthy,
        latency_ms: dbLatencyMs,
        version: dbVersion,
        size_bytes: dbSizeBytes,
        main_pool: {
          total: pool.totalCount,
          idle: pool.idleCount,
          waiting: pool.waitingCount,
        },
        session_pool: {
          total: sessionPool.totalCount,
          idle: sessionPool.idleCount,
          waiting: sessionPool.waitingCount,
        },
        connections: dbConnections,
        top_tables: topTables,
        active_sessions_count: activeSessionsCount,
        users_total: Number(usersRow.total || 0),
        users_active: Number(usersRow.active || 0),
        orders_total: Number(ordersRow.total || 0),
      },
      components,
      traffic: tracker.traffic,
      clients: tracker.clients.map((c) => ({
        ...c,
        is_current: !!currentSidHash && c.session_hash === currentSidHash,
      })),
      persisted_sessions: persistedSessions,
      endpoints: tracker.endpoints,
      recent_errors: tracker.recent_errors,
    });
  }));

  router.post("/sessions/:sidHash/revoke", endpoint(async (req, res) => {
    const sidHash = String(req.params.sidHash || "").trim();
    if (!/^[a-f0-9]{16,64}$/i.test(sidHash)) {
      throw httpError(400, "معرّف الجلسة غير صالح", "Invalid session identifier");
    }
    const currentSid = typeof (req as any).sessionID === "string" ? (req as any).sessionID : "";
    if (currentSid && hashSessionId(currentSid) === sidHash) {
      throw httpError(409, "لا يمكنك إنهاء جلستك الحالية من هنا", "You cannot revoke your own current session");
    }

    const { rows } = await db.query("SELECT sid FROM sessions WHERE expire > NOW()");
    const match = rows.find((r: any) => hashSessionId(String(r.sid || "")) === sidHash);
    if (!match) {
      throw httpError(404, "الجلسة غير موجودة أو منتهية بالفعل", "Session not found or already expired");
    }
    await db.query("DELETE FROM sessions WHERE sid = $1", [match.sid]);
    await audit(db, req.user!.id, "monitoring.session_revoked", `session:${String(match.sid).slice(0, 8)}`);
    res.json({ revoked: true, sid_prefix: String(match.sid).slice(0, 8) });
  }));

  router.post("/geo/refresh", endpoint(async (_req, res) => {
    const resolved = await refreshPendingGeolocations();
    res.json({ resolved });
  }));

  router.post("/errors/clear", endpoint(async (_req, res) => {
    clearRecentErrors();
    res.json({ cleared: true });
  }));

  // Admin-only lightweight database & live mutation event feed (no DB triggers, bounded queries).
  router.get("/events", endpoint(async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 40);
    const limit = Number.isFinite(rawLimit) ? Math.max(10, Math.min(100, Math.trunc(rawLimit))) : 40;
    const actionFilter = String(req.query.action ?? "").trim() as "" | DbChangeAction;
    const domainFilter = String(req.query.domain ?? "").trim() as "" | DbChangeDomain;
    const sourceFilter = String(req.query.source ?? "").trim() as "" | "live" | "database";
    const search = String(req.query.search ?? "").trim().toLowerCase().slice(0, 120);

    const liveEvents: DbChangeEvent[] = sourceFilter === "database" ? [] : getRecentDbMutations();
    const dbEvents: DbChangeEvent[] = [];

    if (sourceFilter !== "live") {
      const perTable = Math.min(20, Math.max(8, Math.ceil(limit / 3)));
      const [auditRes, ordersRes, prodEventsRes, receiptsRes, deliveriesRes, hrCorrRes, transferRes] = await Promise.all([
        db.query(`
          SELECT a.id, a.actor_id, a.action, a.resource, a.created_at,
                 u.username, u.display_name, u.display_name_ar
          FROM integration_audit a
          LEFT JOIN users u ON u.id = a.actor_id
          ORDER BY a.id DESC
          LIMIT $1
        `, [perTable]).catch(() => ({ rows: [] })),
        db.query(`
          SELECT o.id, o.order_number, o.status, o.created_at, o.created_by,
                 u.username, u.display_name, u.display_name_ar
          FROM orders o
          LEFT JOIN users u ON u.id = o.created_by
          WHERE o.archived_at IS NULL
          ORDER BY o.id DESC
          LIMIT $1
        `, [perTable]).catch(() => ({ rows: [] })),
        db.query(`
          SELECT e.id, e.stage, e.roll_id, e.machine_id, e.weight_kg, e.registered_at, e.actor_id,
                 r.roll_number, u.username, u.display_name, u.display_name_ar
          FROM factory_production_events e
          LEFT JOIN factory_rolls r ON r.id = e.roll_id
          LEFT JOIN users u ON u.id = e.actor_id
          WHERE r.production_order_id IS NULL OR ${activeProduction("r.production_order_id")}
          ORDER BY e.id DESC
          LIMIT $1
        `, [perTable]).catch(() => ({ rows: [] })),
        db.query(`
          SELECT r.id, r.voucher_number, r.created_at, r.created_by,
                 u.username, u.display_name, u.display_name_ar
          FROM factory_receipts r
          LEFT JOIN users u ON u.id = r.created_by
          ORDER BY r.id DESC
          LIMIT $1
        `, [perTable]).catch(() => ({ rows: [] })),
        db.query(`
          SELECT d.id, d.voucher_number, d.created_at, d.created_by,
                 u.username, u.display_name, u.display_name_ar
          FROM factory_deliveries d
          LEFT JOIN users u ON u.id = d.created_by
          ORDER BY d.id DESC
          LIMIT $1
        `, [perTable]).catch(() => ({ rows: [] })),
        db.query(`
          SELECT c.id, c.user_id, c.work_date, c.reason, c.created_at, c.corrected_by,
                 u.username, u.display_name, u.display_name_ar
          FROM attendance_correction_logs c
          LEFT JOIN users u ON u.id = c.corrected_by
          ORDER BY c.id DESC
          LIMIT $1
        `, [perTable]).catch(() => ({ rows: [] })),
        db.query(`
          SELECT d.id, d.operation_type, d.target_table, d.status, d.created_at, d.actor_id,
                 u.username, u.display_name, u.display_name_ar
          FROM data_transfer_operations d
          LEFT JOIN users u ON u.id = d.actor_id
          ORDER BY d.id DESC
          LIMIT $1
        `, [perTable]).catch(() => ({ rows: [] })),
      ]);

      for (const row of auditRes.rows as any[]) {
        const actStr = String(row.action || "");
        const action: DbChangeAction = /(?:delete|revoke|remove)/i.test(actStr)
          ? "delete"
          : /(?:create|submit|queue|record)/i.test(actStr)
            ? "create"
            : "update";
        const isNotif = actStr.startsWith("whatsapp.") || actStr.startsWith("sms.");
        const isSys = actStr.startsWith("monitoring.");
        dbEvents.push({
          id: `db-audit-${row.id}`,
          timestamp: new Date(row.created_at).toISOString(),
          action,
          domain: isNotif ? "notifications" : isSys ? "settings" : "integrations",
          table_label_ar: isNotif ? "الإشعارات وواتساب" : isSys ? "أمان النظام" : "سجل التدقيق والربط",
          table_label_en: isNotif ? "Notifications & WhatsApp" : isSys ? "System Security" : "Audit & Integrations",
          resource: String(row.resource || `#${row.id}`),
          summary_ar: `${actStr} — ${row.resource || ""}`.trim(),
          summary_en: `${actStr} — ${row.resource || ""}`.trim(),
          actor_id: row.actor_id ?? null,
          actor_name: row.display_name ?? null,
          actor_name_ar: row.display_name_ar ?? null,
          actor_username: row.username ?? null,
          source: "database",
        });
      }

      for (const row of ordersRes.rows as any[]) {
        dbEvents.push({
          id: `db-order-${row.id}`,
          timestamp: new Date(row.created_at).toISOString(),
          action: "create",
          domain: "orders",
          table_label_ar: "الطلبات",
          table_label_en: "Orders",
          resource: String(row.order_number || `#${row.id}`),
          summary_ar: `طلب عميل ${row.order_number || `#${row.id}`} (${row.status || "—"})`,
          summary_en: `Customer order ${row.order_number || `#${row.id}`} (${row.status || "—"})`,
          actor_id: row.created_by ?? null,
          actor_name: row.display_name ?? null,
          actor_name_ar: row.display_name_ar ?? null,
          actor_username: row.username ?? null,
          source: "database",
        });
      }

      for (const row of prodEventsRes.rows as any[]) {
        const stageAr = row.stage === "film" ? "فيلم" : row.stage === "printing" ? "طباعة" : "قص";
        const stageEn = row.stage === "film" ? "Film" : row.stage === "printing" ? "Printing" : "Cutting";
        dbEvents.push({
          id: `db-prod-${row.id}`,
          timestamp: new Date(row.registered_at).toISOString(),
          action: "create",
          domain: "production",
          table_label_ar: "أحداث الإنتاج",
          table_label_en: "Production events",
          resource: String(row.roll_number || `#${row.roll_id}`),
          summary_ar: `تسجيل ${stageAr} · ${row.roll_number || `#${row.roll_id}`} · ${row.weight_kg ?? 0} كجم (${row.machine_id || "—"})`,
          summary_en: `${stageEn} recorded · ${row.roll_number || `#${row.roll_id}`} · ${row.weight_kg ?? 0} kg (${row.machine_id || "—"})`,
          actor_id: row.actor_id ?? null,
          actor_name: row.display_name ?? null,
          actor_name_ar: row.display_name_ar ?? null,
          actor_username: row.username ?? null,
          source: "database",
        });
      }

      for (const row of receiptsRes.rows as any[]) {
        dbEvents.push({
          id: `db-receipt-${row.id}`,
          timestamp: new Date(row.created_at).toISOString(),
          action: "create",
          domain: "warehouse",
          table_label_ar: "سندات الاستلام",
          table_label_en: "Warehouse receipts",
          resource: String(row.voucher_number || `#${row.id}`),
          summary_ar: `سند استلام مخزني ${row.voucher_number || `#${row.id}`}`,
          summary_en: `Warehouse receipt ${row.voucher_number || `#${row.id}`}`,
          actor_id: row.created_by ?? null,
          actor_name: row.display_name ?? null,
          actor_name_ar: row.display_name_ar ?? null,
          actor_username: row.username ?? null,
          source: "database",
        });
      }

      for (const row of deliveriesRes.rows as any[]) {
        dbEvents.push({
          id: `db-delivery-${row.id}`,
          timestamp: new Date(row.created_at).toISOString(),
          action: "create",
          domain: "warehouse",
          table_label_ar: "تسليمات العملاء",
          table_label_en: "Customer deliveries",
          resource: String(row.voucher_number || `#${row.id}`),
          summary_ar: `سند تسليم عميل ${row.voucher_number || `#${row.id}`}`,
          summary_en: `Customer delivery ${row.voucher_number || `#${row.id}`}`,
          actor_id: row.created_by ?? null,
          actor_name: row.display_name ?? null,
          actor_name_ar: row.display_name_ar ?? null,
          actor_username: row.username ?? null,
          source: "database",
        });
      }

      for (const row of hrCorrRes.rows as any[]) {
        dbEvents.push({
          id: `db-hr-${row.id}`,
          timestamp: new Date(row.created_at).toISOString(),
          action: "update",
          domain: "hr",
          table_label_ar: "تصحيحات الحضور",
          table_label_en: "Attendance corrections",
          resource: `User #${row.user_id} (${row.work_date || ""})`,
          summary_ar: `تصحيح حضور للموظف #${row.user_id}${row.work_date ? ` بتاريخ ${row.work_date}` : ""}`,
          summary_en: `Attendance correction for user #${row.user_id}${row.work_date ? ` on ${row.work_date}` : ""}`,
          actor_id: row.corrected_by ?? null,
          actor_name: row.display_name ?? null,
          actor_name_ar: row.display_name_ar ?? null,
          actor_username: row.username ?? null,
          source: "database",
        });
      }

      for (const row of transferRes.rows as any[]) {
        dbEvents.push({
          id: `db-transfer-${row.id}`,
          timestamp: new Date(row.created_at).toISOString(),
          action: "update",
          domain: "settings",
          table_label_ar: "نقل البيانات",
          table_label_en: "Data transfer",
          resource: String(row.target_table || `#${row.id}`),
          summary_ar: `عملية ${row.operation_type || "نقل"} على ${row.target_table || "قاعدة البيانات"} (${row.status || "—"})`,
          summary_en: `${row.operation_type || "Transfer"} on ${row.target_table || "database"} (${row.status || "—"})`,
          actor_id: row.actor_id ?? null,
          actor_name: row.display_name ?? null,
          actor_name_ar: row.display_name_ar ?? null,
          actor_username: row.username ?? null,
          source: "database",
        });
      }
    }

    const merged = [...liveEvents, ...dbEvents]
      .filter((ev) => {
        if (actionFilter && ev.action !== actionFilter) return false;
        if (domainFilter && ev.domain !== domainFilter) return false;
        if (sourceFilter && ev.source !== sourceFilter) return false;
        if (search) {
          const hay = [
            ev.table_label_ar,
            ev.table_label_en,
            ev.resource,
            ev.summary_ar,
            ev.summary_en,
            ev.actor_name_ar,
            ev.actor_name,
            ev.actor_username,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    res.json({
      events: merged.slice(0, limit),
      total: merged.length,
      live_count: liveEvents.length,
      db_count: dbEvents.length,
      generated_at: new Date().toISOString(),
    });
  }));

  return router;
}
