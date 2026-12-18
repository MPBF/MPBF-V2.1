import {
  Activity,
  AlertTriangle,
  Bot,
  Cpu,
  Database,
  Globe,
  HardDrive,
  Laptop,
  LogOut,
  MapPin,
  Printer,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Tablet,
  Terminal,
  Trash2,
  UserCheck,
  UserX,
  Users,
  Wifi,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import i18n from "../../i18n";
import { api } from "../../lib/app-api";
import { defaultBranding, fetchBrandingSnapshot, type BrandingSnapshot } from "../../lib/branding";

import "./system-monitoring.css";

type GeoInfo = {
  country: string | null;
  country_code: string | null;
  region: string | null;
  city: string | null;
  isp: string | null;
  timezone: string | null;
  source: "header" | "lookup" | "local" | "pending";
};

type ClientRecord = {
  key: string;
  kind: "user" | "guest";
  presence: "online" | "idle" | "recent";
  idle_seconds: number;
  user_id: number | null;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  role_name: string | null;
  role_name_ar: string | null;
  session_id_prefix: string | null;
  session_hash: string | null;
  is_current: boolean;
  ip: string;
  geo: GeoInfo;
  device_type: "mobile" | "tablet" | "desktop" | "bot" | "api";
  os: string;
  browser: string;
  user_agent: string;
  accept_language: string | null;
  referer: string | null;
  first_seen_iso: string;
  last_seen_iso: string;
  request_count: number;
  error_count: number;
  avg_latency_ms: number;
  last_method: string;
  last_path: string;
  last_status: number;
  last_latency_ms: number;
};

type PersistedSession = {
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
};

type MonitoringOverview = {
  generated_at: string;
  environment: "production" | "development";
  server: {
    node_version: string;
    platform: string;
    hostname: string;
    pid: number;
    uptime_seconds: number;
    started_at: string;
    cpu_cores: number;
    cpu_model: string;
    load_avg: number[];
    event_loop_lag_ms: number;
    memory: {
      rss_bytes: number;
      heap_used_bytes: number;
      heap_total_bytes: number;
      external_bytes: number;
      system_total_bytes: number;
      system_free_bytes: number;
    };
  };
  database: {
    healthy: boolean;
    latency_ms: number;
    version: string;
    size_bytes: number;
    main_pool: { total: number; idle: number; waiting: number };
    session_pool: { total: number; idle: number; waiting: number };
    connections: Array<{ state: string; count: number }>;
    top_tables: Array<{ table_name: string; row_estimate: number; total_bytes: number; table_bytes: number; index_bytes: number }>;
    active_sessions_count: number;
    users_total: number;
    users_active: number;
    orders_total: number;
  };
  components: Array<{
    id: string;
    name_ar: string;
    name_en: string;
    status: "healthy" | "degraded" | "down" | "inactive";
    detail_ar: string;
    detail_en: string;
  }>;
  traffic: {
    total_requests: number;
    requests_per_min: number;
    requests_5m: number;
    errors_5m: number;
    status_2xx: number;
    status_3xx: number;
    status_4xx: number;
    status_5xx: number;
    avg_latency_ms: number;
    p95_latency_ms: number;
  };
  clients: ClientRecord[];
  persisted_sessions: PersistedSession[];
  endpoints: Array<{
    key: string;
    method: string;
    path: string;
    count: number;
    error_count: number;
    avg_ms: number;
    max_ms: number;
    last_status: number;
    last_seen_iso: string;
  }>;
  recent_errors: Array<{
    id: number;
    timestamp: string;
    method: string;
    path: string;
    status: number;
    latency_ms: number;
    ip: string;
    kind: "user" | "guest";
    user_label: string;
    device_type: "mobile" | "tablet" | "desktop" | "bot" | "api";
    os: string;
    browser: string;
  }>;
};

type SubTab = "clients" | "components" | "database" | "traffic";

const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return tx(`${d}ي ${h}س ${m}د`, `${d}d ${h}h ${m}m`);
  if (h > 0) return tx(`${h}س ${m}د`, `${h}h ${m}m`);
  return tx(`${m}د ${sec % 60}ث`, `${m}m ${sec % 60}s`);
}

function fmtIdle(sec: number): string {
  if (sec < 15) return tx("الآن", "Now");
  if (sec < 60) return tx(`منذ ${sec}ث`, `${sec}s ago`);
  if (sec < 3600) return tx(`منذ ${Math.floor(sec / 60)}د`, `${Math.floor(sec / 60)}m ago`);
  return tx(`منذ ${Math.floor(sec / 3600)}س`, `${Math.floor(sec / 3600)}h ago`);
}

