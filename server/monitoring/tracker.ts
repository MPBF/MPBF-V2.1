import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export type DeviceType = "mobile" | "tablet" | "desktop" | "bot" | "api";

export type GeoInfo = {
  country: string | null;
  country_code: string | null;
  region: string | null;
  city: string | null;
  isp: string | null;
  timezone: string | null;
  source: "header" | "lookup" | "local" | "pending";
};

export type TrackedClient = {
  key: string;
  kind: "user" | "guest";
  user_id: number | null;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  role_name: string | null;
  role_name_ar: string | null;
  session_id_prefix: string | null;
  session_hash: string | null;
  ip: string;
  geo: GeoInfo;
  device_type: DeviceType;
  os: string;
  browser: string;
  user_agent: string;
  accept_language: string | null;
  referer: string | null;
  first_seen_at: number;
  last_seen_at: number;
  request_count: number;
  error_count: number;
  total_latency_ms: number;
  last_method: string;
  last_path: string;
  last_status: number;
  last_latency_ms: number;
};

export type EndpointMetric = {
  key: string;
  method: string;
  path: string;
  count: number;
  error_count: number;
  total_ms: number;
  max_ms: number;
  last_status: number;
  last_seen_at: number;
};

export type RecentErrorEvent = {
  id: number;
  timestamp: string;
  method: string;
  path: string;
  status: number;
  latency_ms: number;
  ip: string;
  kind: "user" | "guest";
  user_label: string;
  device_type: DeviceType;
  os: string;
  browser: string;
};

export type DbChangeAction = "create" | "update" | "delete";
export type DbChangeDomain =
  | "customers"
  | "orders"
  | "production"
  | "warehouse"
  | "users"
  | "hr"
  | "settings"
  | "notifications"
  | "integrations"
  | "tools"
  | "other";

export type DbChangeEvent = {
  id: string;
  timestamp: string;
  action: DbChangeAction;
  domain: DbChangeDomain;
  table_label_ar: string;
  table_label_en: string;
  resource: string;
  summary_ar: string;
  summary_en: string;
  actor_id: number | null;
  actor_name: string | null;
  actor_name_ar: string | null;
  actor_username: string | null;
  source: "live" | "database";
  method?: string;
  duration_ms?: number;
};

const MAX_CLIENTS = 500;
const MAX_ENDPOINTS = 300;
const MAX_RECENT_ERRORS = 120;
const MAX_DB_MUTATIONS = 400;
const MAX_LATENCY_SAMPLES = 400;
const GEO_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const GEO_CACHE_MAX = 500;

const clients = new Map<string, TrackedClient>();
const endpoints = new Map<string, EndpointMetric>();
const recentErrors: RecentErrorEvent[] = [];
const recentDbMutations: DbChangeEvent[] = [];
const latencySamples: number[] = [];
const minuteBuckets = new Map<number, { count: number; errors: number }>();
const geoCache = new Map<string, { info: GeoInfo; expiresAt: number }>();
const geoInFlight = new Set<string>();

let totalRequests = 0;
let status2xx = 0;
let status3xx = 0;
let status4xx = 0;
let status5xx = 0;
let errorSeq = 1;
let mutationSeq = 1;
let eventLoopLagMs = 0;
const startedAt = Date.now();

// Sample event-loop lag periodically without preventing clean process shutdown.
const lagInterval = setInterval(() => {
  const expected = Date.now() + 2000;
  const t = setTimeout(() => {
    eventLoopLagMs = Math.max(0, Date.now() - expected);
  }, 2000);
  t.unref?.();
}, 5000);
lagInterval.unref?.();

export function hashSessionId(sid: string): string {
  return createHash("sha256").update(sid).digest("hex").slice(0, 24);
}

export function extractClientIp(req: Request): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) return normalizeIp(cfIp.trim());
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const first = xff.split(",")[0]?.trim();
    if (first) return normalizeIp(first);
  }
  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) return normalizeIp(realIp.trim());
  return normalizeIp(req.ip || req.socket?.remoteAddress || "unknown");
}

function normalizeIp(raw: string): string {
  if (raw.startsWith("::ffff:")) return raw.slice(7);
  return raw;
}

