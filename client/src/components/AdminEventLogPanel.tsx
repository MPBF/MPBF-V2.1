import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Database,
  FilterX,
  Pencil,
  PlusCircle,
  Printer,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Zap,
} from "lucide-react";

import { api } from "../lib/app-api";
import { formatNumber } from "../lib/format-number";
import { printPlanningTable } from "../lib/planning-print";
import "./admin-event-log.css";

type EventAction = "create" | "update" | "delete";
type EventDomain =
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

type EventRow = {
  id: string;
  timestamp: string;
  action: EventAction;
  domain: EventDomain;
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

type EventsResponse = {
  events: EventRow[];
  total: number;
  live_count: number;
  db_count: number;
  generated_at: string;
};

const domainOptions: Array<{ value: EventDomain; ar: string; en: string }> = [
  { value: "customers", ar: "العملاء والمنتجات", en: "Customers & products" },
  { value: "orders", ar: "الطلبات", en: "Orders" },
  { value: "production", ar: "الإنتاج والطوابير", en: "Production & queues" },
  { value: "warehouse", ar: "المستودع والتسليم", en: "Warehouse & delivery" },
  { value: "users", ar: "المستخدمون والصلاحيات", en: "Users & roles" },
  { value: "hr", ar: "الموارد البشرية والرواتب", en: "HR & payroll" },
  { value: "settings", ar: "الإعدادات والنظام", en: "Settings & system" },
  { value: "notifications", ar: "الإشعارات وواتساب", en: "Notifications & WhatsApp" },
  { value: "integrations", ar: "الربط ومفاتيح API", en: "Integrations & API" },
  { value: "tools", ar: "الأدوات", en: "Tools" },
];

function formatStamp(iso: string, en: boolean): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return new Intl.DateTimeFormat(en ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  }).format(d);
}

function relativeTime(iso: string, en: boolean): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return en ? "Just now" : "الآن";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return en ? `${mins}m ago` : `منذ ${formatNumber(mins)} د`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return en ? `${hrs}h ago` : `منذ ${formatNumber(hrs)} س`;
  const days = Math.floor(hrs / 24);
  return en ? `${days}d ago` : `منذ ${formatNumber(days)} ي`;
}