function fmtDate(iso: string): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", {
      dateStyle: "short",
      timeStyle: "medium",
      calendar: "gregory",
      timeZone: "Asia/Riyadh",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function DeviceIcon({ type }: { type: ClientRecord["device_type"] }) {
  const labels: Record<ClientRecord["device_type"], string> = {
    mobile: tx("هاتف جوال", "Mobile"),
    tablet: tx("جهاز لوحي", "Tablet"),
    desktop: tx("كمبيوتر", "Desktop"),
    bot: tx("زاحف / بوت", "Bot / Webhook"),
    api: tx("عميل API", "API Client"),
  };
  const title = labels[type];
  if (type === "mobile") return <span title={title}><Smartphone size={15} /></span>;
  if (type === "tablet") return <span title={title}><Tablet size={15} /></span>;
  if (type === "bot") return <span title={title}><Bot size={15} /></span>;
  if (type === "api") return <span title={title}><Terminal size={15} /></span>;
  return <span title={title}><Laptop size={15} /></span>;
}

export default function SystemMonitoringAdmin({ refreshToken }: { refreshToken?: number }) {
  const [data, setData] = useState<MonitoringOverview | null>(null);
  const [branding, setBranding] = useState<BrandingSnapshot>(defaultBranding);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [subTab, setSubTab] = useState<SubTab>("clients");
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(10);

  // Filters & selections
  const [clientSearch, setClientSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [presenceFilter, setPresenceFilter] = useState("");
  const [deviceFilter, setDeviceFilter] = useState("");
  const [selectedClientKeys, setSelectedClientKeys] = useState<Set<string>>(new Set());

  const [tableSearch, setTableSearch] = useState("");
  const [selectedTables, setSelectedTables] = useState<Set<string>>(new Set());

  const [errorSearch, setErrorSearch] = useState("");
  const [errorStatusFilter, setErrorStatusFilter] = useState("");
  const [selectedErrors, setSelectedErrors] = useState<Set<number>>(new Set());

  const [confirmRevokeHash, setConfirmRevokeHash] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const res = (await api("/monitoring/overview")) as MonitoringOverview;
      setData(res);
    } catch (e) {
      setError((e as Error).message || tx("تعذر تحميل بيانات المراقبة.", "Failed to load monitoring data."));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void fetchBrandingSnapshot().then(setBranding).catch(() => {});
  }, [load, refreshToken]);

  useEffect(() => {
    if (!autoRefreshSec) return;
    const id = window.setInterval(() => void load(true), autoRefreshSec * 1000);
    return () => window.clearInterval(id);
  }, [autoRefreshSec, load]);

  const onlineUsers = useMemo(
    () => (data?.clients || []).filter((c) => c.kind === "user" && c.presence === "online").length,
    [data],
  );
  const onlineGuests = useMemo(
    () => (data?.clients || []).filter((c) => c.kind === "guest" && c.presence === "online").length,
    [data],
  );

  const filteredClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    return (data?.clients || []).filter((c) => {
      if (kindFilter && c.kind !== kindFilter) return false;
      if (presenceFilter && c.presence !== presenceFilter) return false;
      if (deviceFilter && c.device_type !== deviceFilter) return false;
      if (!q) return true;
      const hay = [
        c.display_name_ar,
        c.display_name,
        c.username,
        c.role_name_ar,
        c.role_name,
        c.ip,
        c.geo.country,
        c.geo.city,
        c.geo.isp,
        c.os,
        c.browser,
        c.last_path,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [data, clientSearch, kindFilter, presenceFilter, deviceFilter]);

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return (data?.database.top_tables || []).filter((t) => !q || t.table_name.toLowerCase().includes(q));
  }, [data, tableSearch]);

  const filteredErrors = useMemo(() => {
    const q = errorSearch.trim().toLowerCase();
    return (data?.recent_errors || []).filter((e) => {
      if (errorStatusFilter === "4xx" && (e.status < 400 || e.status >= 500)) return false;
      if (errorStatusFilter === "5xx" && e.status < 500) return false;
      if (!q) return true;
      return `${e.method} ${e.path} ${e.ip} ${e.user_label} ${e.status}`.toLowerCase().includes(q);
    });
  }, [data, errorSearch, errorStatusFilter]);

  const revokeSession = async (sidHash: string) => {
    setBusyAction(true);
    setError("");
    setNotice("");
    try {
      await api(`/monitoring/sessions/${encodeURIComponent(sidHash)}/revoke`, { method: "POST", body: "{}" });
      setConfirmRevokeHash(null);
      setNotice(tx("تم إنهاء الجلسة بنجاح وإخراج المستخدم.", "Session terminated successfully."));
      await load(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyAction(false);
    }
  };

  const refreshGeo = async () => {
    setBusyAction(true);
    setError("");
    setNotice("");
    try {
      const res = await api("/monitoring/geo/refresh", { method: "POST", body: "{}" });
      setNotice(tx(`تم تحديث الموقع الجغرافي لـ ${res.resolved} عنوان IP.`, `Refreshed geolocation for ${res.resolved} IPs.`));
      await load(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyAction(false);
    }
  };

  const clearErrors = async () => {
    setBusyAction(true);
    try {
      await api("/monitoring/errors/clear", { method: "POST", body: "{}" });
      setSelectedErrors(new Set());
      await load(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyAction(false);
    }
  };

  const heapPct = data?.server.memory.heap_total_bytes
    ? Math.min(100, Math.round((data.server.memory.heap_used_bytes / data.server.memory.heap_total_bytes) * 100))
    : 0;
  const sysMemUsed = data ? data.server.memory.system_total_bytes - data.server.memory.system_free_bytes : 0;
  const sysMemPct = data?.server.memory.system_total_bytes
    ? Math.min(100, Math.round((sysMemUsed / data.server.memory.system_total_bytes) * 100))
    : 0;

  return (
    <div className="mon-root">
      {/* A4 Print Header with Factory Branding */}
      <div className="mon-print-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {branding.logoSrc && <img src={branding.logoSrc} alt={branding.companyNameAr} />}
          <div>
            <strong>{branding.companyNameAr}</strong>
            <div style={{ fontSize: 11, color: "#475569" }}>{branding.companyNameEn}</div>
          </div>
        </div>
        <div style={{ textAlign: "end", fontSize: 11 }}>
          <strong>{tx("تقرير مراقبة النظام والاتصالات", "System & Connections Monitoring Report")}</strong>
          <div>{data ? fmtDate(data.generated_at) : ""}</div>
        </div>
      </div>

      {/* Header & Controls */}
      <div className="mon-header mon-no-print">
        <div>
          <h3>
            <Activity size={18} />
            {tx("مراقبة النظام والاتصالات", "System & Connections Monitor")}
            {data && (
              <span className={`mon-badge ${data.environment === "production" ? "good" : "warn"}`}>
                {data.environment === "production" ? tx("الإنتاج", "Production") : tx("التطوير", "Development")}
              </span>
            )}
          </h3>
          <div className="mon-subtext">
            {data
              ? tx(`آخر تحديث: ${fmtDate(data.generated_at)} · تشغيل منذ ${fmtUptime(data.server.uptime_seconds)}`, `Updated: ${fmtDate(data.generated_at)} · Uptime ${fmtUptime(data.server.uptime_seconds)}`)
              : tx("جارٍ قراءة حالة النظام...", "Loading telemetry...")}
          </div>
        </div>
        <div className="mon-toolbar">
          <select
            aria-label={tx("معدل التحديث التلقائي", "Auto-refresh interval")}
            value={autoRefreshSec}
            onChange={(e) => setAutoRefreshSec(Number(e.target.value))}
          >
            <option value={5}>{tx("تحديث كل 5 ث", "Every 5s")}</option>
            <option value={10}>{tx("تحديث كل 10 ث", "Every 10s")}</option>
            <option value={30}>{tx("تحديث كل 30 ث", "Every 30s")}</option>
            <option value={0}>{tx("تحديث يدوي", "Manual")}</option>
          </select>
          <button
            type="button"
            className="btn btn-muted"
            title={tx("تحديث الموقع الجغرافي لعناوين IP", "Refresh IP Geolocation")}
            disabled={busyAction}
            onClick={() => void refreshGeo()}
          >
            <Globe size={15} />
          </button>
          <button
            type="button"
            className="btn btn-muted"
            title={tx("طباعة التقرير بتنسيق A4", "Print A4 Report")}
            onClick={() => window.print()}
          >
            <Printer size={15} />
          </button>
          <button
            type="button"
            className="btn btn-primary"
            title={tx("تحديث الآن", "Refresh now")}
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw size={15} /> {tx("تحديث", "Refresh")}
          </button>
        </div>
      </div>

      {error && <div className="error" role="alert">{error}</div>}
      {notice && <div className="tag" role="status">{notice}</div>}

      {/* KPI Strip */}
      {data && (
        <div className="mon-kpis">
          <div className="mon-kpi">
            <div className="mon-kpi-top">
              <span>{tx("المتصلون الآن", "Online Now")}</span>
              <Wifi size={15} />
            </div>
            <div className="mon-kpi-val">{onlineUsers + onlineGuests}</div>
            <div className="mon-kpi-sub">
              {tx(`${onlineUsers} مستخدم · ${onlineGuests} ضيف`, `${onlineUsers} users · ${onlineGuests} guests`)}
            </div>
          </div>

          <div className="mon-kpi">
            <div className="mon-kpi-top">
              <span>{tx("الجلسات النشطة", "Active Sessions")}</span>
              <ShieldCheck size={15} />
            </div>
            <div className="mon-kpi-val">{data.database.active_sessions_count}</div>
            <div className="mon-kpi-sub">
              {tx(`من ${data.database.users_active} مستخدم نشط`, `of ${data.database.users_active} active users`)}
            </div>
          </div>

          <div className="mon-kpi">
            <div className="mon-kpi-top">
              <span>{tx("الذاكرة والخادم", "Server & Memory")}</span>
              <Cpu size={15} />
            </div>
            <div className="mon-kpi-val">{fmtBytes(data.server.memory.rss_bytes)}</div>
            <div className="mon-kpi-sub">
              {tx(`Heap ${heapPct}% · تأخر ${data.server.event_loop_lag_ms}ms`, `Heap ${heapPct}% · Lag ${data.server.event_loop_lag_ms}ms`)}
            </div>
          </div>

          <div className="mon-kpi">
            <div className="mon-kpi-top">
              <span>{tx("قاعدة البيانات", "Database")}</span>
              <Database size={15} />
            </div>
            <div className="mon-kpi-val">{data.database.healthy ? `${data.database.latency_ms} ms` : tx("متوقفة", "Down")}</div>
            <div className="mon-kpi-sub">
              {fmtBytes(data.database.size_bytes)} · Pool {data.database.main_pool.total}
            </div>
          </div>

          <div className="mon-kpi">
            <div className="mon-kpi-top">
              <span>{tx("حركة الطلبات", "Traffic")}</span>
              <Activity size={15} />
            </div>
            <div className="mon-kpi-val">{data.traffic.requests_per_min} / {tx("د", "m")}</div>
            <div className="mon-kpi-sub">
              {tx(`متوسط ${data.traffic.avg_latency_ms}ms · P95 ${data.traffic.p95_latency_ms}ms`, `Avg ${data.traffic.avg_latency_ms}ms · P95 ${data.traffic.p95_latency_ms}ms`)}
            </div>
          </div>

          <div className="mon-kpi">
            <div className="mon-kpi-top">
              <span>{tx("الأخطاء المسجلة", "Errors")}</span>
              <AlertTriangle size={15} />
            </div>
            <div className="mon-kpi-val">{data.traffic.status_5xx + data.traffic.status_4xx}</div>
            <div className="mon-kpi-sub">
              5xx: {data.traffic.status_5xx} · 4xx: {data.traffic.status_4xx}
            </div>
          </div>
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="mon-subtabs mon-no-print" role="tablist">
        <button type="button" className={subTab === "clients" ? "active" : ""} onClick={() => setSubTab("clients")}>
          <Users size={15} /> {tx("المتصلون والجلسات", "Clients & Sessions")} ({data?.clients.length ?? 0})
        </button>
        <button type="button" className={subTab === "components" ? "active" : ""} onClick={() => setSubTab("components")}>
          <Server size={15} /> {tx("مكونات النظام", "System Components")}
        </button>
        <button type="button" className={subTab === "database" ? "active" : ""} onClick={() => setSubTab("database")}>
          <Database size={15} /> {tx("قاعدة البيانات", "Database & Tables")}
        </button>
        <button type="button" className={subTab === "traffic" ? "active" : ""} onClick={() => setSubTab("traffic")}>
          <Activity size={15} /> {tx("الطلبات والأخطاء", "Traffic & Errors")}
        </button>
      </div>

      {/* TAB 1: Connected Users & Guests + Persisted Sessions */}
      {data && subTab === "clients" && (
        <>
          <section className="mon-card">
            <div className="mon-card-head">
              <h4><Users size={16} /> {tx("المستخدمون والضيوف المتصلون", "Connected Users & Guests")}</h4>
              <span className="mon-subtext">
                {selectedClientKeys.size > 0
                  ? tx(`محدد: ${selectedClientKeys.size} من ${filteredClients.length}`, `Selected: ${selectedClientKeys.size} of ${filteredClients.length}`)
                  : `${filteredClients.length} / ${data.clients.length}`}
              </span>
            </div>

            <div className="mon-filters mon-no-print">
              <input
                type="search"
                aria-label={tx("بحث في المتصلين", "Search connected clients")}
                placeholder={tx("بحث بالاسم، IP، المدينة، المتصفح، المسار...", "Search name, IP, city, browser, path...")}
                value={clientSearch}
                onChange={(e) => setClientSearch(e.target.value)}
              />
              <select aria-label={tx("النوع", "Type")} value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
                <option value="">{tx("الكل (مستخدم + ضيف)", "All (Users & Guests)")}</option>
                <option value="user">{tx("مستخدمون مسجلون", "Authenticated Users")}</option>
                <option value="guest">{tx("ضيوف وزوار", "Guests / Visitors")}</option>
              </select>
              <select aria-label={tx("الحالة", "Presence")} value={presenceFilter} onChange={(e) => setPresenceFilter(e.target.value)}>
                <option value="">{tx("كل الحالات", "All states")}</option>
                <option value="online">{tx("متصل الآن (≤2د)", "Online (≤2m)")}</option>
                <option value="idle">{tx("خامل (2–15د)", "Idle (2–15m)")}</option>
                <option value="recent">{tx("نشط مؤخراً", "Recent")}</option>
              </select>
              <select aria-label={tx("نوع الجهاز", "Device")} value={deviceFilter} onChange={(e) => setDeviceFilter(e.target.value)}>
                <option value="">{tx("كل الأجهزة", "All devices")}</option>
                <option value="desktop">{tx("كمبيوتر", "Desktop")}</option>
                <option value="mobile">{tx("جوال", "Mobile")}</option>
                <option value="tablet">{tx("تابلت", "Tablet")}</option>
                <option value="api">{tx("API", "API")}</option>
                <option value="bot">{tx("بوت / Webhook", "Bot / Webhook")}</option>
              </select>
            </div>

            <div className="mon-table-wrap">
              <table className="mon-table">
                <thead>
                  <tr>
                    <th className="mon-no-print" style={{ width: 28 }}>
                      <input
                        type="checkbox"
                        aria-label={tx("تحديد الكل", "Select all")}
                        checked={filteredClients.length > 0 && filteredClients.every((c) => selectedClientKeys.has(c.key))}
                        onChange={(e) => setSelectedClientKeys(e.target.checked ? new Set(filteredClients.map((c) => c.key)) : new Set())}
                      />
                    </th>
                    <th>{tx("الحالة", "State")}</th>
                    <th>{tx("المستخدم / الضيف", "User / Guest")}</th>
                    <th>{tx("عنوان IP والموقع", "IP & Location")}</th>
                    <th>{tx("الجهاز والنظام", "Device & OS")}</th>
                    <th>{tx("آخر مسار", "Last Request")}</th>
                    <th>{tx("النشاط", "Activity")}</th>
                    <th className="mon-no-print">{tx("إجراء", "Action")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredClients.map((c) => {
                    const selected = selectedClientKeys.has(c.key);
                    const locationParts = [c.geo.city, c.geo.country].filter(Boolean).join("، ");
                    return (
                      <tr key={c.key} className={selected ? "selected" : ""}>
                        <td className="mon-no-print">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={(e) => {
                              const next = new Set(selectedClientKeys);
                              if (e.target.checked) next.add(c.key);
                              else next.delete(c.key);
                              setSelectedClientKeys(next);
                            }}
                          />
                        </td>
                        <td>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }} title={fmtDate(c.last_seen_iso)}>
                            <span className={`mon-dot ${c.presence}`} />
                            <small>{fmtIdle(c.idle_seconds)}</small>
                          </span>
                        </td>
                        <td>
                          {c.kind === "user" ? (
                            <div>
                              <strong style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                <UserCheck size={13} />
                                {i18n.language === "en" ? c.display_name || c.username : c.display_name_ar || c.display_name || c.username}
                                {c.is_current && <span className="mon-badge good">{tx("أنت", "You")}</span>}
                              </strong>
                              <div className="mon-subtext">
                                {c.username} · {i18n.language === "en" ? c.role_name || "" : c.role_name_ar || c.role_name || ""}
                              </div>
                            </div>
                          ) : (
                            <span className="mon-badge neutral">
                              <UserX size={12} /> {tx("ضيف / زائر", "Guest")}
                            </span>
                          )}
                        </td>
                        <td>
                          <div className="mon-mono" dir="ltr">{c.ip}</div>
                          <div className="mon-subtext" style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            <MapPin size={11} />
                            {locationParts || (c.geo.source === "pending" ? tx("جارٍ التحديد...", "Resolving...") : tx("غير معروف", "Unknown"))}
                            {c.geo.isp ? ` · ${c.geo.isp}` : ""}
                          </div>
                        </td>
                        <td title={c.user_agent}>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            <DeviceIcon type={c.device_type} />
                            <span>{c.os} · {c.browser}</span>
                          </div>
                          {c.accept_language && <div className="mon-subtext">{c.accept_language.split(",")[0]}</div>}
                        </td>
                        <td>
                          <div className="mon-mono" dir="ltr" title={c.last_path}>
                            <strong>{c.last_method}</strong> {c.last_path.length > 34 ? `${c.last_path.slice(0, 34)}…` : c.last_path}
                          </div>
                          <div className="mon-subtext">
                            HTTP {c.last_status} · {c.last_latency_ms}ms
                          </div>
                        </td>
                        <td>
                          <div>{c.request_count} {tx("طلب", "req")}</div>
                          <div className="mon-subtext">
                            {c.avg_latency_ms}ms {c.error_count > 0 ? `· ${c.error_count} ${tx("خطأ", "err")}` : ""}
                          </div>
                        </td>
                        <td className="mon-no-print">
                          {c.kind === "user" && c.session_hash && !c.is_current ? (
                            confirmRevokeHash === c.session_hash ? (
                              <span style={{ display: "inline-flex", gap: 4 }}>
                                <button type="button" className="btn btn-primary" disabled={busyAction} onClick={() => void revokeSession(c.session_hash!)}>
                                  {tx("تأكيد", "Confirm")}
                                </button>
                                <button type="button" className="btn btn-muted" onClick={() => setConfirmRevokeHash(null)}>
                                  {tx("إلغاء", "Cancel")}
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-plain"
                                title={tx("إنهاء جلسة المستخدم فوراً", "Terminate user session")}
                                onClick={() => setConfirmRevokeHash(c.session_hash)}
                              >
                                <LogOut size={15} />
                              </button>
                            )
                          ) : (
                            <span className="mon-subtext">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {!filteredClients.length && (
                    <tr>
                      <td colSpan={8} style={{ textAlign: "center", padding: 18, color: "#64748b" }}>
                        {tx("لا يوجد متصلون مطابقون للفلتر الحالي.", "No matching clients.")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Persisted DB Sessions */}
          <section className="mon-card">
            <div className="mon-card-head">
              <h4><ShieldCheck size={16} /> {tx("الجلسات المحفوظة النشطة في قاعدة البيانات", "Active Persisted Sessions")}</h4>
              <span className="mon-subtext">{data.persisted_sessions.length}</span>
            </div>
            <div className="mon-table-wrap">
              <table className="mon-table">
                <thead>
                  <tr>
                    <th>{tx("بادئة الجلسة", "Session")}</th>
                    <th>{tx("المستخدم", "User")}</th>
                    <th>{tx("الدور", "Role")}</th>
                    <th>{tx("تاريخ الانتهاء", "Expires At")}</th>
                    <th className="mon-no-print">{tx("إجراء", "Action")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.persisted_sessions.map((s) => (
                    <tr key={s.sid_hash}>
                      <td className="mon-mono" dir="ltr">{s.sid_prefix}…</td>
                      <td>
                        <strong>{i18n.language === "en" ? s.display_name || s.username || "Guest" : s.display_name_ar || s.display_name || s.username || "ضيف"}</strong>
                        {s.is_current && <> <span className="mon-badge good">{tx("جلستك الحالية", "Current")}</span></>}
                      </td>
                      <td>{i18n.language === "en" ? s.role_name || "—" : s.role_name_ar || s.role_name || "—"}</td>
                      <td>{fmtDate(s.expire)}</td>
                      <td className="mon-no-print">
                        {!s.is_current ? (
                          confirmRevokeHash === s.sid_hash ? (
                            <span style={{ display: "inline-flex", gap: 4 }}>
                              <button type="button" className="btn btn-primary" disabled={busyAction} onClick={() => void revokeSession(s.sid_hash)}>
                                {tx("تأكيد", "Confirm")}
                              </button>
                              <button type="button" className="btn btn-muted" onClick={() => setConfirmRevokeHash(null)}>
                                {tx("إلغاء", "Cancel")}
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-plain"
                              title={tx("إنهاء الجلسة", "Revoke session")}
                              onClick={() => setConfirmRevokeHash(s.sid_hash)}
                            >
                              <LogOut size={15} />
                            </button>
                          )
                        ) : (
                          <span className="mon-subtext">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* TAB 2: System Components & Runtime */}
      {data && subTab === "components" && (
        <>
          <section className="mon-card">
            <div className="mon-card-head">
              <h4><Server size={16} /> {tx("حالة مكونات النظام والخدمات", "System Components Health")}</h4>
            </div>
            <div className="mon-components-grid">
              {data.components.map((c) => (
                <div className="mon-component" key={c.id}>
                  <div className="mon-component-head">
                    <strong>{i18n.language === "en" ? c.name_en : c.name_ar}</strong>
                    <span className={`mon-badge ${c.status === "healthy" ? "good" : c.status === "degraded" ? "warn" : c.status === "down" ? "bad" : "neutral"}`}>
                      <span className={`mon-dot ${c.status}`} />
                      {c.status === "healthy" ? tx("سليم", "Healthy") : c.status === "degraded" ? tx("تنبيه", "Degraded") : c.status === "down" ? tx("متوقف", "Down") : tx("غير مفعّل", "Inactive")}
                    </span>
                  </div>
                  <div className="mon-subtext">{i18n.language === "en" ? c.detail_en : c.detail_ar}</div>
                </div>
              ))}
            </div>
          </section>

          <section className="mon-card">
            <div className="mon-card-head">
              <h4><Cpu size={16} /> {tx("موارد الخادم ووقت التشغيل", "Server Resources & Runtime")}</h4>
            </div>
            <div className="mon-components-grid">
              <div className="mon-component">
                <strong>{tx("المعالج والنظام", "CPU & Platform")}</strong>
                <div className="mon-subtext">{data.server.cpu_cores} {tx("أنوية", "cores")} · {data.server.platform}</div>
                <div className="mon-subtext">Load Avg (1/5/15m): <span className="mon-mono">{data.server.load_avg.join(" / ")}</span></div>
                <div className="mon-subtext">PID: <span className="mon-mono">{data.server.pid}</span> · {data.server.node_version}</div>
              </div>
              <div className="mon-component">
                <strong>{tx("ذاكرة العملية (Node Heap)", "Process Memory (Heap)")}</strong>
                <div className="mon-subtext">
                  {fmtBytes(data.server.memory.heap_used_bytes)} / {fmtBytes(data.server.memory.heap_total_bytes)} ({heapPct}%) · RSS {fmtBytes(data.server.memory.rss_bytes)}
                </div>
                <div className="mon-bar-track"><div className="mon-bar-fill" style={{ width: `${heapPct}%` }} /></div>
              </div>
              <div className="mon-component">
                <strong>{tx("ذاكرة النظام الكلية", "Host Memory")}</strong>
                <div className="mon-subtext">
                  {fmtBytes(sysMemUsed)} / {fmtBytes(data.server.memory.system_total_bytes)} ({sysMemPct}%)
                </div>
                <div className="mon-bar-track"><div className="mon-bar-fill" style={{ width: `${sysMemPct}%` }} /></div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* TAB 3: Database & Tables */}
      {data && subTab === "database" && (
        <>
          <section className="mon-card">
            <div className="mon-card-head">
              <h4><HardDrive size={16} /> {tx("اتصالات وحالة قاعدة البيانات", "Database Pools & Connections")}</h4>
              <span className="mon-subtext">{data.database.version}</span>
            </div>
            <div className="mon-components-grid">
              <div className="mon-component">
                <strong>{tx("تجمع الاتصالات الرئيسي", "Main Pool")}</strong>
                <div className="mon-subtext">
                  {tx(`الإجمالي: ${data.database.main_pool.total} · خامل: ${data.database.main_pool.idle} · انتظار: ${data.database.main_pool.waiting}`, `Total: ${data.database.main_pool.total} · Idle: ${data.database.main_pool.idle} · Waiting: ${data.database.main_pool.waiting}`)}
                </div>
              </div>
              <div className="mon-component">
                <strong>{tx("تجمع الجلسات", "Session Pool")}</strong>
                <div className="mon-subtext">
                  {tx(`الإجمالي: ${data.database.session_pool.total} · خامل: ${data.database.session_pool.idle} · انتظار: ${data.database.session_pool.waiting}`, `Total: ${data.database.session_pool.total} · Idle: ${data.database.session_pool.idle} · Waiting: ${data.database.session_pool.waiting}`)}
                </div>
              </div>
              <div className="mon-component">
                <strong>{tx("نشاط PostgreSQL", "PostgreSQL Activity")}</strong>
                <div className="mon-subtext">
                  {data.database.connections.map((c) => `${c.state}: ${c.count}`).join(" · ") || "—"}
                </div>
              </div>
            </div>
          </section>

          <section className="mon-card">
            <div className="mon-card-head">
              <h4><Database size={16} /> {tx("أكبر الجداول وحجم التخزين", "Top Tables & Storage")}</h4>
              <span className="mon-subtext">{fmtBytes(data.database.size_bytes)}</span>
            </div>
            <div className="mon-filters mon-no-print">
              <input
                type="search"
                aria-label={tx("بحث في الجداول", "Search tables")}
                placeholder={tx("بحث باسم الجدول...", "Search table name...")}
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
              />
            </div>
            <div className="mon-table-wrap">
              <table className="mon-table">
                <thead>
                  <tr>
                    <th className="mon-no-print" style={{ width: 28 }}>
                      <input
                        type="checkbox"
                        checked={filteredTables.length > 0 && filteredTables.every((t) => selectedTables.has(t.table_name))}
                        onChange={(e) => setSelectedTables(e.target.checked ? new Set(filteredTables.map((t) => t.table_name)) : new Set())}
                      />
                    </th>
                    <th>{tx("الجدول", "Table")}</th>
                    <th>{tx("عدد الصفوف (تقديري)", "Est. Rows")}</th>
                    <th>{tx("حجم البيانات", "Table Size")}</th>
                    <th>{tx("حجم الفهارس", "Index Size")}</th>
                    <th>{tx("الحجم الإجمالي", "Total Size")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTables.map((t) => {
                    const sel = selectedTables.has(t.table_name);
                    return (
                      <tr key={t.table_name} className={sel ? "selected" : ""}>
                        <td className="mon-no-print">
                          <input
                            type="checkbox"
                            checked={sel}
                            onChange={(e) => {
                              const next = new Set(selectedTables);
                              if (e.target.checked) next.add(t.table_name);
                              else next.delete(t.table_name);
                              setSelectedTables(next);
                            }}
                          />
                        </td>
                        <td className="mon-mono">{t.table_name}</td>
                        <td>{t.row_estimate.toLocaleString()}</td>
                        <td>{fmtBytes(t.table_bytes)}</td>
                        <td>{fmtBytes(t.index_bytes)}</td>
                        <td><strong>{fmtBytes(t.total_bytes)}</strong></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* TAB 4: Traffic & Recent Errors */}
      {data && subTab === "traffic" && (
        <>
          <section className="mon-card">
            <div className="mon-card-head">
              <h4><Activity size={16} /> {tx("أكثر نقاط API استخداماً والأداء", "Top API Endpoints & Latency")}</h4>
              <span className="mon-subtext">
                2xx: {data.traffic.status_2xx} · 3xx: {data.traffic.status_3xx} · 4xx: {data.traffic.status_4xx} · 5xx: {data.traffic.status_5xx}
              </span>
            </div>
            <div className="mon-table-wrap">
              <table className="mon-table">
                <thead>
                  <tr>
                    <th>{tx("النقطة", "Endpoint")}</th>
                    <th>{tx("الطلبات", "Requests")}</th>
                    <th>{tx("الأخطاء", "Errors")}</th>
                    <th>{tx("المتوسط", "Avg")}</th>
                    <th>{tx("الأقصى", "Max")}</th>
                    <th>{tx("آخر حالة", "Last Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.endpoints.map((e) => (
                    <tr key={e.key}>
                      <td className="mon-mono" dir="ltr"><strong>{e.method}</strong> {e.path}</td>
                      <td>{e.count}</td>
                      <td>{e.error_count > 0 ? <span className="mon-badge bad">{e.error_count}</span> : "0"}</td>
                      <td>{e.avg_ms} ms</td>
                      <td>{e.max_ms} ms</td>
                      <td><span className={`mon-badge ${e.last_status >= 500 ? "bad" : e.last_status >= 400 ? "warn" : "good"}`}>{e.last_status}</span></td>
                    </tr>
                  ))}
                  {!data.endpoints.length && (
                    <tr><td colSpan={6} style={{ textAlign: "center", padding: 14, color: "#64748b" }}>{tx("لا توجد طلبات مسجلة بعد.", "No endpoints recorded yet.")}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="mon-card">
            <div className="mon-card-head">
              <h4><AlertTriangle size={16} /> {tx("سجل الأخطاء الأخيرة (4xx / 5xx)", "Recent Errors Log (4xx / 5xx)")}</h4>
              <button
                type="button"
                className="btn btn-muted mon-no-print"
                disabled={busyAction || !data.recent_errors.length}
                title={tx("مسح السجل المؤقت", "Clear log")}
                onClick={() => void clearErrors()}
              >
                <Trash2 size={14} /> {tx("مسح", "Clear")}
              </button>
            </div>
            <div className="mon-filters mon-no-print">
              <input
                type="search"
                placeholder={tx("بحث في المسار، IP، المستخدم...", "Search path, IP, user...")}
                value={errorSearch}
                onChange={(e) => setErrorSearch(e.target.value)}
              />
              <select value={errorStatusFilter} onChange={(e) => setErrorStatusFilter(e.target.value)}>
                <option value="">{tx("كل الأخطاء", "All errors")}</option>
                <option value="5xx">{tx("أخطاء الخادم (5xx)", "Server errors (5xx)")}</option>
                <option value="4xx">{tx("أخطاء الطلب (4xx)", "Client errors (4xx)")}</option>
              </select>
            </div>
            <div className="mon-table-wrap">
              <table className="mon-table">
                <thead>
                  <tr>
                    <th className="mon-no-print" style={{ width: 28 }}>
                      <input
                        type="checkbox"
                        checked={filteredErrors.length > 0 && filteredErrors.every((e) => selectedErrors.has(e.id))}
                        onChange={(e) => setSelectedErrors(e.target.checked ? new Set(filteredErrors.map((x) => x.id)) : new Set())}
                      />
                    </th>
                    <th>{tx("الوقت", "Time")}</th>
                    <th>{tx("الحالة", "Status")}</th>
                    <th>{tx("المسار", "Path")}</th>
                    <th>{tx("المستخدم", "User")}</th>
                    <th>{tx("IP والجهاز", "IP & Device")}</th>
                    <th>{tx("الزمن", "Latency")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredErrors.map((e) => {
                    const sel = selectedErrors.has(e.id);
                    return (
                      <tr key={e.id} className={sel ? "selected" : ""}>
                        <td className="mon-no-print">
                          <input
                            type="checkbox"
                            checked={sel}
                            onChange={(ev) => {
                              const next = new Set(selectedErrors);
                              if (ev.target.checked) next.add(e.id);
                              else next.delete(e.id);
                              setSelectedErrors(next);
                            }}
                          />
                        </td>
                        <td>{fmtDate(e.timestamp)}</td>
                        <td><span className={`mon-badge ${e.status >= 500 ? "bad" : "warn"}`}>{e.status}</span></td>
                        <td className="mon-mono" dir="ltr"><strong>{e.method}</strong> {e.path}</td>
                        <td>{e.user_label}</td>
                        <td><span className="mon-mono" dir="ltr">{e.ip}</span> · {e.os}</td>
                        <td>{e.latency_ms} ms</td>
                      </tr>
                    );
                  })}
                  {!filteredErrors.length && (
                    <tr><td colSpan={7} style={{ textAlign: "center", padding: 14, color: "#64748b" }}>{tx("لا توجد أخطاء مسجلة.", "No errors recorded.")}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
