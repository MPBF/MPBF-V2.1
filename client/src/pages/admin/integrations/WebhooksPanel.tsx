import { Edit3, Plus, Printer, Search, Send, Trash2, Webhook } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { api } from "../../../lib/app-api";
import { WEBHOOK_EVENT_TYPES, type IntegrationWebhook, type IntegrationWebhookDelivery, type WebhookEventType } from "../../../../../shared/notifications";
import { fmtDate, tx, webhookEventLabel } from "./integrations-helpers";
import { printA4FactoryTable } from "./print-table";

type Props = {
  webhooks: IntegrationWebhook[];
  deliveries: IntegrationWebhookDelivery[];
  loading: boolean;
  onChanged: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
};

export default function WebhooksPanel({ webhooks, deliveries, loading, onChanged, onError, onNotice }: Props) {
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<IntegrationWebhook | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [eventFilter, setEventFilter] = useState<string>("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [form, setForm] = useState<{
    name: string;
    target_url: string;
    events: WebhookEventType[];
    enabled: boolean;
    signing_secret: string;
  }>({
    name: "",
    target_url: "",
    events: ["order.created"],
    enabled: true,
    signing_secret: "",
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return webhooks.filter((w) => {
      if (statusFilter === "enabled" && !w.enabled) return false;
      if (statusFilter === "disabled" && w.enabled) return false;
      if (eventFilter !== "all" && !w.events.includes(eventFilter as WebhookEventType)) return false;
      if (!q) return true;
      return w.name.toLowerCase().includes(q) || w.target_url.toLowerCase().includes(q);
    });
  }, [webhooks, search, statusFilter, eventFilter]);

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const allChecked = filtered.length > 0 && filtered.every((r) => selectedIds.includes(r.id));
  const toggleAll = () => setSelectedIds(allChecked ? [] : filtered.map((r) => r.id));

  const openForm = (row?: IntegrationWebhook) => {
    setEditing(row || null);
    setForm(
      row
        ? {
            name: row.name,
            target_url: row.target_url,
            events: row.events,
            enabled: row.enabled,
            signing_secret: "",
          }
        : {
            name: "",
            target_url: "",
            events: ["order.created"],
            enabled: true,
            signing_secret: "",
          },
    );
    setFormOpen(true);
  };

  const saveWebhook = async (event: FormEvent) => {
    event.preventDefault();
    onError("");
    if (!form.events.length) {
      onError(tx("اختر حدثاً واحداً على الأقل.", "Select at least one event."));
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        target_url: form.target_url.trim(),
        events: form.events,
        enabled: form.enabled,
        custom_headers: {},
      };
      if (form.signing_secret) payload.signing_secret = form.signing_secret;
      await api(editing ? `/integrations/webhooks/${editing.id}` : "/integrations/webhooks", {
        method: editing ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      setFormOpen(false);
      setEditing(null);
      onNotice(tx("تم حفظ إعداد الـ Webhook الصادر.", "Outbound webhook saved."));
      await onChanged();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const testWebhook = async (row: IntegrationWebhook) => {
    setTestingId(row.id);
    onError("");
    try {
      const res = await api(`/integrations/webhooks/${row.id}/test`, { method: "POST", body: "{}" });
      if (res.success) {
        onNotice(tx(`نجح إرسال حدث الاختبار إلى ${row.name} (HTTP ${res.status_code} · ${res.duration_ms}ms).`, `Test event delivered to ${row.name} (HTTP ${res.status_code} · ${res.duration_ms}ms).`));
      } else {
        onError(tx(`فشل إرسال الاختبار إلى ${row.name}: ${res.response_snippet}`, `Test delivery failed for ${row.name}: ${res.response_snippet}`));
      }
      await onChanged();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setTestingId("");
    }
  };

  const deleteWebhook = async (row: IntegrationWebhook) => {
    if (!window.confirm(tx(`حذف Webhook "${row.name}"؟`, `Delete webhook "${row.name}"?`))) return;
    try {
      await api(`/integrations/webhooks/${row.id}`, { method: "DELETE" });
      onNotice(tx("تم حذف الـ Webhook.", "Webhook deleted."));
      await onChanged();
    } catch (e) {
      onError((e as Error).message);
    }
  };

  const printSelected = async () => {
    const rows = (selectedIds.length ? filtered.filter((r) => selectedIds.includes(r.id)) : filtered).map((w) => [
      w.name,
      w.target_url,
      w.events.map(webhookEventLabel).join("، "),
      w.has_signing_secret ? "HMAC-SHA256" : "—",
      w.enabled ? tx("مفعّل", "Enabled") : tx("متوقف", "Disabled"),
      w.last_status_code ? `HTTP ${w.last_status_code}` : "—",
    ]);
    await printA4FactoryTable({
      title: tx("الـ Webhooks الصادرة", "Outbound Webhooks"),
      subtitle: tx("روابط دفع الأحداث للأنظمة الخارجية", "Event push subscriptions"),
      headers: [
        tx("الاسم", "Name"),
        tx("رابط الاستقبال", "Target URL"),
        tx("الأحداث", "Events"),
        tx("التوقيع", "Signing"),
        tx("الحالة", "Status"),
        tx("آخر نتيجة", "Last result"),
      ],
      rows,
    });
  };

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <Webhook size={16} />
              {tx("الـ Webhooks الصادرة (دفع الأحداث للأنظمة الخارجية)", "Outbound Webhooks (Push Events)")}
            </h3>
            <small className="cell-sub" style={{ display: "block", marginTop: 2 }}>
              {tx("ترسل طلبات POST موقّعة بـ X-MPBF-Signature (HMAC-SHA256) عند حدوث الأحداث المختارة.", "Sends HMAC-SHA256 signed POST requests via X-MPBF-Signature on subscribed events.")}
            </small>
          </div>
          <div className="notify-toolbar">
            <button type="button" className="btn btn-primary" onClick={() => openForm()}>
              <Plus size={15} />
              {tx("إضافة Webhook", "Add webhook")}
            </button>
            <button type="button" className="btn btn-muted" title={tx("طباعة A4 بشعار المصنع", "Print A4")} onClick={() => void printSelected()}>
              <Printer size={15} />
              {selectedIds.length ? `${tx("طباعة المحدد", "Print selected")} (${selectedIds.length})` : tx("طباعة", "Print")}
            </button>
          </div>
        </div>

        {formOpen && (
          <form className="integration-form" onSubmit={saveWebhook} style={{ padding: "14px 0", borderBottom: "1px solid var(--line)" }}>
            <div className="field">
              <label htmlFor="wh-name">{tx("اسم الوجهة", "Webhook name")}</label>
              <input id="wh-name" required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="wh-secret">
                {editing?.has_signing_secret ? tx("سر توقيع جديد (اختياري)", "New signing secret (optional)") : tx("سر توقيع HMAC (اختياري، 8+ أحرف)", "HMAC signing secret (optional, 8+ chars)")}
              </label>
              <input id="wh-secret" type="password" autoComplete="new-password" minLength={8} value={form.signing_secret} onChange={(e) => setForm({ ...form, signing_secret: e.target.value })} />
            </div>
            <div className="field wide">
              <label htmlFor="wh-url">{tx("رابط الاستقبال (HTTPS)", "Target HTTPS URL")}</label>
              <input id="wh-url" type="url" required placeholder="https://example.com/webhooks/mpbf" value={form.target_url} onChange={(e) => setForm({ ...form, target_url: e.target.value })} />
            </div>
            <fieldset className="field wide" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend>{tx("الأحداث المشتركة", "Subscribed events")}</legend>
              <div className="integration-scope-list">
                {WEBHOOK_EVENT_TYPES.map((ev) => (
                  <label className="check-row" key={ev}>
                    <input
                      type="checkbox"
                      checked={form.events.includes(ev)}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          events: e.target.checked ? [...prev.events, ev] : prev.events.filter((x) => x !== ev),
                        }))
                      }
                    />
                    {webhookEventLabel(ev)}
                  </label>
                ))}
              </div>
            </fieldset>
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
          <div className="field" style={{ flex: "1 1 200px" }}>
            <input type="search" placeholder={tx("بحث باسم أو رابط Webhook…", "Search webhook name or URL…")} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="field">
            <select aria-label={tx("فلترة الحدث", "Event filter")} value={eventFilter} onChange={(e) => setEventFilter(e.target.value)}>
              <option value="all">{tx("كل الأحداث", "All events")}</option>
              {WEBHOOK_EVENT_TYPES.map((ev) => <option key={ev} value={ev}>{webhookEventLabel(ev)}</option>)}
            </select>
          </div>
          <div className="field">
            <select aria-label={tx("فلترة الحالة", "Status filter")} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "all" | "enabled" | "disabled")}>
              <option value="all">{tx("كل الحالات", "All statuses")}</option>
              <option value="enabled">{tx("مفعّل", "Enabled")}</option>
              <option value="disabled">{tx("متوقف", "Disabled")}</option>
            </select>
          </div>
          <span className="notify-count-badge"><Search size={13} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} />{filtered.length}</span>
        </div>

        {loading ? (
          <div className="notify-skeleton"><div className="skeleton" /></div>
        ) : (
          <div className="notify-table-wrap">
            <table className="notify-data-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}><input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label={tx("تحديد الكل", "Select all")} /></th>
                  <th>{tx("الاسم والرابط", "Name & Target")}</th>
                  <th>{tx("الأحداث", "Events")}</th>
                  <th>{tx("الحالة وآخر إرسال", "Status & Last Delivery")}</th>
                  <th style={{ width: 120 }}>{tx("إجراءات", "Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((wh) => (
                  <tr key={wh.id}>
                    <td><input type="checkbox" checked={selectedIds.includes(wh.id)} onChange={() => toggleSelect(wh.id)} aria-label={wh.name} /></td>
                    <td>
                      <strong>{wh.name}</strong>
                      <code dir="ltr" style={{ fontSize: 11 }}>{wh.target_url}</code>
                    </td>
                    <td>
                      <div className="integration-meta">
                        {wh.events.map((ev) => <span className="notify-tag" key={ev}>{webhookEventLabel(ev)}</span>)}
                      </div>
                    </td>
                    <td>
                      <span className={`notify-tag ${wh.enabled ? "good" : ""}`}>{wh.enabled ? tx("مفعّل", "Enabled") : tx("متوقف", "Disabled")}</span>
                      {wh.has_signing_secret && <span className="notify-tag" style={{ marginInlineStart: 4 }}>HMAC</span>}
                      {wh.last_triggered_at && (
                        <small className="cell-sub" style={{ display: "block", marginTop: 3 }}>
                          {wh.last_status_code ? `HTTP ${wh.last_status_code}` : wh.last_error || "—"} · {fmtDate(wh.last_triggered_at)}
                        </small>
                      )}
                    </td>
                    <td>
                      <div className="notify-log-actions">
                        <button type="button" className="btn btn-muted" disabled={testingId === wh.id} title={tx("إرسال حدث اختبار", "Send test ping")} aria-label={tx("إرسال حدث اختبار", "Send test ping")} onClick={() => void testWebhook(wh)}><Send size={14} /></button>
                        <button type="button" className="btn btn-muted" title={tx("تعديل", "Edit")} aria-label={tx("تعديل", "Edit")} onClick={() => openForm(wh)}><Edit3 size={14} /></button>
                        <button type="button" className="btn btn-danger" title={tx("حذف", "Delete")} aria-label={tx("حذف", "Delete")} onClick={() => void deleteWebhook(wh)}><Trash2 size={14} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!filtered.length && (
                  <tr><td colSpan={5} className="notify-empty"><strong>{tx("لا توجد Webhooks صادرة", "No outbound webhooks")}</strong></td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Deliveries Log */}
      {deliveries.length > 0 && (
        <details open>
          <summary style={{ cursor: "pointer", fontWeight: 700, fontSize: 13 }}>
            {tx(`سجل التسليمات الأخيرة (${deliveries.length})`, `Recent Webhook Deliveries (${deliveries.length})`)}
          </summary>
          <div className="notify-table-wrap" style={{ marginTop: 8 }}>
            <table className="notify-data-table">
              <thead>
                <tr>
                  <th>{tx("الوجهة", "Webhook")}</th>
                  <th>{tx("الحدث", "Event")}</th>
                  <th>{tx("النتيجة", "Result")}</th>
                  <th>{tx("المدة", "Latency")}</th>
                  <th>{tx("الوقت", "Time")}</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.slice(0, 20).map((d) => (
                  <tr key={d.id}>
                    <td><strong>{d.webhook_name || d.webhook_id}</strong></td>
                    <td><span className="notify-tag">{webhookEventLabel(d.event_type)}</span></td>
                    <td>
                      <span className={`notify-tag ${d.success ? "good" : "bad"}`}>
                        {d.status_code ? `HTTP ${d.status_code}` : tx("فشل", "Failed")}
                      </span>
                      {d.response_snippet && <small className="cell-sub" style={{ display: "block" }}>{d.response_snippet}</small>}
                    </td>
                    <td>{d.duration_ms != null ? `${d.duration_ms}ms` : "—"}</td>
                    <td><small className="cell-sub">{fmtDate(d.created_at)}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