export default function AdminEventLogPanel({ refreshTrigger = 0 }: { refreshTrigger?: number }) {
  const { i18n } = useTranslation();
  const en = i18n.language === "en";
  const t = useCallback((ar: string, english: string) => (en ? english : ar), [en]);

  const [data, setData] = useState<EventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState<"" | EventAction>("");
  const [domainFilter, setDomainFilter] = useState<"" | EventDomain>("");
  const [sourceFilter, setSourceFilter] = useState<"" | "live" | "database">("");
  const [limit, setLimit] = useState<number>(25);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 260);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      params.set("limit", String(limit));
      if (actionFilter) params.set("action", actionFilter);
      if (domainFilter) params.set("domain", domainFilter);
      if (sourceFilter) params.set("source", sourceFilter);
      if (search) params.set("search", search);
      const result = (await api(`/monitoring/events?${params.toString()}`)) as EventsResponse;
      setData(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("تعذر تحميل سجل الأحداث.", "Could not load event log."));
    } finally {
      setLoading(false);
    }
  }, [limit, actionFilter, domainFilter, sourceFilter, search, t]);

  useEffect(() => {
    void load();
  }, [load, refreshTrigger]);

  const events = data?.events ?? [];

  useEffect(() => {
    const valid = new Set(events.map(ev => ev.id));
    setSelectedIds(prev => {
      const next = new Set([...prev].filter(id => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [events]);

  const hasFilters = Boolean(searchInput.trim() || actionFilter || domainFilter || sourceFilter);
  const clearFilters = () => {
    setSearchInput("");
    setSearch("");
    setActionFilter("");
    setDomainFilter("");
    setSourceFilter("");
  };

  const actorLabel = (ev: EventRow) => {
    const ar = (ev.actor_name_ar || "").trim();
    const eng = (ev.actor_name || "").trim();
    const safeEng = /[\u0600-\u06ff]/.test(eng) ? "" : eng;
    const picked = en ? safeEng || ev.actor_username : ar || safeEng || ev.actor_username;
    return picked || (en ? "System" : "النظام");
  };

  const actionLabel = (action: EventAction) =>
    action === "create" ? t("إضافة", "Create") : action === "delete" ? t("حذف", "Delete") : t("تعديل", "Update");

  const toggleSelectAll = () => {
    if (events.length > 0 && events.every(ev => selectedIds.has(ev.id))) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(events.map(ev => ev.id)));
    }
  };

  const toggleRow = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handlePrint = () => {
    const target = selectedIds.size > 0 ? events.filter(ev => selectedIds.has(ev.id)) : events;
    void printPlanningTable({
      title: t("سجل أحداث وتغييرات قاعدة البيانات", "Database Events & Changes Log"),
      subtitle: t("لوحة الإدارة · خاص بمدير النظام", "Admin Dashboard · System Administrator Only"),
      language: en ? "en" : "ar",
      orientation: "landscape",
      summary: [
        { label: t("عدد السجلات", "Records"), value: formatNumber(target.length) },
        { label: t("تغييرات مباشرة", "Live mutations"), value: formatNumber(data?.live_count ?? 0) },
        { label: t("سجل قاعدة البيانات", "Database log"), value: formatNumber(data?.db_count ?? 0) },
      ],
      columns: [
        { label: t("الوقت", "Time"), mono: true },
        { label: t("العملية", "Action"), align: "center" },
        { label: t("الجدول / القسم", "Table / Module") },
        { label: t("المرجع", "Resource"), mono: true },
        { label: t("التفاصيل", "Details") },
        { label: t("المستخدم", "User") },
        { label: t("المصدر", "Source"), align: "center" },
      ],
      rows: target.map(ev => [
        formatStamp(ev.timestamp, en),
        actionLabel(ev.action),
        en ? ev.table_label_en : ev.table_label_ar,
        ev.resource || "—",
        en ? ev.summary_en : ev.summary_ar,
        actorLabel(ev),
        ev.source === "live" ? t("مباشر", "Live") : t("قاعدة البيانات", "Database"),
      ]),
    });
  };

  return (
    <section className="panel admin-event-panel" aria-label={t("سجل الأحداث", "Event Log")}>
      <div className="panel-head admin-event-head">
        <div className="admin-event-title-wrap">
          <h3>
            <Database size={16} aria-hidden="true" />
            <span>{t("سجل الأحداث", "Event Log")}</span>
          </h3>
          <span className="admin-event-badge" title={t("مرئي لمدير النظام فقط", "Visible to system administrators only")}>
            <Shield size={12} aria-hidden="true" />
            {t("مدير النظام فقط", "Admin only")}
          </span>
          <small className="admin-event-sub">
            {t("أحدث التغييرات على بيانات قاعدة البيانات (خفيف ومحدود بدون ضغط على النظام)", "Latest database data changes (lightweight, bounded, zero DB overhead)")}
          </small>
        </div>
        <div className="admin-event-actions">
          <button
            type="button"
            className="btn btn-muted admin-event-btn"
            onClick={handlePrint}
            disabled={events.length === 0}
            title={t("طباعة A4 بشعار وبيانات المصنع", "Print A4 with factory branding")}
          >
            <Printer size={15} aria-hidden="true" />
            <span>
              {selectedIds.size > 0
                ? `${t("طباعة المحدد", "Print selected")} (${formatNumber(selectedIds.size)})`
                : t("طباعة A4", "Print A4")}
            </span>
          </button>
          <button
            type="button"
            className="btn btn-muted admin-event-btn"
            onClick={() => void load()}
            disabled={loading}
            title={t("تحديث سجل الأحداث", "Refresh event log")}
          >
            <RefreshCw size={15} aria-hidden="true" className={loading ? "admin-event-spin" : undefined} />
            <span>{t("تحديث", "Refresh")}</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="admin-event-filters">
        <div className="admin-event-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={searchInput}
            maxLength={100}
            onChange={e => setSearchInput(e.target.value)}
            placeholder={t("بحث بالمستخدم، الجدول، رقم المرجع أو التفاصيل…", "Search user, table, reference or details…")}
            aria-label={t("بحث في سجل الأحداث", "Search event log")}
          />
        </div>
        <select
          value={actionFilter}
          onChange={e => setActionFilter(e.target.value as "" | EventAction)}
          aria-label={t("نوع العملية", "Action type")}
        >
          <option value="">{t("كل العمليات", "All actions")}</option>
          <option value="create">{t("إضافة", "Create")}</option>
          <option value="update">{t("تعديل", "Update")}</option>
          <option value="delete">{t("حذف", "Delete")}</option>
        </select>
        <select
          value={domainFilter}
          onChange={e => setDomainFilter(e.target.value as "" | EventDomain)}
          aria-label={t("القسم / الجدول", "Module / Table")}
        >
          <option value="">{t("كل الأقسام", "All modules")}</option>
          {domainOptions.map(opt => (
            <option key={opt.value} value={opt.value}>{en ? opt.en : opt.ar}</option>
          ))}
        </select>
        <select
          value={sourceFilter}
          onChange={e => setSourceFilter(e.target.value as "" | "live" | "database")}
          aria-label={t("المصدر", "Source")}
        >
          <option value="">{t("كل المصادر", "All sources")}</option>
          <option value="live">{t("تغييرات مباشرة", "Live changes")}</option>
          <option value="database">{t("سجل قاعدة البيانات", "Database log")}</option>
        </select>
        <select
          value={limit}
          onChange={e => setLimit(Number(e.target.value))}
          aria-label={t("عدد السجلات", "Limit")}
        >
          <option value={25}>25 {t("سجل", "rows")}</option>
          <option value={50}>50 {t("سجل", "rows")}</option>
          <option value={100}>100 {t("سجل", "rows")}</option>
        </select>
        {hasFilters && (
          <button
            type="button"
            className="btn btn-plain admin-event-clear"
            onClick={clearFilters}
            title={t("مسح جميع الفلاتر", "Clear all filters")}
          >
            <FilterX size={15} aria-hidden="true" />
            <span>{t("مسح", "Clear")}</span>
          </button>
        )}
      </div>

      {error && <div className="error" style={{ margin: "0 16px 12px" }}>{error}</div>}

      <div className="admin-event-table-wrap">
        <table className="admin-event-table">
          <thead>
            <tr>
              <th className="ael-col-check">
                <input
                  type="checkbox"
                  checked={events.length > 0 && events.every(ev => selectedIds.has(ev.id))}
                  onChange={toggleSelectAll}
                  aria-label={t("تحديد الكل", "Select all")}
                />
              </th>
              <th className="ael-col-time">{t("الوقت", "Time")}</th>
              <th className="ael-col-action">{t("العملية", "Action")}</th>
              <th>{t("الجدول / القسم", "Table / Module")}</th>
              <th>{t("التفاصيل والمرجع", "Details & reference")}</th>
              <th>{t("المستخدم", "User")}</th>
              <th className="ael-col-source">{t("المصدر", "Src")}</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data ? (
              <tr>
                <td colSpan={7} className="ael-empty">{t("جارٍ تحميل أحدث التغييرات…", "Loading latest changes…")}</td>
              </tr>
            ) : events.length === 0 ? (
              <tr>
                <td colSpan={7} className="ael-empty">
                  {hasFilters
                    ? t("لا توجد أحداث مطابقة للفلاتر الحالية.", "No events match the current filters.")
                    : t("لا توجد تغييرات مسجلة حتى الآن.", "No database changes recorded yet.")}
                </td>
              </tr>
            ) : (
              events.map(ev => {
                const sel = selectedIds.has(ev.id);
                return (
                  <tr key={ev.id} className={sel ? "is-selected" : undefined}>
                    <td className="ael-col-check">
                      <input
                        type="checkbox"
                        checked={sel}
                        onChange={() => toggleRow(ev.id)}
                        aria-label={`${t("تحديد", "Select")} ${ev.resource}`}
                      />
                    </td>
                    <td className="ael-col-time">
                      <div className="ael-time-cell" title={formatStamp(ev.timestamp, en)}>
                        <strong>{relativeTime(ev.timestamp, en)}</strong>
                        <small className="mono">{formatStamp(ev.timestamp, en)}</small>
                      </div>
                    </td>
                    <td className="ael-col-action">
                      <span
                        className={`ael-action-badge action-${ev.action}`}
                        title={actionLabel(ev.action)}
                      >
                        {ev.action === "create" ? <PlusCircle size={13} aria-hidden="true" />
                          : ev.action === "delete" ? <Trash2 size={13} aria-hidden="true" />
                          : <Pencil size={13} aria-hidden="true" />}
                        <span>{actionLabel(ev.action)}</span>
                      </span>
                    </td>
                    <td>
                      <span className="ael-table-tag">
                        {en ? ev.table_label_en : ev.table_label_ar}
                      </span>
                    </td>
                    <td>
                      <div className="ael-summary-cell">
                        <span>{en ? ev.summary_en : ev.summary_ar}</span>
                        {ev.resource && <code className="ael-ref mono">{ev.resource}</code>}
                      </div>
                    </td>
                    <td>
                      <span className="ael-actor" title={ev.actor_username || undefined}>
                        {actorLabel(ev)}
                      </span>
                    </td>
                    <td className="ael-col-source">
                      <span
                        className={`ael-src-icon src-${ev.source}`}
                        title={ev.source === "live"
                          ? t("تغيير مباشر فوري من الخادم", "Live real-time server mutation")
                          : t("مسجّل في قاعدة البيانات", "Persisted in database")}
                      >
                        {ev.source === "live" ? <Zap size={13} aria-hidden="true" /> : <Database size={13} aria-hidden="true" />}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {data && (
        <div className="admin-event-foot">
          <span>
            {t("يعرض", "Showing")} <b>{formatNumber(events.length)}</b> {t("من", "of")} <b>{formatNumber(data.total)}</b>
          </span>
          <span>
            {t("مباشر", "Live")}: <b>{formatNumber(data.live_count)}</b> · {t("قاعدة البيانات", "Database")}: <b>{formatNumber(data.db_count)}</b>
          </span>
        </div>
      )}
    </section>
  );
}
