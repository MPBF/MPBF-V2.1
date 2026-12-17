import {
  Activity,
  Check,
  Copy,
  Cpu,
  Download,
  Edit3,
  Globe,
  KeyRound,
  Link2,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCw,
  Search,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { api } from "../../lib/app-api";
import {
  CONNECTION_AUTH_TYPES,
  CONNECTION_DIRECTIONS,
  CONNECTION_PROVIDERS,
  INTEGRATION_SCOPES,
  type ApiIntegrationKey,
  type ConnectionAuthType,
  type ConnectionDirection,
  type ConnectionProvider,
  type ExternalIntegration,
  type IntegrationAudit,
  type IntegrationMcpServer,
  type IntegrationScope,
  type IntegrationWebhook,
  type IntegrationWebhookDelivery,
} from "../../../../shared/notifications";
import "../notifications.css";
import {
  authTypeLabel,
  directionLabel,
  fmtDate,
  providerLabel,
  scopeLabel,
  tx,
  type IntegrationOverview,
} from "./integrations/integrations-helpers";
import McpIntegrationsPanel from "./integrations/McpIntegrationsPanel";
import WebhooksPanel from "./integrations/WebhooksPanel";
import { printA4FactoryTable } from "./integrations/print-table";

type Props = { user: { permissions?: string[] }; refreshToken?: number };
type EndpointDoc = { path: string; scope: string; description: string };
type TabId = "overview" | "keys" | "mcp" | "webhooks" | "connections" | "audit";

const hasAdmin = (user: Props["user"]) => user.permissions?.includes("admin");

export default function ApiIntegrationsAdmin({ user, refreshToken = 0 }: Props) {
  const [tab, setTab] = useState<TabId>("overview");
  const [overview, setOverview] = useState<IntegrationOverview | null>(null);
  const [keys, setKeys] = useState<ApiIntegrationKey[]>([]);
  const [scopes, setScopes] = useState<IntegrationScope[]>([...INTEGRATION_SCOPES]);
  const [connections, setConnections] = useState<ExternalIntegration[]>([]);
  const [webhooks, setWebhooks] = useState<IntegrationWebhook[]>([]);
  const [deliveries, setDeliveries] = useState<IntegrationWebhookDelivery[]>([]);
  const [mcpServers, setMcpServers] = useState<IntegrationMcpServer[]>([]);
  const [audit, setAudit] = useState<IntegrationAudit[]>([]);
  const [docs, setDocs] = useState<{ base_path: string; mcp_path?: string; endpoints: EndpointDoc[]; rate_limit: number } | null>(null);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingConnId, setTestingConnId] = useState("");
  const [copiedId, setCopiedId] = useState("");

  // One-time token display
  const [token, setToken] = useState("");

  // Key form & filters
  const [keyFormOpen, setKeyFormOpen] = useState(false);
  const [keyForm, setKeyForm] = useState({
    name: "",
    description: "",
    scopes: ["orders:read", "production:read"] as IntegrationScope[],
    expiry_preset: "90" as "30" | "90" | "180" | "365" | "custom",
    expires_at: "",
    rate_limit_per_min: 120,
    allowed_ips: "",
  });
  const [keySearch, setKeySearch] = useState("");
  const [keyStatusFilter, setKeyStatusFilter] = useState<"all" | "active" | "revoked">("all");
  const [keyScopeFilter, setKeyScopeFilter] = useState<string>("all");
  const [selectedKeyIds, setSelectedKeyIds] = useState<number[]>([]);

  // Connection form & filters
  const [connectionEdit, setConnectionEdit] = useState<ExternalIntegration | null>(null);
  const [connectionFormOpen, setConnectionFormOpen] = useState(false);
  const [connectionForm, setConnectionForm] = useState<{
    name: string;
    provider: ConnectionProvider;
    direction: ConnectionDirection;
    auth_type: ConnectionAuthType;
    auth_header_name: string;
    timeout_ms: number;
    notes: string;
    base_url: string;
    enabled: boolean;
    secret: string;
  }>({
    name: "",
    provider: "generic",
    direction: "outbound",
    auth_type: "bearer",
    auth_header_name: "X-API-Key",
    timeout_ms: 10000,
    notes: "",
    base_url: "",
    enabled: false,
    secret: "",
  });
  const [connSearch, setConnSearch] = useState("");
  const [connProviderFilter, setConnProviderFilter] = useState<string>("all");
  const [connDirectionFilter, setConnDirectionFilter] = useState<string>("all");
  const [selectedConnIds, setSelectedConnIds] = useState<string[]>([]);

  // Audit filters & docs helper
  const [auditSearch, setAuditSearch] = useState("");
  const [auditActionFilter, setAuditActionFilter] = useState<string>("all");
  const [selectedAuditIds, setSelectedAuditIds] = useState<number[]>([]);
  const [curlEndpoint, setCurlEndpoint] = useState("/orders");

  const admin = hasAdmin(user);

  const load = useCallback(async () => {
    if (!admin) return;
    setLoading(true);
    setError("");
    const results = await Promise.allSettled([
      api("/integrations/overview"),
      api("/integrations/keys"),
      api("/integrations/connections"),
      api("/integrations/webhooks"),
      api("/integrations/webhooks/deliveries?limit=50"),
      api("/integrations/mcp-servers"),
      api("/integrations/audit?limit=100"),
      api("/integrations/docs"),
    ]);
    if (results[0].status === "fulfilled") setOverview(results[0].value);
    if (results[1].status === "fulfilled") {
      setKeys(results[1].value.rows || []);
      if (results[1].value.scopes?.length) setScopes(results[1].value.scopes);
    } else setError((results[1].reason as Error).message);
    if (results[2].status === "fulfilled") setConnections(results[2].value.rows || []);
    if (results[3].status === "fulfilled") setWebhooks(results[3].value.rows || []);
    if (results[4].status === "fulfilled") setDeliveries(results[4].value.rows || []);
    if (results[5].status === "fulfilled") setMcpServers(results[5].value.rows || []);
    if (results[6].status === "fulfilled") setAudit(results[6].value.rows || []);
    if (results[7].status === "fulfilled") setDocs(results[7].value);
    setLoading(false);
  }, [admin]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const copyValue = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId(""), 1600);
    } catch {
      setError(tx("تعذر النسخ تلقائياً.", "Clipboard unavailable."));
    }
  };

  // Filtered Keys
  const filteredKeys = useMemo(() => {
    const q = keySearch.trim().toLowerCase();
    return keys.filter((k) => {
      const isRevoked = Boolean(k.revoked_at) || Date.parse(k.expires_at) <= Date.now();
      if (keyStatusFilter === "active" && isRevoked) return false;
      if (keyStatusFilter === "revoked" && !isRevoked) return false;
      if (keyScopeFilter !== "all" && !k.scopes.includes(keyScopeFilter as IntegrationScope)) return false;
      if (!q) return true;
      return (
        k.name.toLowerCase().includes(q) ||
        k.prefix.toLowerCase().includes(q) ||
        (k.description || "").toLowerCase().includes(q)
      );
    });
  }, [keys, keySearch, keyStatusFilter, keyScopeFilter]);

  // Filtered Connections
  const filteredConnections = useMemo(() => {
    const q = connSearch.trim().toLowerCase();
    return connections.filter((c) => {
      if (connProviderFilter !== "all" && c.provider !== connProviderFilter) return false;
      if (connDirectionFilter !== "all" && (c.direction || "outbound") !== connDirectionFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.base_url || "").toLowerCase().includes(q) ||
        (c.notes || "").toLowerCase().includes(q)
      );
    });
  }, [connections, connSearch, connProviderFilter, connDirectionFilter]);

  // Filtered Audit
  const auditActions = useMemo(() => Array.from(new Set(audit.map((a) => a.action))), [audit]);
  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return audit.filter((a) => {
      if (auditActionFilter !== "all" && a.action !== auditActionFilter) return false;
      if (!q) return true;
      return a.action.toLowerCase().includes(q) || a.resource.toLowerCase().includes(q);
    });
  }, [audit, auditSearch, auditActionFilter]);

  if (!admin) {
    return (
      <div className="error" role="alert">
        {tx("هذه الصفحة متاحة لمدير النظام فقط.", "This page is restricted to administrators.")}
      </div>
    );
  }

  // Key actions
  const createKey = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!keyForm.scopes.length) {
      setError(tx("اختر نطاقاً واحداً على الأقل.", "Select at least one scope."));
      return;
    }
    const expiryDate =
      keyForm.expiry_preset === "custom"
        ? new Date(keyForm.expires_at)
        : new Date(Date.now() + Number(keyForm.expiry_preset) * 86400000);
    const days = (expiryDate.getTime() - Date.now()) / 86400000;
    if (!Number.isFinite(expiryDate.getTime()) || days <= 0 || days > 365) {
      setError(tx("يجب أن يكون الانتهاء مستقبلياً وخلال 365 يوماً.", "Expiry must be in the future and within 365 days."));
      return;
    }
    setSaving(true);
    try {
      const result = await api("/integrations/keys", {
        method: "POST",
        body: JSON.stringify({
          name: keyForm.name.trim(),
          description: keyForm.description.trim() || null,
          scopes: keyForm.scopes,
          rate_limit_per_min: Number(keyForm.rate_limit_per_min) || 120,
          allowed_ips: keyForm.allowed_ips.trim() || null,
          expires_at: expiryDate.toISOString(),
        }),
      });
      setToken(result.token || "");
      setKeyFormOpen(false);
      setKeyForm({
        name: "",
        description: "",
        scopes: ["orders:read", "production:read"],
        expiry_preset: "90",
        expires_at: "",
        rate_limit_per_min: 120,
        allowed_ips: "",
      });
      setNotice(tx("تم إنشاء المفتاح. انسخه الآن؛ لن يظهر مرة أخرى.", "Key created. Copy it now; it will not be shown again."));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const rotateKey = async (key: ApiIntegrationKey) => {
    if (!window.confirm(tx(`تدوير المفتاح "${key.name}"؟ سيتم إلغاء القديم فوراً وإصدار مفتاح جديد بنفس الصلاحيات.`, `Rotate key "${key.name}"? The old key will be revoked immediately.`))) return;
    setError("");
    try {
      const res = await api(`/integrations/keys/${key.id}/rotate`, { method: "POST", body: "{}" });
      setToken(res.token || "");
      setNotice(tx("تم تدوير المفتاح. انسخ المفتاح الجديد الآن.", "Key rotated. Copy the new key now."));
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const revokeKey = async (key: ApiIntegrationKey) => {
    if (!window.confirm(tx(`إلغاء المفتاح "${key.name}"؟ لن يمكن التراجع عن ذلك.`, `Revoke "${key.name}"? This cannot be undone.`))) return;
    setError("");
    try {
      await api(`/integrations/keys/${key.id}/revoke`, { method: "POST", body: "{}" });
      setNotice(tx("تم إلغاء المفتاح.", "Key revoked."));
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Connection actions
  const beginConnection = (row?: ExternalIntegration) => {
    setConnectionEdit(row || null);
    setConnectionForm(
      row
        ? {
            name: row.name,
            provider: (CONNECTION_PROVIDERS.includes(row.provider as ConnectionProvider) ? row.provider : "generic") as ConnectionProvider,
            direction: row.direction || "outbound",
            auth_type: row.auth_type || "bearer",
            auth_header_name: row.auth_header_name || "X-API-Key",
            timeout_ms: row.timeout_ms || 10000,
            notes: row.notes || "",
            base_url: row.base_url || "",
            enabled: row.enabled,
            secret: "",
          }
        : {
            name: "",
            provider: "generic",
            direction: "outbound",
            auth_type: "bearer",
            auth_header_name: "X-API-Key",
            timeout_ms: 10000,
            notes: "",
            base_url: "",
            enabled: false,
            secret: "",
          },
    );
    setConnectionFormOpen(true);
  };

  const saveConnection = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: connectionForm.name.trim(),
        provider: connectionForm.provider,
        direction: connectionForm.direction,
        auth_type: connectionForm.auth_type,
        auth_header_name:
          connectionForm.auth_type === "api_key_header" || connectionForm.auth_type === "custom_header"
            ? connectionForm.auth_header_name.trim() || "X-API-Key"
            : null,
        timeout_ms: Number(connectionForm.timeout_ms) || 10000,
        notes: connectionForm.notes.trim() || null,
        base_url: connectionForm.base_url.trim() || null,
        enabled: connectionForm.enabled,
      };
      if (connectionForm.secret) body.secret = connectionForm.secret;
      const row = connectionEdit;
      await api(row ? `/integrations/connections/${row.id}` : "/integrations/connections", {
        method: row ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
      setConnectionFormOpen(false);
      setConnectionEdit(null);
      setNotice(tx("تم حفظ إعداد الاتصال الخارجي.", "External connection saved."));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async (row: ExternalIntegration) => {
    setTestingConnId(row.id);
    setError("");
    try {
      const res = await api(`/integrations/connections/${row.id}/test`, { method: "POST", body: "{}" });
      if (res.ok) setNotice(tx(`نجح اختبار الاتصال بـ ${row.name}: ${res.message}`, `Connection test passed for ${row.name}: ${res.message}`));
      else setError(tx(`فشل اختبار ${row.name}: ${res.message}`, `Connection test failed for ${row.name}: ${res.message}`));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTestingConnId("");
    }
  };

  const deleteConnection = async (row: ExternalIntegration) => {
    if (!window.confirm(tx(`حذف الاتصال "${row.name}"؟`, `Delete connection "${row.name}"?`))) return;
    try {
      await api(`/integrations/connections/${row.id}`, { method: "DELETE" });
      setNotice(tx("تم حذف الاتصال.", "Connection deleted."));
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Print helpers (all A4 with Factory Settings logo & name)
  const printKeys = async () => {
    const rows = (selectedKeyIds.length ? filteredKeys.filter((k) => selectedKeyIds.includes(k.id)) : filteredKeys).map((k) => [
      k.name,
      `${k.prefix}••••`,
      k.scopes.map(scopeLabel).join("، "),
      `${k.rate_limit_per_min ?? 120}/m`,
      k.revoked_at ? tx("ملغى", "Revoked") : tx("نشط", "Active"),
      fmtDate(k.expires_at),
      fmtDate(k.last_used_at),
    ]);
    await printA4FactoryTable({
      title: tx("مفاتيح الربط API", "API Integration Keys"),
      headers: [tx("الاسم", "Name"), tx("البادئة", "Prefix"), tx("النطاقات", "Scopes"), tx("الحد", "Rate"), tx("الحالة", "Status"), tx("الانتهاء", "Expires"), tx("آخر استخدام", "Last Used")],
      rows,
    });
  };

  const printConnections = async () => {
    const rows = (selectedConnIds.length ? filteredConnections.filter((c) => selectedConnIds.includes(c.id)) : filteredConnections).map((c) => [
      c.name,
      providerLabel(c.provider),
      directionLabel(c.direction),
      authTypeLabel(c.auth_type),
      c.base_url || "—",
      c.enabled ? tx("مفعّل", "Enabled") : tx("متوقف", "Disabled"),
      c.last_test_message || "—",
    ]);
    await printA4FactoryTable({
      title: tx("الاتصالات الخارجية", "External Connections"),
      headers: [tx("الاسم", "Name"), tx("النوع", "Provider"), tx("الاتجاه", "Direction"), tx("المصادقة", "Auth"), tx("الرابط", "URL"), tx("الحالة", "Status"), tx("آخر اختبار", "Last Test")],
      rows,
    });
  };

  const printAudit = async () => {
    const rows = (selectedAuditIds.length ? filteredAudit.filter((a) => selectedAuditIds.includes(a.id)) : filteredAudit).map((a) => [
      String(a.id),
      a.action,
      a.resource,
      String(a.actor_id ?? "—"),
      fmtDate(a.created_at),
    ]);
    await printA4FactoryTable({
      title: tx("سجل تدقيق التكاملات", "Integration Audit Log"),
      headers: ["#", tx("الإجراء", "Action"), tx("المورد", "Resource"), tx("المنفذ", "Actor"), tx("التاريخ", "Timestamp")],
      rows,
    });
  };

  const downloadOpenApi = async () => {
    try {
      const spec = await api("/integrations/openapi.json");
      const blob = new Blob([JSON.stringify(spec, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "mpbf-integration-openapi-3.1.json";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const tabs: readonly [TabId, string, typeof KeyRound][] = [
    ["overview", tx("الروابط والنظرة العامة", "Overview & Endpoints"), Globe],
    ["keys", tx("مفاتيح API", "API Keys"), KeyRound],
    ["mcp", tx("خادم وأدوات MCP", "MCP Server & Clients"), Cpu],
    ["webhooks", tx("الـ Webhooks الصادرة", "Outbound Webhooks"), Webhook],
    ["connections", tx("الاتصالات الخارجية", "External Connections"), Link2],
    ["audit", tx("التدقيق والتوثيق", "Audit & Docs"), Activity],
  ];

  const endpointRows = overview
    ? [
        { id: "rest", label: tx("واجهة REST API v1 (وارد)", "REST API v1 (Inbound)"), link: overview.endpoints.rest_api, auth: "Bearer mpbf_..." },
        { id: "mcp", label: tx("خادم MCP المدمج (وارد)", "Built-in MCP Server (Inbound)"), link: overview.endpoints.mcp_server, auth: "Bearer mpbf_... (mcp:access)" },
        { id: "wa", label: tx("Webhook واتساب (Meta)", "WhatsApp Webhook (Meta)"), link: overview.endpoints.whatsapp_webhook, auth: "HMAC-SHA256 / Verify Token" },
        { id: "sms", label: tx("Webhook الرسائل النصية (تقنيات)", "SMS Webhook (Taqnyat)"), link: overview.endpoints.sms_webhook, auth: "Optional Bearer/Token" },
        { id: "oas", label: tx("مواصفة OpenAPI 3.1 JSON", "OpenAPI 3.1 Spec JSON"), link: overview.endpoints.openapi, auth: tx("جلسة مدير النظام", "Admin session") },
      ]
    : [];

  return (
    <div className="integrations-page">
      <header className="notify-hero">
        <div className="notify-hero-copy">
          <div className="eyebrow">{tx("مركز الربط والتكامل الشامل", "UNIFIED INTEGRATION HUB")}</div>
          <h2>{tx("مفاتيح الربط API والتكاملات وـ MCP", "API Keys, MCP & Integrations")}</h2>
          <p>
            {tx(
              "إدارة مركزية لربط المصنع بالأنظمة الخارجية (REST API، خادم وعملاء MCP، Webhooks صادرة وواردة، واتصالات خارجية مشفّرة).",
              "Centralized inbound/outbound connectivity: scoped REST API v1, MCP server & external clients, signed webhooks, and encrypted connections.",
            )}
          </p>
        </div>
        <div className="notify-hero-actions">
          <button
            type="button"
            className="btn btn-muted"
            title={tx("تحديث البيانات", "Refresh data")}
            aria-label={tx("تحديث البيانات", "Refresh data")}
            onClick={() => void load()}
          >
            <RefreshCw size={15} />
          </button>
          <button type="button" className="btn btn-muted" onClick={() => void downloadOpenApi()}>
            <Download size={15} />
            OpenAPI 3.1
          </button>
          <div className="notify-hero-mark" aria-hidden="true">
            <KeyRound size={28} />
          </div>
        </div>
      </header>

      {error && (
        <div className="error" role="alert">
          {error}
          <button className="btn btn-plain" onClick={() => void load()}>
            {tx("إعادة المحاولة", "Retry")}
          </button>
        </div>
      )}
      {notice && (
        <div className="success" role="status">
          <Check size={16} />
          {notice}
        </div>
      )}

      {/* KPI Summary Strip */}
      {overview && (
        <div className="notify-summary" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
          <div className="notify-metric">
            <span>{tx("مفاتيح API النشطة", "Active API Keys")}</span>
            <strong>{overview.counts.keys.active} / {overview.counts.keys.total}</strong>
          </div>
          <div className="notify-metric">
            <span>{tx("خوادم MCP الخارجية", "External MCP Servers")}</span>
            <strong>{overview.counts.mcp_servers.active} / {overview.counts.mcp_servers.total}</strong>
          </div>
          <div className="notify-metric">
            <span>{tx("Webhooks صادرة مفعّلة", "Active Outbound Webhooks")}</span>
            <strong>{overview.counts.webhooks.active} / {overview.counts.webhooks.total}</strong>
          </div>
          <div className="notify-metric">
            <span>{tx("اتصالات خارجية مفعّلة", "Active Connections")}</span>
            <strong>{overview.counts.connections.active} / {overview.counts.connections.total}</strong>
          </div>
        </div>
      )}

      <div className="notify-tabs" role="tablist" aria-label={tx("تبويبات التكامل", "Integration tabs")}>
        {tabs.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`integration-tab-${id}`}
            aria-controls={`integration-panel-${id}`}
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>

      <section className="notify-panel" id={`integration-panel-${tab}`} role="tabpanel" aria-labelledby={`integration-tab-${tab}`}>
        {/* 1. OVERVIEW & ENDPOINTS */}
        {tab === "overview" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("دليل روابط الربط (الإنتاج والتطوير)", "Unified Integration Endpoints (Prod & Dev)")}</h3>
                <small className="cell-sub">
                  {tx("جميع مسارات الاستقبال والربط المتاحة حالياً في النظام جاهزة للنسخ المباشر.", "All live system inbound endpoints ready for one-click copy.")}
                </small>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => setTab("keys")}>
                <Plus size={15} />
                {tx("إنشاء مفتاح API / MCP", "Create API / MCP Key")}
              </button>
            </div>
            <div className="notify-panel-body">
              <div className="notify-table-wrap">
                <table className="notify-data-table">
                  <thead>
                    <tr>
                      <th>{tx("الخدمة", "Service")}</th>
                      <th>{tx("رابط الإنتاج (Production)", "Production URL")}</th>
                      <th>{tx("رابط التطوير (Development)", "Development URL")}</th>
                      <th>{tx("المصادقة", "Auth")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {endpointRows.map((row) => (
                      <tr key={row.id}>
                        <td><strong>{row.label}</strong></td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <code dir="ltr" style={{ fontSize: 11 }}>{row.link.production}</code>
                            <button
                              type="button"
                              className="btn btn-plain"
                              title={tx("نسخ رابط الإنتاج", "Copy production URL")}
                              aria-label={tx("نسخ رابط الإنتاج", "Copy production URL")}
                              onClick={() => void copyValue(`prod-${row.id}`, row.link.production)}
                            >
                              {copiedId === `prod-${row.id}` ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                          </div>
                        </td>
                        <td>
                          {row.link.development ? (
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <code dir="ltr" style={{ fontSize: 11 }}>{row.link.development}</code>
                              <button
                                type="button"
                                className="btn btn-plain"
                                title={tx("نسخ رابط التطوير", "Copy dev URL")}
                                aria-label={tx("نسخ رابط التطوير", "Copy dev URL")}
                                onClick={() => void copyValue(`dev-${row.id}`, row.link.development!)}
                              >
                                {copiedId === `dev-${row.id}` ? <Check size={14} /> : <Copy size={14} />}
                              </button>
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td><span className="notify-tag">{row.auth}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="notify-footnote-compact">
                {tx(
                  "ملاحظة أمنية: جميع مفاتيح API تقتصر على القراءة فقط مع حد طلبات مستقل لكل مفتاح، وجميع الاتصالات الصادرة محمية بفحص HTTPS ومنع عناوين الشبكات الداخلية (SSRF Protection).",
                  "Security note: API keys are strictly read-only with per-key rate limits; all outbound requests enforce HTTPS and block private/loopback IP ranges.",
                )}
              </p>
            </div>
          </>
        )}

        {/* 2. API KEYS */}
        {tab === "keys" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("مفاتيح الوصول (REST API & MCP)", "Access Keys (REST API & MCP)")}</h3>
                <small className="cell-sub">{tx("نطاقات دقيقة، تدوير فوري، قوائم IP اختيارية، وحد طلبات لكل مفتاح.", "Granular scopes, instant rotation, optional IP allowlist, and per-key rate limits.")}</small>
              </div>
              <div className="notify-toolbar">
                <button type="button" className="btn btn-primary" onClick={() => { setKeyFormOpen((v) => !v); setToken(""); }}>
                  <Plus size={15} />
                  {tx("إنشاء مفتاح", "Create key")}
                </button>
                <button type="button" className="btn btn-muted" title={tx("طباعة A4 بشعار المصنع", "Print A4")} onClick={() => void printKeys()}>
                  <Printer size={15} />
                  {selectedKeyIds.length ? `${tx("طباعة المحدد", "Print selected")} (${selectedKeyIds.length})` : tx("طباعة", "Print")}
                </button>
              </div>
            </div>
            <div className="notify-panel-body">
              {token && (
                <div className="integration-token" style={{ marginBottom: 14 }}>
                  <strong>{tx("يُعرض المفتاح مرة واحدة فقط", "Shown once only")}</strong>
                  <small className="cell-sub">{tx("انسخ المفتاح واحفظه في مكان آمن الآن؛ لن يمكن استرجاعه لاحقاً.", "Copy and store this key securely now; it cannot be retrieved later.")}</small>
                  <code>{token}</code>
                  <div className="notify-toolbar">
                    <button type="button" className="btn btn-muted" onClick={() => void copyValue("new-token", token)}>
                      {copiedId === "new-token" ? <Check size={14} /> : <Copy size={14} />}
                      {copiedId === "new-token" ? tx("تم النسخ", "Copied") : tx("نسخ المفتاح", "Copy key")}
                    </button>
                    <button type="button" className="btn btn-plain" onClick={() => setToken("")}>
                      {tx("إخفاء ومسح", "Dismiss & clear")}
                    </button>
                  </div>
                </div>
              )}

              {keyFormOpen && (
                <form className="integration-form" onSubmit={createKey} style={{ padding: "14px 0", borderBottom: "1px solid var(--line)" }}>
                  <div className="field">
                    <label htmlFor="api-key-name">{tx("اسم المفتاح / النظام", "Key / integration name")}</label>
                    <input id="api-key-name" required maxLength={100} value={keyForm.name} onChange={(e) => setKeyForm({ ...keyForm, name: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="api-key-preset">{tx("مدة الصلاحية", "Validity period")}</label>
                    <select
                      id="api-key-preset"
                      value={keyForm.expiry_preset}
                      onChange={(e) => setKeyForm({ ...keyForm, expiry_preset: e.target.value as typeof keyForm.expiry_preset })}
                    >
                      <option value="30">{tx("30 يوماً", "30 days")}</option>
                      <option value="90">{tx("90 يوماً (موصى به)", "90 days (recommended)")}</option>
                      <option value="180">{tx("180 يوماً", "180 days")}</option>
                      <option value="365">{tx("سنة كاملة (365 يوماً)", "1 year (365 days)")}</option>
                      <option value="custom">{tx("تاريخ مخصص…", "Custom date…")}</option>
                    </select>
                  </div>
                  {keyForm.expiry_preset === "custom" && (
                    <div className="field">
                      <label htmlFor="api-key-expiry">{tx("تاريخ الانتهاء المخصص", "Custom expiry date")}</label>
                      <input id="api-key-expiry" required type="datetime-local" value={keyForm.expires_at} onChange={(e) => setKeyForm({ ...keyForm, expires_at: e.target.value })} />
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="api-key-rate">{tx("حد الطلبات / دقيقة", "Rate limit / min")}</label>
                    <select
                      id="api-key-rate"
                      value={keyForm.rate_limit_per_min}
                      onChange={(e) => setKeyForm({ ...keyForm, rate_limit_per_min: Number(e.target.value) })}
                    >
                      <option value={60}>60 / min</option>
                      <option value={120}>120 / min</option>
                      <option value={300}>300 / min</option>
                      <option value={600}>600 / min</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="api-key-ips">{tx("عناوين IP المسموحة (اختياري)", "Allowed IPs (optional)")}</label>
                    <input id="api-key-ips" placeholder="203.0.113.10, 198.51.100.4" value={keyForm.allowed_ips} onChange={(e) => setKeyForm({ ...keyForm, allowed_ips: e.target.value })} />
                  </div>
                  <div className="field wide">
                    <label htmlFor="api-key-desc">{tx("وصف مختصر (اختياري)", "Short description (optional)")}</label>
                    <input id="api-key-desc" maxLength={240} value={keyForm.description} onChange={(e) => setKeyForm({ ...keyForm, description: e.target.value })} />
                  </div>
                  <fieldset className="field wide" style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend>{tx("النطاقات المسموحة (قراءة فقط + MCP)", "Granted scopes (read-only + MCP)")}</legend>
                    <div className="integration-scope-list">
                      {scopes.map((scope) => (
                        <label className="check-row" key={scope}>
                          <input
                            type="checkbox"
                            checked={keyForm.scopes.includes(scope)}
                            onChange={(e) =>
                              setKeyForm((form) => ({
                                ...form,
                                scopes: e.target.checked ? [...form.scopes, scope] : form.scopes.filter((s) => s !== scope),
                              }))
                            }
                          />
                          {scopeLabel(scope)}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div className="wide" style={{ display: "flex", gap: 8 }}>
                    <button className="btn btn-primary" disabled={saving}>{saving ? tx("جارٍ الإنشاء…", "Creating…") : tx("إنشاء المفتاح", "Create key")}</button>
                    <button type="button" className="btn btn-muted" onClick={() => setKeyFormOpen(false)}>{tx("إلغاء", "Cancel")}</button>
                  </div>
                </form>
              )}

              <div className="notify-toolbar" style={{ margin: "12px 0" }}>
                <div className="field" style={{ flex: "1 1 200px" }}>
                  <input type="search" placeholder={tx("بحث باسم المفتاح أو البادئة…", "Search key name or prefix…")} value={keySearch} onChange={(e) => setKeySearch(e.target.value)} />
                </div>
                <div className="field">
                  <select aria-label={tx("فلترة الحالة", "Status filter")} value={keyStatusFilter} onChange={(e) => setKeyStatusFilter(e.target.value as "all" | "active" | "revoked")}>
                    <option value="all">{tx("كل الحالات", "All statuses")}</option>
                    <option value="active">{tx("نشط", "Active")}</option>
                    <option value="revoked">{tx("ملغى / منتهي", "Revoked / Expired")}</option>
                  </select>
                </div>
                <div className="field">
                  <select aria-label={tx("فلترة النطاق", "Scope filter")} value={keyScopeFilter} onChange={(e) => setKeyScopeFilter(e.target.value)}>
                    <option value="all">{tx("كل النطاقات", "All scopes")}</option>
                    {scopes.map((s) => <option key={s} value={s}>{scopeLabel(s)}</option>)}
                  </select>
                </div>
                <span className="notify-count-badge"><Search size={13} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} />{filteredKeys.length}</span>
              </div>

              {loading ? (
                <div className="notify-skeleton"><div className="skeleton" /></div>
              ) : (
                <div className="notify-table-wrap">
                  <table className="notify-data-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>
                          <input
                            type="checkbox"
                            checked={filteredKeys.length > 0 && filteredKeys.every((k) => selectedKeyIds.includes(k.id))}
                            onChange={() =>
                              setSelectedKeyIds(
                                filteredKeys.every((k) => selectedKeyIds.includes(k.id)) ? [] : filteredKeys.map((k) => k.id),
                              )
                            }
                            aria-label={tx("تحديد الكل", "Select all")}
                          />
                        </th>
                        <th>{tx("المفتاح", "Key")}</th>
                        <th>{tx("النطاقات", "Scopes")}</th>
                        <th>{tx("الحد والانتهاء", "Limit & Expiry")}</th>
                        <th>{tx("الحالة", "Status")}</th>
                        <th style={{ width: 92 }}>{tx("إجراءات", "Actions")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredKeys.map((key) => {
                        const expired = Date.parse(key.expires_at) <= Date.now();
                        const active = !key.revoked_at && !expired;
                        return (
                          <tr key={key.id}>
                            <td>
                              <input
                                type="checkbox"
                                checked={selectedKeyIds.includes(key.id)}
                                onChange={() =>
                                  setSelectedKeyIds((prev) => (prev.includes(key.id) ? prev.filter((x) => x !== key.id) : [...prev, key.id]))
                                }
                                aria-label={key.name}
                              />
                            </td>
                            <td>
                              <strong>{key.name}</strong>
                              <code dir="ltr" style={{ fontSize: 11 }}>{key.prefix}••••</code>
                              {key.description && <small className="cell-sub" style={{ display: "block" }}>{key.description}</small>}
                            </td>
                            <td>
                              <div className="integration-meta">
                                {key.scopes.map((s) => <span className="notify-tag" key={s}>{scopeLabel(s)}</span>)}
                              </div>
                            </td>
                            <td>
                              <small className="cell-sub" style={{ display: "block" }}>{key.rate_limit_per_min ?? 120}/min · {fmtDate(key.expires_at)}</small>
                              <small className="cell-sub">{tx("آخر استخدام", "Last")}: {fmtDate(key.last_used_at)}</small>
                            </td>
                            <td>
                              <span className={`notify-tag ${active ? "good" : "bad"}`}>
                                {key.revoked_at ? tx("ملغى", "Revoked") : expired ? tx("منتهي", "Expired") : tx("نشط", "Active")}
                              </span>
                            </td>
                            <td>
                              {!key.revoked_at && (
                                <div className="notify-log-actions">
                                  <button type="button" className="btn btn-muted" title={tx("تدوير المفتاح", "Rotate key")} aria-label={tx("تدوير المفتاح", "Rotate key")} onClick={() => void rotateKey(key)}>
                                    <RotateCw size={14} />
                                  </button>
                                  <button type="button" className="btn btn-danger" title={tx("إلغاء المفتاح", "Revoke key")} aria-label={tx("إلغاء المفتاح", "Revoke key")} onClick={() => void revokeKey(key)}>
                                    <X size={14} />
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {!filteredKeys.length && (
                        <tr><td colSpan={6} className="notify-empty"><strong>{tx("لا توجد مفاتيح مطابقة", "No matching API keys")}</strong></td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

        {/* 3. MCP SERVER & CLIENTS */}
        {tab === "mcp" && (
          <div className="notify-panel-body">
            <McpIntegrationsPanel
              overview={overview}
              servers={mcpServers}
              loading={loading}
              onChanged={load}
              onError={setError}
              onNotice={setNotice}
            />
          </div>
        )}

        {/* 4. OUTBOUND WEBHOOKS */}
        {tab === "webhooks" && (
          <div className="notify-panel-body">
            <WebhooksPanel
              webhooks={webhooks}
              deliveries={deliveries}
              loading={loading}
              onChanged={load}
              onError={setError}
              onNotice={setNotice}
            />
          </div>
        )}

        {/* 5. EXTERNAL CONNECTIONS */}
        {tab === "connections" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("الاتصالات الخارجية (ERP / المحاسبة / الأنظمة)", "External Connections")}</h3>
                <small className="cell-sub">{tx("إعدادات مشفّرة للربط الصادر أو الثنائي مع اختبار اتصال حي محمي بـ HTTPS.", "Encrypted credentials for outbound/bidirectional systems with live HTTPS health checks.")}</small>
              </div>
              <div className="notify-toolbar">
                <button type="button" className="btn btn-primary" onClick={() => beginConnection()}>
                  <Plus size={15} />
                  {tx("إضافة اتصال", "Add connection")}
                </button>
                <button type="button" className="btn btn-muted" title={tx("طباعة A4 بشعار المصنع", "Print A4")} onClick={() => void printConnections()}>
                  <Printer size={15} />
                  {selectedConnIds.length ? `${tx("طباعة المحدد", "Print selected")} (${selectedConnIds.length})` : tx("طباعة", "Print")}
                </button>
              </div>
            </div>
            <div className="notify-panel-body">
              {connectionFormOpen && (
                <form className="integration-form" onSubmit={saveConnection} style={{ padding: "14px 0", borderBottom: "1px solid var(--line)" }}>
                  <div className="field">
                    <label htmlFor="connection-name">{tx("اسم الاتصال", "Connection name")}</label>
                    <input id="connection-name" required value={connectionForm.name} onChange={(e) => setConnectionForm({ ...connectionForm, name: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="connection-provider">{tx("نوع النظام / المزود", "Provider")}</label>
                    <select id="connection-provider" value={connectionForm.provider} onChange={(e) => setConnectionForm({ ...connectionForm, provider: e.target.value as ConnectionProvider })}>
                      {CONNECTION_PROVIDERS.map((p) => <option key={p} value={p}>{providerLabel(p)}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="connection-direction">{tx("اتجاه الربط", "Direction")}</label>
                    <select id="connection-direction" value={connectionForm.direction} onChange={(e) => setConnectionForm({ ...connectionForm, direction: e.target.value as ConnectionDirection })}>
                      {CONNECTION_DIRECTIONS.map((d) => <option key={d} value={d}>{directionLabel(d)}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="connection-auth">{tx("طريقة المصادقة", "Auth method")}</label>
                    <select id="connection-auth" value={connectionForm.auth_type} onChange={(e) => setConnectionForm({ ...connectionForm, auth_type: e.target.value as ConnectionAuthType })}>
                      {CONNECTION_AUTH_TYPES.map((a) => <option key={a} value={a}>{authTypeLabel(a)}</option>)}
                    </select>
                  </div>
                  {(connectionForm.auth_type === "api_key_header" || connectionForm.auth_type === "custom_header") && (
                    <div className="field">
                      <label htmlFor="connection-header">{tx("اسم الترويسة", "Header name")}</label>
                      <input id="connection-header" value={connectionForm.auth_header_name} onChange={(e) => setConnectionForm({ ...connectionForm, auth_header_name: e.target.value })} />
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="connection-timeout">{tx("مهلة الاتصال", "Timeout")}</label>
                    <select id="connection-timeout" value={connectionForm.timeout_ms} onChange={(e) => setConnectionForm({ ...connectionForm, timeout_ms: Number(e.target.value) })}>
                      <option value={5000}>5s</option>
                      <option value={10000}>10s</option>
                      <option value={15000}>15s</option>
                      <option value={30000}>30s</option>
                    </select>
                  </div>
                  <div className="field wide">
                    <label htmlFor="connection-url">{tx("عنوان HTTPS الأساسي", "HTTPS Base URL")}</label>
                    <input id="connection-url" type="url" placeholder="https://" value={connectionForm.base_url} onChange={(e) => setConnectionForm({ ...connectionForm, base_url: e.target.value })} />
                  </div>
                  {connectionForm.auth_type !== "none" && (
                    <div className="field">
                      <label htmlFor="connection-secret">
                        {connectionEdit?.has_secret ? tx("سر جديد (فارغ للاحتفاظ بالحالي)", "New secret (blank keeps current)") : tx("سر الاتصال (مشفر)", "Connection secret (encrypted)")}
                      </label>
                      <input id="connection-secret" type="password" autoComplete="new-password" value={connectionForm.secret} onChange={(e) => setConnectionForm({ ...connectionForm, secret: e.target.value })} />
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="connection-notes">{tx("ملاحظة", "Note")}</label>
                    <input id="connection-notes" maxLength={300} value={connectionForm.notes} onChange={(e) => setConnectionForm({ ...connectionForm, notes: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="check-row">
                      <input type="checkbox" checked={connectionForm.enabled} onChange={(e) => setConnectionForm({ ...connectionForm, enabled: e.target.checked })} />
                      {tx("مفعّل", "Enabled")}
                    </label>
                  </div>
                  <div className="wide" style={{ display: "flex", gap: 8 }}>
                    <button className="btn btn-primary" disabled={saving}>{saving ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ", "Save")}</button>
                    <button type="button" className="btn btn-muted" onClick={() => setConnectionFormOpen(false)}>{tx("إلغاء", "Cancel")}</button>
                  </div>
                </form>
              )}

              <div className="notify-toolbar" style={{ margin: "12px 0" }}>
                <div className="field" style={{ flex: "1 1 200px" }}>
                  <input type="search" placeholder={tx("بحث باسم أو رابط الاتصال…", "Search connection…")} value={connSearch} onChange={(e) => setConnSearch(e.target.value)} />
                </div>
                <div className="field">
                  <select aria-label={tx("فلترة المزود", "Provider filter")} value={connProviderFilter} onChange={(e) => setConnProviderFilter(e.target.value)}>
                    <option value="all">{tx("كل المزودين", "All providers")}</option>
                    {CONNECTION_PROVIDERS.map((p) => <option key={p} value={p}>{providerLabel(p)}</option>)}
                  </select>
                </div>
                <div className="field">
                  <select aria-label={tx("فلترة الاتجاه", "Direction filter")} value={connDirectionFilter} onChange={(e) => setConnDirectionFilter(e.target.value)}>
                    <option value="all">{tx("كل الاتجاهات", "All directions")}</option>
                    {CONNECTION_DIRECTIONS.map((d) => <option key={d} value={d}>{directionLabel(d)}</option>)}
                  </select>
                </div>
                <span className="notify-count-badge"><Search size={13} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} />{filteredConnections.length}</span>
              </div>

              {loading ? (
                <div className="notify-skeleton"><div className="skeleton" /></div>
              ) : (
                <div className="notify-table-wrap">
                  <table className="notify-data-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>
                          <input
                            type="checkbox"
                            checked={filteredConnections.length > 0 && filteredConnections.every((c) => selectedConnIds.includes(c.id))}
                            onChange={() =>
                              setSelectedConnIds(
                                filteredConnections.every((c) => selectedConnIds.includes(c.id)) ? [] : filteredConnections.map((c) => c.id),
                              )
                            }
                            aria-label={tx("تحديد الكل", "Select all")}
                          />
                        </th>
                        <th>{tx("الاتصال", "Connection")}</th>
                        <th>{tx("النوع والاتجاه", "Type & Direction")}</th>
                        <th>{tx("الرابط والمصادقة", "URL & Auth")}</th>
                        <th>{tx("الحالة وآخر اختبار", "Status & Health")}</th>
                        <th style={{ width: 120 }}>{tx("إجراءات", "Actions")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredConnections.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <input
                              type="checkbox"
                              checked={selectedConnIds.includes(c.id)}
                              onChange={() =>
                                setSelectedConnIds((prev) => (prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id]))
                              }
                              aria-label={c.name}
                            />
                          </td>
                          <td>
                            <strong>{c.name}</strong>
                            {c.notes && <small className="cell-sub">{c.notes}</small>}
                          </td>
                          <td>
                            <span className="notify-tag">{providerLabel(c.provider)}</span>
                            <span className="notify-tag" style={{ marginInlineStart: 4 }}>{directionLabel(c.direction)}</span>
                          </td>
                          <td>
                            <code dir="ltr" style={{ fontSize: 11 }}>{c.base_url || "—"}</code>
                            <div><small className="cell-sub">{authTypeLabel(c.auth_type)} · {c.has_secret ? tx("سر محفوظ", "Secret saved") : tx("بدون سر", "No secret")}</small></div>
                          </td>
                          <td>
                            <span className={`notify-tag ${c.enabled ? "good" : ""}`}>{c.enabled ? tx("مفعّل", "Enabled") : tx("متوقف", "Disabled")}</span>
                            {c.last_test_message && (
                              <small className="cell-sub" style={{ display: "block", marginTop: 3 }}>
                                {c.last_test_message} · {fmtDate(c.last_tested_at)}
                              </small>
                            )}
                          </td>
                          <td>
                            <div className="notify-log-actions">
                              {c.base_url && (
                                <button type="button" className="btn btn-muted" disabled={testingConnId === c.id} title={tx("اختبار الاتصال", "Test connection")} aria-label={tx("اختبار الاتصال", "Test connection")} onClick={() => void testConnection(c)}>
                                  <Play size={14} />
                                </button>
                              )}
                              <button type="button" className="btn btn-muted" title={tx("تعديل", "Edit")} aria-label={tx("تعديل", "Edit")} onClick={() => beginConnection(c)}>
                                <Edit3 size={14} />
                              </button>
                              <button type="button" className="btn btn-danger" title={tx("حذف", "Delete")} aria-label={tx("حذف", "Delete")} onClick={() => void deleteConnection(c)}>
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {!filteredConnections.length && (
                        <tr><td colSpan={6} className="notify-empty"><strong>{tx("لا توجد اتصالات خارجية", "No external connections")}</strong></td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

        {/* 6. AUDIT & DOCS */}
        {tab === "audit" && (
          <div className="notify-panel-body" style={{ display: "grid", gap: 22 }}>
            {/* Audit Log Table */}
            <div>
              <div className="notify-panel-head" style={{ paddingInline: 0 }}>
                <h3>{tx("سجل تدقيق التكاملات", "Integration Audit Log")}</h3>
                <button type="button" className="btn btn-muted" title={tx("طباعة A4 بشعار المصنع", "Print A4")} onClick={() => void printAudit()}>
                  <Printer size={15} />
                  {selectedAuditIds.length ? `${tx("طباعة المحدد", "Print selected")} (${selectedAuditIds.length})` : tx("طباعة", "Print")}
                </button>
              </div>
              <div className="notify-toolbar" style={{ margin: "10px 0" }}>
                <div className="field" style={{ flex: "1 1 200px" }}>
                  <input type="search" placeholder={tx("بحث في سجل التدقيق…", "Search audit log…")} value={auditSearch} onChange={(e) => setAuditSearch(e.target.value)} />
                </div>
                <div className="field">
                  <select aria-label={tx("فلترة الإجراء", "Action filter")} value={auditActionFilter} onChange={(e) => setAuditActionFilter(e.target.value)}>
                    <option value="all">{tx("كل الإجراءات", "All actions")}</option>
                    {auditActions.map((act) => <option key={act} value={act}>{act}</option>)}
                  </select>
                </div>
                <span className="notify-count-badge">{filteredAudit.length}</span>
              </div>
              <div className="notify-table-wrap">
                <table className="notify-data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          checked={filteredAudit.length > 0 && filteredAudit.every((a) => selectedAuditIds.includes(a.id))}
                          onChange={() =>
                            setSelectedAuditIds(
                              filteredAudit.every((a) => selectedAuditIds.includes(a.id)) ? [] : filteredAudit.map((a) => a.id),
                            )
                          }
                          aria-label={tx("تحديد الكل", "Select all")}
                        />
                      </th>
                      <th>{tx("الإجراء", "Action")}</th>
                      <th>{tx("المورد", "Resource")}</th>
                      <th>{tx("المنفذ", "Actor")}</th>
                      <th>{tx("الوقت", "Time")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAudit.map((entry) => (
                      <tr key={entry.id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedAuditIds.includes(entry.id)}
                            onChange={() =>
                              setSelectedAuditIds((prev) => (prev.includes(entry.id) ? prev.filter((x) => x !== entry.id) : [...prev, entry.id]))
                            }
                            aria-label={entry.action}
                          />
                        </td>
                        <td><strong>{entry.action}</strong></td>
                        <td><code dir="ltr" style={{ fontSize: 11 }}>{entry.resource}</code></td>
                        <td>{entry.actor_id ?? "—"}</td>
                        <td><small className="cell-sub">{fmtDate(entry.created_at)}</small></td>
                      </tr>
                    ))}
                    {!filteredAudit.length && (
                      <tr><td colSpan={5} className="notify-empty"><strong>{tx("لا توجد أحداث تدقيق", "No audit events")}</strong></td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Interactive REST API Docs & cURL Builder */}
            {docs && (
              <div>
                <div className="notify-panel-head" style={{ paddingInline: 0 }}>
                  <h3>{tx("توثيق REST API v1 ومولد أوامر cURL", "REST API v1 Reference & cURL Builder")}</h3>
                  <button type="button" className="btn btn-muted" onClick={() => void downloadOpenApi()}>
                    <Download size={14} />
                    {tx("تحميل OpenAPI JSON", "Download OpenAPI JSON")}
                  </button>
                </div>
                <div className="notify-table-wrap" style={{ marginTop: 8 }}>
                  <table className="notify-data-table">
                    <thead>
                      <tr>
                        <th>{tx("المسار", "Endpoint")}</th>
                        <th>{tx("النطاق", "Scope")}</th>
                        <th>{tx("الوصف", "Description")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {docs.endpoints.map((ep) => (
                        <tr key={ep.path}>
                          <td><code dir="ltr">GET {docs.base_path}{ep.path}</code></td>
                          <td><span className="notify-tag">{scopeLabel(ep.scope)}</span></td>
                          <td><small className="cell-sub">{ep.description}</small></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="notify-toolbar" style={{ marginTop: 14 }}>
                  <div className="field">
                    <select aria-label={tx("اختر مساراً", "Pick endpoint")} value={curlEndpoint} onChange={(e) => setCurlEndpoint(e.target.value)}>
                      {docs.endpoints.map((ep) => <option key={ep.path} value={ep.path}>GET {docs.base_path}{ep.path}</option>)}
                    </select>
                  </div>
                  <button
                    type="button"
                    className="btn btn-muted"
                    onClick={() =>
                      void copyValue(
                        "curl-cmd",
                        `curl -H "Authorization: Bearer YOUR_MPBF_KEY" "${overview?.endpoints.rest_api.production || "https://v2.mpbf.net/api/integration/v1"}${curlEndpoint}?limit=25"`,
                      )
                    }
                  >
                    {copiedId === "curl-cmd" ? <Check size={14} /> : <Copy size={14} />}
                    {copiedId === "curl-cmd" ? tx("تم النسخ", "Copied") : tx("نسخ cURL", "Copy cURL")}
                  </button>
                </div>
                <code className="notify-code" style={{ marginTop: 8 }}>
                  {`curl -H "Authorization: Bearer YOUR_MPBF_KEY" \\\n  "${overview?.endpoints.rest_api.production || "https://v2.mpbf.net/api/integration/v1"}${curlEndpoint}?limit=25"`}
                </code>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