export function isPrivateIp(ip: string): boolean {
  if (!ip || ip === "unknown" || ip === "::1" || ip === "127.0.0.1" || ip === "localhost") return true;
  if (ip.startsWith("10.") || ip.startsWith("192.168.") || ip.startsWith("169.254.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^(fc|fd|fe80:)/i.test(ip)) return true;
  return false;
}

export function parseUserAgent(uaRaw: string): { device_type: DeviceType; os: string; browser: string } {
  const ua = uaRaw || "";
  const lower = ua.toLowerCase();

  let device_type: DeviceType = "desktop";
  if (!ua || /curl\/|postman|insomnia|python-requests|axios\/|node-fetch|undici|httpie|okhttp|got\//.test(lower)) {
    device_type = "api";
  } else if (/bot|crawler|spider|slurp|googlebot|bingbot|facebookexternalhit|whatsapp|meta-externalagent|headless/.test(lower)) {
    device_type = "bot";
  } else if (/ipad|tablet|playbook|silk|kindle|(android(?!.*mobile))/.test(lower)) {
    device_type = "tablet";
  } else if (/iphone|ipod|android.*mobile|windows phone|blackberry|opera mini|mobile/.test(lower)) {
    device_type = "mobile";
  }

  let os = "Unknown";
  if (/iphone|ipad|ipod/.test(lower)) {
    const m = ua.match(/OS (\d+[_.\d]*)/i);
    os = m ? `iOS ${m[1].replace(/_/g, ".")}` : "iOS";
  } else if (/android/.test(lower)) {
    const m = ua.match(/Android ([\d.]+)/i);
    os = m ? `Android ${m[1]}` : "Android";
  } else if (/windows nt 10/.test(lower)) {
    os = "Windows 10/11";
  } else if (/windows nt 6\.3/.test(lower)) {
    os = "Windows 8.1";
  } else if (/windows nt 6\.1/.test(lower)) {
    os = "Windows 7";
  } else if (/windows/.test(lower)) {
    os = "Windows";
  } else if (/mac os x/.test(lower)) {
    const m = ua.match(/Mac OS X (\d+[_.\d]*)/i);
    os = m ? `macOS ${m[1].replace(/_/g, ".")}` : "macOS";
  } else if (/cros/.test(lower)) {
    os = "ChromeOS";
  } else if (/linux/.test(lower)) {
    os = "Linux";
  }

  let browser = "Unknown";
  if (/expo|okhttp|cfnetwork/.test(lower)) browser = "Mobile App";
  else if (/edg\//.test(lower)) browser = "Edge";
  else if (/opr\/|opera/.test(lower)) browser = "Opera";
  else if (/samsungbrowser/.test(lower)) browser = "Samsung Internet";
  else if (/firefox|fxios/.test(lower)) browser = "Firefox";
  else if (/chrome|crios/.test(lower) && !/edg\//.test(lower)) browser = "Chrome";
  else if (/safari/.test(lower) && !/chrome|crios/.test(lower)) browser = "Safari";
  else if (/curl\//.test(lower)) browser = "cURL";
  else if (/postman/.test(lower)) browser = "Postman";
  else if (/facebookexternalhit|meta-externalagent/.test(lower)) browser = "Meta Webhook";
  else if (device_type === "bot") browser = "Bot / Crawler";
  else if (device_type === "api") browser = "API Client";

  return { device_type, os, browser };
}

function geoFromHeaders(req: Request, ip: string): GeoInfo {
  if (isPrivateIp(ip)) {
    return { country: "شبكة محلية", country_code: "LOCAL", region: null, city: "Localhost", isp: "Internal", timezone: "Asia/Riyadh", source: "local" };
  }
  const countryCode = String(req.headers["cf-ipcountry"] || req.headers["x-vercel-ip-country"] || "").trim().toUpperCase() || null;
  const city = String(req.headers["cf-ipcity"] || req.headers["x-vercel-ip-city"] || "").trim() || null;
  const region = String(req.headers["cf-region"] || req.headers["x-vercel-ip-country-region"] || "").trim() || null;
  if (countryCode && countryCode !== "XX") {
    return { country: countryCode, country_code: countryCode, region, city, isp: null, timezone: null, source: "header" };
  }
  const cached = geoCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.info;
  return { country: null, country_code: null, region: null, city: null, isp: null, timezone: null, source: "pending" };
}

export async function resolveIpGeo(ip: string): Promise<GeoInfo> {
  if (isPrivateIp(ip)) {
    return { country: "شبكة محلية", country_code: "LOCAL", region: null, city: "Localhost", isp: "Internal", timezone: "Asia/Riyadh", source: "local" };
  }
  const cached = geoCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.info;
  if (geoInFlight.has(ip)) {
    return { country: null, country_code: null, region: null, city: null, isp: null, timezone: null, source: "pending" };
  }
  geoInFlight.add(ip);
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      const data: any = await res.json();
      if (data && data.success !== false) {
        const info: GeoInfo = {
          country: typeof data.country === "string" ? data.country : null,
          country_code: typeof data.country_code === "string" ? data.country_code : null,
          region: typeof data.region === "string" ? data.region : null,
          city: typeof data.city === "string" ? data.city : null,
          isp: typeof data.connection?.isp === "string" ? data.connection.isp : typeof data.connection?.org === "string" ? data.connection.org : null,
          timezone: typeof data.timezone?.id === "string" ? data.timezone.id : null,
          source: "lookup",
        };
        if (geoCache.size >= GEO_CACHE_MAX) {
          const oldestKey = geoCache.keys().next().value;
          if (oldestKey) geoCache.delete(oldestKey);
        }
        geoCache.set(ip, { info, expiresAt: Date.now() + GEO_CACHE_TTL_MS });
        // Update matching active clients in place
        for (const client of clients.values()) {
          if (client.ip === ip && client.geo.source !== "lookup") {
            client.geo = info;
          }
        }
        return info;
      }
    }
  } catch {
    // Non-fatal: keep pending/header info
  } finally {
    geoInFlight.delete(ip);
  }
  return cached?.info ?? { country: null, country_code: null, region: null, city: null, isp: null, timezone: null, source: "pending" };
}

function normalizePathForMetrics(path: string): string {
  return path
    .split("?")[0]
    .replace(/\/\d+(?=\/|$)/g, "/:id")
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/:uuid")
    .replace(/\/(ORD|PO|JO|ITM|ITEM|CAT|CUS|CID|MCH|SEC|MB)[-_A-Z0-9]+(?=\/|$)/gi, "/:code");
}

function shouldSkipTracking(path: string): boolean {
  if (path.startsWith("/assets/") || path.startsWith("/@") || path.startsWith("/node_modules/") || path.startsWith("/src/")) return true;
  if (/\.(js|css|map|png|jpg|jpeg|webp|svg|ico|woff2?|ttf|eot)$/i.test(path)) return true;
  return false;
}

function pruneClientsIfNeeded() {
  if (clients.size <= MAX_CLIENTS) return;
  const sorted = [...clients.entries()].sort((a, b) => a[1].last_seen_at - b[1].last_seen_at);
  const toRemove = sorted.length - MAX_CLIENTS;
  for (let i = 0; i < toRemove; i++) clients.delete(sorted[i][0]);
}

function pruneOldMinuteBuckets(nowMinute: number) {
  for (const key of minuteBuckets.keys()) {
    if (nowMinute - key > 60) minuteBuckets.delete(key);
  }
}

export function monitoringMiddleware(req: Request, res: Response, next: NextFunction) {
  const fullPath = req.originalUrl || req.path || "/";
  const cleanPath = fullPath.split("?")[0];
  if (shouldSkipTracking(cleanPath)) return next();

  const started = Date.now();
  res.on("finish", () => {
    // Avoid self-polling noise dominating traffic stats while still tracking the admin user's presence
    const isSelfMonitoringPoll = cleanPath.startsWith("/api/monitoring/");
    const latency = Math.max(0, Date.now() - started);
    const now = Date.now();
    const status = res.statusCode || 200;
    const isError = status >= 400;

    const ip = extractClientIp(req);
    const ua = String(req.headers["user-agent"] || "").slice(0, 400);
    const parsed = parseUserAgent(ua);
    const user: any = (req as any).user || null;
    const sid = typeof (req as any).sessionID === "string" ? (req as any).sessionID : null;

    const kind: "user" | "guest" = user?.id ? "user" : "guest";
    const uaShortHash = createHash("sha1").update(ua).digest("hex").slice(0, 8);
    const clientKey = kind === "user"
      ? `user:${user.id}:${sid ? hashSessionId(sid).slice(0, 10) : ip}`
      : `guest:${ip}:${uaShortHash}`;

    const existing = clients.get(clientKey);
    const geo = existing?.geo.source === "lookup" ? existing.geo : geoFromHeaders(req, ip);
    if (geo.source === "pending" && !isPrivateIp(ip)) {
      void resolveIpGeo(ip);
    }

    const updated: TrackedClient = {
      key: clientKey,
      kind,
      user_id: user?.id ?? null,
      username: user?.username ?? null,
      display_name: user?.display_name ?? null,
      display_name_ar: user?.display_name_ar ?? null,
      role_name: user?.role_name ?? null,
      role_name_ar: user?.role_name_ar ?? null,
      session_id_prefix: sid ? sid.slice(0, 8) : null,
      session_hash: sid ? hashSessionId(sid) : null,
      ip,
      geo,
      device_type: parsed.device_type,
      os: parsed.os,
      browser: parsed.browser,
      user_agent: ua,
      accept_language: typeof req.headers["accept-language"] === "string" ? req.headers["accept-language"].slice(0, 80) : null,
      referer: typeof req.headers["referer"] === "string" ? req.headers["referer"].slice(0, 200) : existing?.referer ?? null,
      first_seen_at: existing?.first_seen_at ?? now,
      last_seen_at: now,
      request_count: (existing?.request_count ?? 0) + (isSelfMonitoringPoll ? 0 : 1),
      error_count: (existing?.error_count ?? 0) + (!isSelfMonitoringPoll && isError ? 1 : 0),
      total_latency_ms: (existing?.total_latency_ms ?? 0) + (isSelfMonitoringPoll ? 0 : latency),
      last_method: isSelfMonitoringPoll && existing ? existing.last_method : req.method,
      last_path: isSelfMonitoringPoll && existing ? existing.last_path : cleanPath.slice(0, 200),
      last_status: isSelfMonitoringPoll && existing ? existing.last_status : status,
      last_latency_ms: isSelfMonitoringPoll && existing ? existing.last_latency_ms : latency,
    };
    clients.set(clientKey, updated);
    pruneClientsIfNeeded();

    if (isSelfMonitoringPoll) return;

    totalRequests += 1;
    if (status < 300) status2xx += 1;
    else if (status < 400) status3xx += 1;
    else if (status < 500) status4xx += 1;
    else status5xx += 1;

    latencySamples.push(latency);
    if (latencySamples.length > MAX_LATENCY_SAMPLES) latencySamples.shift();

    const nowMinute = Math.floor(now / 60000);
    const bucket = minuteBuckets.get(nowMinute) || { count: 0, errors: 0 };
    bucket.count += 1;
    if (isError) bucket.errors += 1;
    minuteBuckets.set(nowMinute, bucket);
    pruneOldMinuteBuckets(nowMinute);

    if (cleanPath.startsWith("/api/")) {
      const normPath = normalizePathForMetrics(cleanPath);
      const epKey = `${req.method} ${normPath}`;
      const ep = endpoints.get(epKey);
      if (ep) {
        ep.count += 1;
        if (isError) ep.error_count += 1;
        ep.total_ms += latency;
        if (latency > ep.max_ms) ep.max_ms = latency;
        ep.last_status = status;
        ep.last_seen_at = now;
      } else {
        if (endpoints.size >= MAX_ENDPOINTS) {
          const oldest = [...endpoints.entries()].sort((a, b) => a[1].last_seen_at - b[1].last_seen_at)[0];
          if (oldest) endpoints.delete(oldest[0]);
        }
        endpoints.set(epKey, {
          key: epKey,
          method: req.method,
          path: normPath,
          count: 1,
          error_count: isError ? 1 : 0,
          total_ms: latency,
          max_ms: latency,
          last_status: status,
          last_seen_at: now,
        });
      }
    }

    if (isError && cleanPath !== "/api/me") {
      recentErrors.unshift({
        id: errorSeq++,
        timestamp: new Date(now).toISOString(),
        method: req.method,
        path: cleanPath.slice(0, 200),
        status,
        latency_ms: latency,
        ip,
        kind,
        user_label: user?.display_name_ar || user?.display_name || user?.username || "ضيف / Guest",
        device_type: parsed.device_type,
        os: parsed.os,
        browser: parsed.browser,
      });
      if (recentErrors.length > MAX_RECENT_ERRORS) recentErrors.length = MAX_RECENT_ERRORS;
    }

    // Record successful API data mutations in bounded memory (zero DB overhead).
    if (
      cleanPath.startsWith("/api/") &&
      status >= 200 &&
      status < 300 &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
      !isIgnoredMutationPath(cleanPath)
    ) {
      const classified = classifyMutation(req.method, cleanPath);
      recentDbMutations.unshift({
        id: `live-${mutationSeq++}`,
        timestamp: new Date(now).toISOString(),
        action: classified.action,
        domain: classified.domain,
        table_label_ar: classified.ar,
        table_label_en: classified.en,
        resource: classified.resource,
        summary_ar: classified.summary_ar,
        summary_en: classified.summary_en,
        actor_id: user?.id ?? null,
        actor_name: user?.display_name ?? null,
        actor_name_ar: user?.display_name_ar ?? null,
        actor_username: user?.username ?? null,
        source: "live",
        method: req.method,
        duration_ms: latency,
      });
      if (recentDbMutations.length > MAX_DB_MUTATIONS) recentDbMutations.length = MAX_DB_MUTATIONS;
    }
  });

  next();
}

function isIgnoredMutationPath(path: string): boolean {
  return (
    path === "/api/login" ||
    path === "/api/logout" ||
    path === "/api/production/labels" ||
    path.startsWith("/api/monitoring/") ||
    path.startsWith("/api/notifications/webhook") ||
    path.startsWith("/api/notifications/sms/webhook") ||
    path.startsWith("/api/mcp")
  );
}

function classifyMutation(method: string, path: string): {
  action: DbChangeAction;
  domain: DbChangeDomain;
  ar: string;
  en: string;
  resource: string;
  summary_ar: string;
  summary_en: string;
} {
  const lower = path.toLowerCase();
  const segments = path.replace(/^\/api\//, "").split("/").filter(Boolean);
  const idMatch = path.match(/\/([0-9]+|C-[0-9]+|O-[0-9-]+|JO-[0-9-]+|M[0-9]+|CAT-[0-9]+|ITM-[0-9]+|ITEM-[0-9]+)(?:\/|$)/i);
  const resource = idMatch ? idMatch[1] : segments.slice(0, 2).join("/");

  let action: DbChangeAction =
    method === "DELETE" ? "delete" : method === "PUT" || method === "PATCH" ? "update" : "create";
  if (/(?:\/remove|\/delete|\/revoke|\/cancel)(?:\/|$)/.test(lower)) action = "delete";
  else if (/(?:\/reorder|\/start|\/close-film|\/force-complete|\/print|\/cut|\/rotate|\/toggle|\/approve|\/reject|\/status|\/folder)(?:\/|$)/.test(lower)) action = "update";

  const rules: Array<[RegExp, DbChangeDomain, string, string]> = [
    [/^\/api\/customers/, "customers", "العملاء", "Customers"],
    [/^\/api\/customer-products/, "customers", "منتجات العملاء", "Customer products"],
    [/^\/api\/categories/, "customers", "التصنيفات", "Categories"],
    [/^\/api\/items/, "customers", "الأصناف", "Items"],
    [/^\/api\/master-batch-colors/, "customers", "ألوان الماستر باتش", "Master batch colors"],
    [/^\/api\/orders/, "orders", "الطلبات", "Orders"],
    [/^\/api\/production-orders/, "production", "أوامر الإنتاج", "Production orders"],
    [/^\/api\/production\/queues/, "production", "طوابير الماكينات", "Machine queues"],
    [/^\/api\/production\/rolls/, "production", "رولات الإنتاج", "Production rolls"],
    [/^\/api\/production\/mixing/, "production", "خلط المواد الخام", "Raw material mixing"],
    [/^\/api\/production\/receipts/, "warehouse", "سندات الاستلام", "Warehouse receipts"],
    [/^\/api\/production\/deliveries/, "warehouse", "تسليمات العملاء", "Customer deliveries"],
    [/^\/api\/production\/locations/, "warehouse", "مواقع التخزين", "Storage locations"],
    [/^\/api\/production\/raw-materials/, "warehouse", "حركات الخام", "Raw material movements"],
    [/^\/api\/production/, "production", "تشغيل الإنتاج", "Production execution"],
    [/^\/api\/machines/, "production", "الماكينات", "Machines"],
    [/^\/api\/users/, "users", "المستخدمون", "Users"],
    [/^\/api\/roles/, "users", "الأدوار والصلاحيات", "Roles & permissions"],
    [/^\/api\/sections/, "users", "الأقسام", "Sections"],
    [/^\/api\/payroll/, "hr", "مسير الرواتب", "Monthly payroll"],
    [/^\/api\/salaries/, "hr", "الرواتب", "Employee salaries"],
    [/^\/api\/attendance/, "hr", "الحضور والانصراف", "Attendance"],
    [/^\/api\/hr|\/api\/shifts|\/api\/holidays|\/api\/violations|\/api\/administrative-requests/, "hr", "الموارد البشرية", "Human resources"],
    [/^\/api\/settings|\/api\/company-profile|\/api\/factory-settings/, "settings", "إعدادات المصنع", "Factory settings"],
    [/^\/api\/data-transfer|\/api\/database-backups/, "settings", "نقل ونسخ البيانات", "Data transfer & backups"],
    [/^\/api\/notifications/, "notifications", "الإشعارات وواتساب", "Notifications & WhatsApp"],
    [/^\/api\/integrations/, "integrations", "الربط ومفاتيح API", "Integrations & API"],
    [/^\/api\/tools/, "tools", "أدوات الإدارة", "Admin tools"],
  ];

  let domain: DbChangeDomain = "other";
  let ar = "بيانات النظام";
  let en = "System data";
  for (const [pattern, d, labelAr, labelEn] of rules) {
    if (pattern.test(lower)) {
      domain = d;
      ar = labelAr;
      en = labelEn;
      break;
    }
  }

  const verbAr = action === "create" ? "إضافة في" : action === "delete" ? "حذف من" : "تعديل في";
  const verbEn = action === "create" ? "Created in" : action === "delete" ? "Deleted from" : "Updated in";
  return {
    action,
    domain,
    ar,
    en,
    resource,
    summary_ar: `${verbAr} ${ar}${resource ? ` (${resource})` : ""}`,
    summary_en: `${verbEn} ${en}${resource ? ` (${resource})` : ""}`,
  };
}

export function getRecentDbMutations(): DbChangeEvent[] {
  return [...recentDbMutations];
}

export function getMonitoringSnapshot() {
  const now = Date.now();
  const nowMinute = Math.floor(now / 60000);
  pruneOldMinuteBuckets(nowMinute);

  let reqLast1m = 0;
  let reqLast5m = 0;
  let errLast5m = 0;
  for (const [m, b] of minuteBuckets.entries()) {
    const age = nowMinute - m;
    if (age <= 1) reqLast1m += b.count;
    if (age <= 5) {
      reqLast5m += b.count;
      errLast5m += b.errors;
    }
  }

  const sortedLatencies = [...latencySamples].sort((a, b) => a - b);
  const avgLatencyMs = sortedLatencies.length
    ? Math.round(sortedLatencies.reduce((s, v) => s + v, 0) / sortedLatencies.length)
    : 0;
  const p95LatencyMs = sortedLatencies.length
    ? sortedLatencies[Math.min(sortedLatencies.length - 1, Math.floor(sortedLatencies.length * 0.95))]
    : 0;

  const clientList = [...clients.values()]
    .filter((c) => now - c.last_seen_at <= 24 * 60 * 60 * 1000)
    .sort((a, b) => b.last_seen_at - a.last_seen_at)
    .map((c) => {
      const idleSec = Math.max(0, Math.floor((now - c.last_seen_at) / 1000));
      const presence: "online" | "idle" | "recent" = idleSec <= 120 ? "online" : idleSec <= 900 ? "idle" : "recent";
      return {
        ...c,
        presence,
        idle_seconds: idleSec,
        avg_latency_ms: c.request_count > 0 ? Math.round(c.total_latency_ms / c.request_count) : 0,
        first_seen_iso: new Date(c.first_seen_at).toISOString(),
        last_seen_iso: new Date(c.last_seen_at).toISOString(),
      };
    });

  const topEndpoints = [...endpoints.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 40)
    .map((e) => ({
      ...e,
      avg_ms: e.count > 0 ? Math.round(e.total_ms / e.count) : 0,
      last_seen_iso: new Date(e.last_seen_at).toISOString(),
    }));

  return {
    started_at: new Date(startedAt).toISOString(),
    event_loop_lag_ms: eventLoopLagMs,
    traffic: {
      total_requests: totalRequests,
      requests_per_min: reqLast1m,
      requests_5m: reqLast5m,
      errors_5m: errLast5m,
      status_2xx: status2xx,
      status_3xx: status3xx,
      status_4xx: status4xx,
      status_5xx: status5xx,
      avg_latency_ms: avgLatencyMs,
      p95_latency_ms: p95LatencyMs,
    },
    clients: clientList,
    endpoints: topEndpoints,
    recent_errors: recentErrors.slice(0, 100),
  };
}

export async function refreshPendingGeolocations(): Promise<number> {
  const ips = new Set<string>();
  for (const c of clients.values()) {
    if (!isPrivateIp(c.ip) && c.geo.source !== "lookup") ips.add(c.ip);
  }
  const batch = [...ips].slice(0, 15);
  await Promise.allSettled(batch.map((ip) => resolveIpGeo(ip)));
  return batch.length;
}

export function clearRecentErrors() {
  recentErrors.length = 0;
}
