import { Activity, Check, Copy, KeyRound, Link2, Plus, RefreshCw, ShieldAlert, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import i18n from "../../i18n";
import { api } from "../../lib/app-api";

import type { ApiIntegrationKey, ExternalIntegration, IntegrationAudit, IntegrationScope } from "../../../../shared/notifications";
import "../notifications.css";

type Props = { user: { permissions?: string[] }; refreshToken?: number };
type EndpointDoc = { path: string; scope: string; description: string };
const tx = (ar: string, en: string) => i18n.language === "en" ? en : ar;
const hasAdmin = (user: Props["user"]) => user.permissions?.includes("admin");
const fmt = (value: string | null | undefined) => value ? new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", { dateStyle: "medium", timeStyle: "short", calendar: "gregory", timeZone: "Asia/Riyadh" }).format(new Date(value)) : "—";
const scopeLabel = (scope: string) => ({ "users:read": tx("قراءة المستخدمين", "Read users"), "orders:read": tx("قراءة الطلبات", "Read orders"), "production:read": tx("قراءة الإنتاج", "Read production") }[scope] || scope);

export default function ApiIntegrationsAdmin({ user, refreshToken = 0 }: Props) {
  const [tab, setTab] = useState("keys");
  const [keys, setKeys] = useState<ApiIntegrationKey[]>([]);
  const [scopes, setScopes] = useState<IntegrationScope[]>([]);
  const [connections, setConnections] = useState<ExternalIntegration[]>([]);
  const [audit, setAudit] = useState<IntegrationAudit[]>([]);
  const [docs, setDocs] = useState<{ base_path: string; endpoints: EndpointDoc[]; rate_limit: number } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const [keyFormOpen, setKeyFormOpen] = useState(false);
  const [keyForm, setKeyForm] = useState({ name: "", scopes: [] as IntegrationScope[], expires_at: "" });
  const [connectionEdit, setConnectionEdit] = useState<ExternalIntegration | null>(null);
  const [connectionForm, setConnectionForm] = useState({ name: "", provider: "generic", base_url: "", enabled: false, secret: "" });
  const [connectionFormOpen, setConnectionFormOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const admin = hasAdmin(user);
  const load = useCallback(async () => {
    if (!admin) return;
    setLoading(true); setError("");
    const results = await Promise.allSettled([
      api("/integrations/keys"), api("/integrations/connections"),
      api("/integrations/audit?limit=30"), api("/integrations/docs"),
    ]);
    if (results[0].status === "fulfilled") { setKeys(results[0].value.rows || []); setScopes(results[0].value.scopes || []); }
    else setError((results[0].reason as Error).message);
    if (results[1].status === "fulfilled") setConnections(results[1].value.rows || []);
    else setError((results[1].reason as Error).message);
    if (results[2].status === "fulfilled") setAudit(results[2].value.rows || []);
    else setError((results[2].reason as Error).message);
    if (results[3].status === "fulfilled") setDocs(results[3].value);
    else setError((results[3].reason as Error).message);
    setLoading(false);
  }, [admin]);
  useEffect(() => { void load(); }, [load, refreshToken]);
  if (!admin) return <div className="error" role="alert">{tx("هذه الصفحة متاحة لمدير النظام فقط.", "This page is restricted to administrators.")}</div>;

  const createKey = async (event: FormEvent) => {
    event.preventDefault(); setError(""); setNotice("");
    const expiry = new Date(keyForm.expires_at);
    const days = (expiry.getTime() - Date.now()) / 86400000;
    if (!keyForm.scopes.length) { setError(tx("اختر نطاقاً واحداً على الأقل.", "Select at least one scope.")); return; }
    if (!Number.isFinite(expiry.getTime()) || days <= 0 || days > 365) { setError(tx("يجب أن يكون الانتهاء مستقبلياً وخلال 365 يوماً.", "Expiry must be in the future and within 365 days.")); return; }
    setSaving(true);
    try {
      const result = await api("/integrations/keys", { method: "POST", body: JSON.stringify({ name: keyForm.name.trim(), scopes: keyForm.scopes, expires_at: expiry.toISOString() }) });
      setToken(result.token || ""); setKeyFormOpen(false); setKeyForm({ name: "", scopes: [], expires_at: "" }); setNotice(tx("تم إنشاء المفتاح. انسخه الآن؛ لن يظهر مرة أخرى.", "Key created. Copy it now; it will not be shown again.")); await load();
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  const revokeKey = async (key: ApiIntegrationKey) => {
    if (!window.confirm(tx(`إلغاء المفتاح ${key.name}؟ لن يمكن التراجع عن ذلك.`, `Revoke ${key.name}? This cannot be undone.`))) return;
    setError("");
    try { await api(`/integrations/keys/${key.id}/revoke`, { method: "POST", body: "{}" }); setNotice(tx("تم إلغاء المفتاح.", "Key revoked.")); await load(); }
    catch (e) { setError((e as Error).message); }
  };
  const beginConnection = (row?: ExternalIntegration) => {
    setConnectionEdit(row || null);
    setConnectionForm(row ? { name: row.name, provider: row.provider, base_url: row.base_url || "", enabled: row.enabled, secret: "" } : { name: "", provider: "generic", base_url: "", enabled: false, secret: "" });
    setConnectionFormOpen(true);
  };
  const saveConnection = async (event: FormEvent) => {
    event.preventDefault(); setError(""); setSaving(true);
    let urlProtocol = "";
    try { if (connectionForm.base_url) urlProtocol = new URL(connectionForm.base_url).protocol; } catch { /* Invalid URL is rejected below. */ }
    if (connectionForm.base_url && urlProtocol !== "https:") {
      setError(tx("يجب أن يبدأ عنوان الاتصال بـ HTTPS.", "Connection URL must use HTTPS."));
      setSaving(false);
      return;
    }
    const body: Record<string, unknown> = { name: connectionForm.name.trim(), provider: connectionForm.provider, base_url: connectionForm.base_url.trim() || undefined, enabled: connectionForm.enabled };
    if (connectionForm.secret) body.secret = connectionForm.secret;
    try {
      const row = connectionEdit;
      await api(row ? `/integrations/connections/${row.id}` : "/integrations/connections", { method: row ? "PUT" : "POST", body: JSON.stringify(body) });
      setConnectionFormOpen(false); setConnectionForm({ name: "", provider: "generic", base_url: "", enabled: false, secret: "" }); setNotice(tx("تم حفظ إعداد الاتصال.", "Connection configuration saved.")); await load();
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  const deleteConnection = async (row: ExternalIntegration) => {
    if (!window.confirm(tx(`حذف إعداد الاتصال ${row.name}؟`, `Delete connection configuration ${row.name}?`))) return;
    try { await api(`/integrations/connections/${row.id}`, { method: "DELETE" }); setNotice(tx("تم حذف إعداد الاتصال.", "Connection configuration deleted.")); await load(); }
    catch (e) { setError((e as Error).message); }
  };
  const copyToken = async () => {
    try { await navigator.clipboard.writeText(token); setCopied(true); setTimeout(() => setCopied(false), 1800); }
    catch { setError(tx("تعذر النسخ تلقائياً. حدد المفتاح وانسخه يدوياً.", "Clipboard unavailable. Select and copy the key manually.")); }
  };
  const tabs = [["keys", tx("مفاتيح API", "API keys"), KeyRound], ["connections", tx("الاتصالات الخارجية", "External connections"), Link2], ["audit", tx("سجل التدقيق", "Audit log"), Activity], ["docs", tx("التوثيق", "Documentation"), ShieldAlert]] as const;
  const scopeOptions = scopes.length ? scopes : ["users:read", "orders:read", "production:read"] as IntegrationScope[];

  return <div className="integrations-page">
    <header className="notify-hero"><div><div className="eyebrow">{tx("إدارة وصول الأنظمة الخارجية", "EXTERNAL SYSTEM ACCESS")}</div><h2>{tx("مفاتيح الربط API", "API integrations")}</h2><p>{tx("نطاقات قراءة مخصصة، انتهاء مضبوط، وسجل تغييرات. الأسرار لا تعود قابلة للقراءة بعد حفظها.", "Scoped read-only access, controlled expiry, and an audit trail. Secrets cannot be read back after saving.")}</p></div><div className="notify-hero-mark" aria-hidden="true"><KeyRound size={29} /></div></header>
    {error && <div className="error" role="alert">{error}<button className="btn btn-plain" onClick={() => void load()}>{tx("إعادة المحاولة", "Retry")}</button></div>}
    {notice && <div className="success" role="status"><Check size={16} />{notice}</div>}
    <div className="notify-note warning"><strong>{tx("حدود الوصول", "Access boundaries")}: </strong>{tx("المفاتيح للقراءة فقط في users, orders, production. لا تمنح دخولاً لجلسات النظام. الاتصالات العامة مجرد إعدادات لمهايئات مستقبلية ولا تنفذ مزامنة أو اختبار شبكة.", "Keys can only read users, orders, and production. They never grant application-session access. Generic connections are future-adapter configuration only; there is no sync or network test.")}</div>
    <div className="notify-tabs" role="tablist" aria-label={tx("إدارة التكاملات", "Integration administration")}>{tabs.map(([id, label, Icon]) => <button key={id} type="button" role="tab" id={`integration-tab-${id}`} aria-controls={`integration-panel-${id}`} aria-selected={tab === id} onClick={() => setTab(id)}><Icon size={16} />{label}</button>)}</div>
    <section className="notify-panel" id={`integration-panel-${tab}`} role="tabpanel" aria-labelledby={`integration-tab-${tab}`}>
      {tab === "keys" && <><div className="notify-panel-head"><h3>{tx("مفاتيح الوصول", "Access keys")}</h3><button className="btn btn-primary" onClick={() => { setKeyFormOpen((v) => !v); setToken(""); }}><Plus size={16} />{tx("إنشاء مفتاح", "Create key")}</button></div><div className="notify-panel-body">
        {token && <div className="integration-token"><strong>{tx("نسخة واحدة فقط", "Shown once only")}</strong><p>{tx("انسخ المفتاح الآن. يبقى في ذاكرة الصفحة مؤقتاً فقط ولا يُحفظ في عنوان أو تخزين محلي.", "Copy the key now. It remains in page memory only and is never placed in a URL or local storage.")}</p><code>{token}</code><button className="btn btn-muted" onClick={() => void copyToken()}><Copy size={15} />{copied ? tx("تم النسخ", "Copied") : tx("نسخ المفتاح", "Copy key")}</button>{copied && <span role="status">{tx("تم نسخ المفتاح. احفظه في مخزن أسرار معتمد قبل إغلاق هذه الرسالة.", "Key copied. Store it in an approved secrets manager before dismissing this notice.")}</span>}<button className="btn btn-plain" aria-label={tx("إخفاء المفتاح ومسح النسخة المؤقتة", "Dismiss and clear temporary key copy")} onClick={() => { setToken(""); setCopied(false); setNotice(tx("تم إخفاء نسخة المفتاح ومسحها من الذاكرة المؤقتة لهذه الصفحة.", "The one-time key copy was dismissed and cleared from this page's memory.")); }}>{tx("مسح المفتاح وإغلاق الرسالة", "Clear key and dismiss")}</button></div>}
        {keyFormOpen && <form className="integration-form" onSubmit={createKey} style={{ padding: "16px 0", borderBottom: "1px solid var(--line)" }}>
          <div className="field"><label htmlFor="api-key-name">{tx("اسم التكامل", "Integration name")}</label><input id="api-key-name" required maxLength={100} value={keyForm.name} onChange={(e) => setKeyForm({ ...keyForm, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="api-key-expiry">{tx("تاريخ الانتهاء", "Expiry date")}</label><input id="api-key-expiry" required type="datetime-local" value={keyForm.expires_at} onChange={(e) => setKeyForm({ ...keyForm, expires_at: e.target.value })} /></div>
          <fieldset className="field wide" style={{ border: 0, padding: 0, margin: 0 }}><legend>{tx("النطاقات (قراءة فقط)", "Scopes (read only)")}</legend><div className="integration-scope-list">{scopeOptions.map((scope) => <label className="check-row" key={scope}><input type="checkbox" checked={keyForm.scopes.includes(scope)} onChange={(e) => setKeyForm((form) => ({ ...form, scopes: e.target.checked ? [...form.scopes, scope] : form.scopes.filter((s) => s !== scope) }))} />{scopeLabel(scope)}</label>)}</div></fieldset>
          <div className="wide"><button className="btn btn-primary" disabled={saving}>{saving ? tx("جارٍ الإنشاء…", "Creating…") : tx("إنشاء وعرض المفتاح مرة واحدة", "Create one-time key")}</button><button className="btn btn-muted" type="button" onClick={() => setKeyFormOpen(false)}>{tx("إلغاء", "Cancel")}</button></div>
        </form>}
        {loading ? <div className="notify-skeleton"><div className="skeleton" /><div className="skeleton" /></div> : <div className="integration-layout" style={{ marginTop: 14 }}>{keys.map((key) => <article className="integration-record" key={key.id}><div className="integration-record-head"><div><strong>{key.name}</strong><div className="integration-meta"><code dir="ltr">{key.prefix}••••</code><span>{tx("أنشئ", "Created")} {fmt(key.created_at)}</span></div></div>{key.revoked_at ? <span className="notify-tag bad">{tx("ملغى", "Revoked")}</span> : <span className="notify-tag good">{tx("نشط", "Active")}</span>}</div><div className="integration-meta">{key.scopes.map((scope) => <span className="notify-tag" key={scope}>{scopeLabel(scope)}</span>)}</div><div className="integration-meta"><span>{tx("ينتهي", "Expires")}: {fmt(key.expires_at)}</span><span>{tx("آخر استخدام", "Last used")}: {fmt(key.last_used_at)}</span></div>{!key.revoked_at && <button className="btn btn-danger" onClick={() => void revokeKey(key)}><X size={15} />{tx("إلغاء المفتاح", "Revoke key")}</button>}</article>)}{!keys.length && <div className="notify-empty"><strong>{tx("لا توجد مفاتيح", "No API keys")}</strong>{tx("أنشئ مفتاحاً بنطاقات قراءة محددة وانتهاء واضح.", "Create a key with explicit read scopes and expiry.")}</div>}</div>}
      </div></>}
      {tab === "connections" && <><div className="notify-panel-head"><h3>{tx("إعدادات الاتصالات", "Connection definitions")}</h3><button className="btn btn-primary" onClick={() => beginConnection()}><Plus size={16} />{tx("إضافة اتصال", "Add connection")}</button></div><div className="notify-panel-body">
        <div className="notify-note">{tx("WhatsApp الفعلي يُدار من اتصال المنصة في مركز الإشعارات؛ لا تُدخل رمزاً مكرراً هنا. حقل السر مشفر ولا يُعرض بعد الحفظ.", "The live WhatsApp authorization is managed in Notifications; no duplicate token is needed here. Secrets are encrypted and never displayed after save.")}</div>
        {connectionFormOpen && <form className="integration-form" onSubmit={saveConnection} style={{ padding: "18px 0", borderBottom: "1px solid var(--line)" }}>
          <div className="field"><label htmlFor="connection-name">{tx("اسم الاتصال", "Connection name")}</label><input id="connection-name" required value={connectionForm.name} onChange={(e) => setConnectionForm({ ...connectionForm, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="connection-provider">{tx("المزود", "Provider")}</label><select id="connection-provider" value={connectionForm.provider} onChange={(e) => setConnectionForm({ ...connectionForm, provider: e.target.value })}><option value="generic">Generic</option><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="other">Other</option></select></div>
          <div className="field wide"><label htmlFor="connection-url">{tx("عنوان HTTPS الأساسي (اختياري)", "HTTPS base URL (optional)")}</label><input id="connection-url" type="url" placeholder="https://" value={connectionForm.base_url} onChange={(e) => setConnectionForm({ ...connectionForm, base_url: e.target.value })} /></div>
          <div className="field"><label htmlFor="connection-secret">{connectionEdit?.has_secret ? tx("سر جديد (اتركه فارغاً للاحتفاظ بالحالي)", "New secret (blank preserves current)") : tx("سر الاتصال (اختياري)", "Connection secret (optional)")}</label><input id="connection-secret" type="password" autoComplete="new-password" value={connectionForm.secret} onChange={(e) => setConnectionForm({ ...connectionForm, secret: e.target.value })} /></div>
          <div className="field"><label className="check-row"><input type="checkbox" checked={connectionForm.enabled} onChange={(e) => setConnectionForm({ ...connectionForm, enabled: e.target.checked })} />{tx("مفعّل", "Enabled")}</label><small className="cell-sub">{tx("التفعيل لا يشغّل مزامنة أو طلب شبكة.", "Enabling does not trigger sync or network requests.")}</small></div>
          <div className="wide"><button className="btn btn-primary" disabled={saving}>{saving ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ الاتصال", "Save connection")}</button><button type="button" className="btn btn-muted" onClick={() => setConnectionFormOpen(false)}>{tx("إلغاء", "Cancel")}</button></div>
        </form>}
        {loading ? <div className="notify-skeleton"><div className="skeleton" /></div> : <div className="integration-layout" style={{ marginTop: 14 }}>{connections.map((c) => <article className="integration-record" key={c.id}><div className="integration-record-head"><strong>{c.name}</strong><span className={`notify-tag ${c.enabled ? "good" : ""}`}>{c.enabled ? tx("مفعّل", "Enabled") : tx("متوقف", "Disabled")}</span></div><div className="integration-meta"><span>{c.provider}</span><span dir="ltr">{c.base_url || tx("لا يوجد عنوان", "No base URL")}</span><span>{c.has_secret ? tx("سر محفوظ", "Secret stored") : tx("لا يوجد سر", "No secret")}</span></div><div className="notify-toolbar"><button className="btn btn-muted" onClick={() => beginConnection(c)}>{tx("تعديل", "Edit")}</button><button className="btn btn-danger" onClick={() => void deleteConnection(c)}><Trash2 size={15} />{tx("حذف", "Delete")}</button></div></article>)}{!connections.length && <div className="notify-empty"><strong>{tx("لا توجد اتصالات معرفة", "No connection definitions")}</strong>{tx("الإعدادات العامة لا تتصل تلقائياً بأي خدمة خارجية.", "Generic definitions never connect to an external service automatically.")}</div>}</div>}
      </div></>}
      {tab === "audit" && <><div className="notify-panel-head"><h3>{tx("سجل عمليات التكامل", "Integration activity")}</h3><button className="btn btn-muted" onClick={() => void load()}><RefreshCw size={15} />{tx("تحديث", "Refresh")}</button></div><div className="notify-log-list">{loading ? <div className="notify-skeleton"><div className="skeleton" /></div> : audit.map((entry) => <div className="notify-log-row" key={entry.id}><strong>{entry.action}</strong><span>{entry.resource}</span><span>{tx("المستخدم", "Actor")}: {entry.actor_id ?? "—"}</span><small>{fmt(entry.created_at)}</small></div>)}{!loading && !audit.length && <div className="notify-empty"><strong>{tx("لا توجد أحداث تدقيق", "No audit events")}</strong>{tx("تظهر هنا بيانات وصفية فقط، دون عرض الأسرار.", "Metadata only is shown here; secrets are never exposed.")}</div>}</div></>}
      {tab === "docs" && <><div className="notify-panel-head"><h3>{tx("واجهة التكامل للقراءة فقط", "Read-only integration API")}</h3></div><div className="notify-panel-body">{docs ? <><div className="integration-meta" style={{ marginBottom: 10 }}><strong>{tx("المسار الأساسي", "Base path")}:</strong><code dir="ltr">{docs.base_path}</code><span>{tx("الحد", "Rate limit")}: {docs.rate_limit} {tx("طلباً/دقيقة", "requests/minute")}</span></div><div className="notify-note">{tx("النطاقات المتاحة لا تسمح بالكتابة أو تجاوز تسجيل الدخول المعتاد.", "Scopes permit no writes and never bypass normal session authentication.")}</div><div style={{ marginTop: 16 }}>{docs.endpoints.map((endpoint, index) => <div className="integration-endpoint" key={`${endpoint.path}-${index}`}><code>{endpoint.path}</code><strong>{endpoint.scope}</strong><span>{endpoint.description}</span></div>)}</div><h3>{tx("مثال طلب", "Request example")}</h3><code className="notify-code">{`curl -H "Authorization: Bearer YOUR_KEY" \\\n  ${docs.base_path}/users`}</code><p className="cell-sub">{tx("استبدل YOUR_KEY بمفتاح محفوظ لديك؛ لا تضع مفتاحاً حقيقياً في مثال أو سجل.", "Replace YOUR_KEY with a key stored securely; never include a real key in examples or logs.")}</p></> : <div className="notify-empty">{tx("تعذر تحميل التوثيق.", "Documentation unavailable.")}</div>}</div></>}
    </section>
    {loading && <div className="notify-note" role="status">{tx("جارٍ تحميل بيانات الإدارة…", "Loading administration data…")}</div>}
  </div>;
}
