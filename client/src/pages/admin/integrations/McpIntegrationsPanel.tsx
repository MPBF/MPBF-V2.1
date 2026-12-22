import { Check, Copy, Cpu, Edit3, Play, Plus, Printer, Search, Server, Trash2 } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { api } from "../../../lib/app-api";
import type { IntegrationMcpServer, McpToolSummary, McpTransport } from "../../../../../shared/notifications";
import { authTypeLabel, fmtDate, scopeLabel, tx, type IntegrationOverview } from "./integrations-helpers";
import { printA4FactoryTable } from "./print-table";

type Props = {
  overview: IntegrationOverview | null;
  servers: IntegrationMcpServer[];
  loading: boolean;
  onChanged: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
};

type ClientPreset = "claude" | "cursor" | "chatgpt" | "generic";

export default function McpIntegrationsPanel({ overview, servers, loading, onChanged, onError, onNotice }: Props) {
  const [clientPreset, setClientPreset] = useState<ClientPreset>("claude");
  const [envChoice, setEnvChoice] = useState<"production" | "development">("production");
  const [copiedId, setCopiedId] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<IntegrationMcpServer | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [form, setForm] = useState<{
    name: string;
    transport: McpTransport;
    server_url: string;
    auth_type: "none" | "bearer" | "api_key_header";
    auth_header_name: string;
    enabled: boolean;
    notes: string;
    secret: string;
  }>({
    name: "",
    transport: "streamable_http",
    server_url: "",
    auth_type: "bearer",
    auth_header_name: "X-API-Key",
    enabled: true,
    notes: "",
    secret: "",
  });

  const mcpUrl = useMemo(() => {
    const ep = overview?.endpoints.mcp_server;
    if (!ep) return "https://v2.mpbf.net/api/mcp";
    return envChoice === "development" && ep.development ? ep.development : ep.production;
  }, [overview, envChoice]);

  const configSnippet = useMemo(() => {
    if (clientPreset === "chatgpt") {
      return JSON.stringify(
        {
          name: "MPBF Factory ERP",
          url: mcpUrl,
          authentication: "Bearer Token",
          header: "Authorization: Bearer mpbf_YOUR_API_KEY",
          required_scope: "mcp:access + domain read scopes",
        },
        null,
        2,
      );
    }
    return JSON.stringify(
      {
        mcpServers: {
          "mpbf-factory-erp": {
            type: "streamable-http",
            url: mcpUrl,
            headers: {
              Authorization: "Bearer mpbf_YOUR_API_KEY",
            },
          },
        },
      },
      null,
      2,
    );
  }, [clientPreset, mcpUrl]);

  const copyText = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId(""), 1600);
    } catch {
      onError(tx("تعذر النسخ تلقائياً.", "Clipboard unavailable."));
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((s) => {
      if (statusFilter === "enabled" && !s.enabled) return false;
      if (statusFilter === "disabled" && s.enabled) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.server_url.toLowerCase().includes(q) ||
        (s.notes || "").toLowerCase().includes(q)
      );
    });
  }, [servers, search, statusFilter]);

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const allChecked = filtered.length > 0 && filtered.every((r) => selectedIds.includes(r.id));
  const toggleAll = () => setSelectedIds(allChecked ? [] : filtered.map((r) => r.id));

  const openForm = (row?: IntegrationMcpServer) => {
    setEditing(row || null);
    setForm(
      row
        ? {
            name: row.name,
            transport: row.transport,
            server_url: row.server_url,
            auth_type: row.auth_type,
            auth_header_name: row.auth_header_name || "X-API-Key",
            enabled: row.enabled,
            notes: row.notes || "",
            secret: "",
          }
        : {
            name: "",
            transport: "streamable_http",
            server_url: "",
            auth_type: "bearer",
            auth_header_name: "X-API-Key",
            enabled: true,
            notes: "",
            secret: "",
          },
    );
    setFormOpen(true);
  };

  const saveServer = async (event: FormEvent) => {
    event.preventDefault();
    onError("");
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        transport: form.transport,
        server_url: form.server_url.trim(),
        auth_type: form.auth_type,
        auth_header_name: form.auth_type === "api_key_header" ? form.auth_header_name.trim() || "X-API-Key" : null,
        enabled: form.enabled,
        notes: form.notes.trim() || null,
      };
      if (form.secret) payload.secret = form.secret;
      await api(editing ? `/integrations/mcp-servers/${editing.id}` : "/integrations/mcp-servers", {
        method: editing ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      setFormOpen(false);
      setEditing(null);
      onNotice(tx("تم حفظ خادم MCP الخارجي.", "External MCP server saved."));
      await onChanged();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const testServer = async (row: IntegrationMcpServer) => {
    setTestingId(row.id);
    onError("");
    try {
      const res = await api(`/integrations/mcp-servers/${row.id}/test`, { method: "POST", body: "{}" });
      if (res.ok) {
        onNotice(
          tx(
            `نجح الاتصال بـ ${row.name} — تم اكتشاف ${res.tools?.length ?? 0} أداة (${res.latency_ms}ms).`,
            `Connected to ${row.name} — discovered ${res.tools?.length ?? 0} tools (${res.latency_ms}ms).`,
          ),
        );
      } else {
        onError(tx(`فشل اختبار ${row.name}: ${res.message}`, `Test failed for ${row.name}: ${res.message}`));
      }
      await onChanged();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setTestingId("");
    }
  };

  const deleteServer = async (row: IntegrationMcpServer) => {
    if (!window.confirm(tx(`حذف خادم MCP "${row.name}"؟`, `Delete MCP server "${row.name}"?`))) return;
    try {
      await api(`/integrations/mcp-servers/${row.id}`, { method: "DELETE" });
      onNotice(tx("تم حذف خادم MCP.", "MCP server deleted."));
      await onChanged();
    } catch (e) {
      onError((e as Error).message);
    }
  };

  const printSelected = async () => {
    const rows = (selectedIds.length ? filtered.filter((r) => selectedIds.includes(r.id)) : filtered).map((r) => [
      r.name,
      r.transport === "sse" ? "SSE" : "Streamable HTTP",
      r.server_url,
      authTypeLabel(r.auth_type),
      r.enabled ? tx("مفعّل", "Enabled") : tx("متوقف", "Disabled"),
      String(r.cached_tools?.length ?? 0),
      r.last_test_status || "—",
    ]);
    await printA4FactoryTable({
      title: tx("خوادم MCP الخارجية", "External MCP Servers"),
      subtitle: tx("سجل أدوات وخوادم Model Context Protocol", "Connected MCP tools & servers"),
      headers: [
        tx("الاسم", "Name"),
        tx("النقل", "Transport"),
        tx("الرابط", "URL"),
        tx("المصادقة", "Auth"),
        tx("الحالة", "Status"),
        tx("الأدوات", "Tools"),
        tx("آخر فحص", "Last test"),
      ],
      rows,
    });
  };

  const builtinTools: McpToolSummary[] = overview?.mcp_tools || [];

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Part 1: Built-in Inbound MCP Server */}
      <div className="integration-record">
        <div className="integration-record-head">
          <div>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <Server size={16} />
              {tx("خادم MCP المدمج للنظام (Inbound MCP Server)", "Built-in MPBF MCP Server (Inbound)")}
            </strong>
            <small className="cell-sub" style={{ display: "block", marginTop: 3 }}>
              {tx(
                "اربط ChatGPT أو Claude أو Cursor أو أي أداة ذكية مباشرةً بنظام المصنع عبر مفتاح API يحمل نطاق mcp:access.",
                "Connect ChatGPT, Claude, Cursor, or any MCP client using an API key with the mcp:access scope.",
              )}
            </small>
          </div>
          <span className="notify-tag good">Streamable HTTP</span>
        </div>

        <div className="notify-toolbar">
          <div className="field">
            <select
              aria-label={tx("البيئة", "Environment")}
              value={envChoice}
              onChange={(e) => setEnvChoice(e.target.value as "production" | "development")}
            >
              <option value="production">{tx("الإنتاج (Production)", "Production")}</option>
              {overview?.endpoints.mcp_server.development && (
                <option value="development">{tx("التطوير (Development)", "Development")}</option>
              )}
            </select>
          </div>
          <code dir="ltr" style={{ flex: 1, padding: "8px 10px", background: "#edf4ef", border: "1px solid var(--np-line)", fontSize: 12 }}>
            {mcpUrl}
          </code>
          <button
            type="button"
            className="btn btn-muted"
            title={tx("نسخ رابط خادم MCP", "Copy MCP server URL")}
            aria-label={tx("نسخ رابط خادم MCP", "Copy MCP server URL")}
            onClick={() => void copyText("mcp-url", mcpUrl)}
          >
            {copiedId === "mcp-url" ? <Check size={15} /> : <Copy size={15} />}
          </button>
        </div>

        <div className="notify-toolbar" style={{ marginTop: 4 }}>
          <div className="field">
            <select
              aria-label={tx("قالب العميل", "Client preset")}
              value={clientPreset}
              onChange={(e) => setClientPreset(e.target.value as ClientPreset)}
            >
              <option value="claude">Claude Desktop / Claude Code</option>
              <option value="cursor">Cursor / Windsurf</option>
              <option value="chatgpt">ChatGPT Connector</option>
              <option value="generic">{tx("عميل MCP عام", "Generic MCP Client")}</option>
            </select>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            title={tx("نسخ إعداد JSON", "Copy JSON config")}
            onClick={() => void copyText("mcp-cfg", configSnippet)}
          >
            {copiedId === "mcp-cfg" ? <Check size={15} /> : <Copy size={15} />}
            {copiedId === "mcp-cfg" ? tx("تم النسخ", "Copied") : tx("نسخ الإعداد", "Copy config")}
          </button>
        </div>
        <code className="notify-code">{configSnippet}</code>

        <details style={{ marginTop: 4 }}>
          <summary style={{ cursor: "pointer", fontWeight: 700, fontSize: 13 }}>
            {tx(`الأدوات المتاحة في خادم MCP (${builtinTools.length})`, `Available Built-in MCP Tools (${builtinTools.length})`)}
          </summary>
          <div className="notify-table-wrap" style={{ marginTop: 8 }}>
            <table className="notify-data-table">
              <thead>
                <tr>
                  <th>{tx("الأداة", "Tool")}</th>
                  <th>{tx("النطاق المطلوب", "Required Scope")}</th>
                  <th>{tx("الوصف", "Description")}</th>
                </tr>
              </thead>
              <tbody>
                {builtinTools.map((tool) => (
                  <tr key={tool.name}>
                    <td><code dir="ltr">{tool.name}</code></td>
                    <td><span className="notify-tag">{scopeLabel(tool.scope || "mcp:access")}</span></td>
                    <td><small className="cell-sub">{tool.description}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>

      {/* Part 2: Outbound External MCP Servers */}
      <div>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <Cpu size={16} />
              {tx("الربط مع أدوات MCP خارجية (Outbound MCP Clients)", "External MCP Servers (Outbound)")}
            </h3>
            <small className="cell-sub" style={{ display: "block", marginTop: 2 }}>
              {tx("أضف خادم MCP خارجي واختبره لاكتشاف أدواته تلقائياً.", "Register external MCP servers and run live tool discovery.")}
            </small>
          </div>
          <div className="notify-toolbar">
            <button type="button" className="btn btn-primary" onClick={() => openForm()}>
              <Plus size={15} />
              {tx("إضافة خادم MCP", "Add MCP server")}
            </button>
            <button
              type="button"
              className="btn btn-muted"
              title={tx("طباعة A4 بشعار المصنع", "Print A4 with factory header")}
              onClick={() => void printSelected()}
            >
              <Printer size={15} />
              {selectedIds.length ? `${tx("طباعة المحدد", "Print selected")} (${selectedIds.length})` : tx("طباعة", "Print")}
            </button>
          </div>
        </div>

        {formOpen && (
          <form className="integration-form" onSubmit={saveServer} style={{ padding: "14px 0", borderBottom: "1px solid var(--line)" }}>
            <div className="field">
              <label htmlFor="mcp-name">{tx("اسم الأداة / الخادم", "Server name")}</label>
              <input id="mcp-name" required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="mcp-transport">{tx("بروتوكول النقل", "Transport")}</label>
              <select id="mcp-transport" value={form.transport} onChange={(e) => setForm({ ...form, transport: e.target.value as McpTransport })}>
                <option value="streamable_http">Streamable HTTP</option>
                <option value="sse">SSE (Server-Sent Events)</option>
              </select>
            </div>
            <div className="field wide">
              <label htmlFor="mcp-url">{tx("رابط خادم MCP (HTTPS)", "MCP Server URL (HTTPS)")}</label>
              <input id="mcp-url" type="url" required placeholder="https://example.com/mcp" value={form.server_url} onChange={(e) => setForm({ ...form, server_url: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="mcp-auth">{tx("نوع المصادقة", "Auth type")}</label>
              <select id="mcp-auth" value={form.auth_type} onChange={(e) => setForm({ ...form, auth_type: e.target.value as "none" | "bearer" | "api_key_header" })}>
                <option value="bearer">Bearer Token</option>
                <option value="api_key_header">{tx("ترويسة مفتاح API", "API Key Header")}</option>
                <option value="none">{tx("بدون مصادقة", "None")}</option>
              </select>
            </div>
            {form.auth_type === "api_key_header" && (
              <div className="field">
                <label htmlFor="mcp-header">{tx("اسم الترويسة", "Header name")}</label>
                <input id="mcp-header" value={form.auth_header_name} onChange={(e) => setForm({ ...form, auth_header_name: e.target.value })} />
              </div>
            )}
            {form.auth_type !== "none" && (
              <div className="field">
                <label htmlFor="mcp-secret">
                  {editing?.has_secret ? tx("رمز جديد (فارغ للاحتفاظ بالحالي)", "New token (blank keeps current)") : tx("رمز الوصول (مشفر)", "Access token (encrypted)")}
                </label>
                <input id="mcp-secret" type="password" autoComplete="new-password" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} />
              </div>
            )}
            <div className="field">
              <label htmlFor="mcp-notes">{tx("ملاحظة مختصرة", "Short note")}</label>
              <input id="mcp-notes" maxLength={300} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </div>
            <div className="field">
              <label className="check-row">
                <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
                {tx("مفعّل", "Enabled")}
              </label>
            </div>
            <div className="wide" style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-primary" disabled={saving}>{saving ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ", "Save")}</button>
              <button type="button" className="btn btn-muted" onClick={() => setFormOpen(false)}>{tx("إلغاء", "Cancel")}</button>
            </div>
          </form>
        )}

        <div className="notify-toolbar" style={{ margin: "12px 0" }}>
          <div className="field" style={{ flex: "1 1 220px", position: "relative" }}>
            <input
              type="search"
              placeholder={tx("بحث باسم أو رابط خادم MCP…", "Search MCP server name or URL…")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="field">
            <select aria-label={tx("فلترة الحالة", "Status filter")} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "all" | "enabled" | "disabled")}>
              <option value="all">{tx("كل الحالات", "All statuses")}</option>
              <option value="enabled">{tx("مفعّل فقط", "Enabled only")}</option>
              <option value="disabled">{tx("متوقف فقط", "Disabled only")}</option>
            </select>
          </div>
          <span className="notify-count-badge">
            <Search size={13} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} />
            {filtered.length}
          </span>
        </div>

        {loading ? (
          <div className="notify-skeleton"><div className="skeleton" /></div>
        ) : (
          <div className="notify-table-wrap">
            <table className="notify-data-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}><input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label={tx("تحديد الكل", "Select all")} /></th>
                  <th>{tx("الخادم", "Server")}</th>
                  <th>{tx("الرابط والنقل", "Endpoint & Transport")}</th>
                  <th>{tx("الأدوات المكتشفة", "Discovered Tools")}</th>
                  <th>{tx("الحالة", "Status")}</th>
                  <th style={{ width: 120 }}>{tx("إجراءات", "Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((srv) => (
                  <tr key={srv.id}>
                    <td><input type="checkbox" checked={selectedIds.includes(srv.id)} onChange={() => toggleSelect(srv.id)} aria-label={srv.name} /></td>
                    <td>
                      <strong>{srv.name}</strong>
                      {srv.notes && <small className="cell-sub">{srv.notes}</small>}
                    </td>
                    <td>
                      <code dir="ltr" style={{ fontSize: 11 }}>{srv.server_url}</code>
                      <div><small className="cell-sub">{srv.transport === "sse" ? "SSE" : "Streamable HTTP"} · {authTypeLabel(srv.auth_type)}</small></div>
                    </td>
                    <td>
                      <span className="notify-tag">{srv.cached_tools?.length ?? 0} {tx("أداة", "tools")}</span>
                      {srv.last_test_message && <small className="cell-sub" style={{ display: "block", marginTop: 3 }}>{srv.last_test_message}</small>}
                    </td>
                    <td>
                      <span className={`notify-tag ${srv.enabled ? "good" : ""}`}>{srv.enabled ? tx("مفعّل", "Enabled") : tx("متوقف", "Disabled")}</span>
                      {srv.last_tested_at && <small className="cell-sub" style={{ display: "block", marginTop: 3 }}>{fmtDate(srv.last_tested_at)}</small>}
                    </td>
                    <td>
                      <div className="notify-log-actions">
                        <button
                          type="button"
                          className="btn btn-muted"
                          disabled={testingId === srv.id}
                          title={tx("اختبار واكتشاف الأدوات", "Test & discover tools")}
                          aria-label={tx("اختبار واكتشاف الأدوات", "Test & discover tools")}
                          onClick={() => void testServer(srv)}
                        >
                          <Play size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-muted"
                          title={tx("تعديل", "Edit")}
                          aria-label={tx("تعديل", "Edit")}
                          onClick={() => openForm(srv)}
                        >
                          <Edit3 size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger"
                          title={tx("حذف", "Delete")}
                          aria-label={tx("حذف", "Delete")}
                          onClick={() => void deleteServer(srv)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!filtered.length && (
                  <tr>
                    <td colSpan={6} className="notify-empty">
                      <strong>{tx("لا توجد خوادم MCP خارجية", "No external MCP servers")}</strong>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
