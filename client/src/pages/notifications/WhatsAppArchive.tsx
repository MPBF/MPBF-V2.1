import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import i18n from "../../i18n";
import { api } from "../../lib/app-api";

import type { WhatsAppArchiveMessage, WhatsAppRuntimeStatus } from "../../../../shared/whatsapp-archive";
import type { WhatsAppMediaPolicy } from "../../../../shared/whatsapp-media";
import ArchiveAttachment from "./ArchiveAttachment";

const tx = (ar: string, en: string) => i18n.language === "en" ? en : ar;
const formatDate = (value: string) => new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", {
  dateStyle: "medium", timeStyle: "short", calendar: "gregory", timeZone: "Asia/Riyadh",
}).format(new Date(value));
const stateLabel = (status: string) => ({
  received: tx("مستلمة", "Received"), sent: tx("أُرسلت", "Sent"), delivered: tx("تم التسليم", "Delivered"),
  read: tx("مقروءة", "Read"), failed: tx("فشل", "Failed"), accepted: tx("قبول المزود — غير مؤكد التسليم", "Provider accepted — delivery unconfirmed"),
  unknown: tx("غير معروفة", "Unknown"),
  queued: tx("في الانتظار", "Queued"), sending: tx("جارٍ الإرسال", "Sending"), cancelled: tx("ملغاة", "Cancelled"),
}[status.toLowerCase()] || status || tx("غير معروف", "Unknown"));

type PageResponse = { rows: WhatsAppArchiveMessage[]; total: number };
const PAGE_SIZE = 25;

export default function WhatsAppArchive({ manager }: { manager: boolean }) {
  const [direction, setDirection] = useState<"all" | "inbound" | "outbound">("all");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<PageResponse | null>(null);
  const [runtime, setRuntime] = useState<WhatsAppRuntimeStatus | null>(null);
  const [policy, setPolicy] = useState<WhatsAppMediaPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [syncMessage, setSyncMessage] = useState("");
  const [syncError, setSyncError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setReload(value => value + 1),15000);
    return () => window.clearInterval(timer);
  },[]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setStatusError("");
    const query = `direction=${direction}&search=${encodeURIComponent(search)}&limit=${PAGE_SIZE}&offset=${offset}`;
    Promise.allSettled([
      api(`/notifications/whatsapp/history?${query}`) as Promise<PageResponse>,
      api("/notifications/whatsapp/status") as Promise<WhatsAppRuntimeStatus>,
      api("/notifications/whatsapp/media-policy") as Promise<WhatsAppMediaPolicy>,
    ]).then(([history, status, media]) => {
      if (!active) return;
      setPolicy(media.status === "fulfilled" ? media.value : null);
      if (history.status === "fulfilled") {
        setResult({ rows: Array.isArray(history.value.rows) ? history.value.rows : [], total: Number(history.value.total) || 0 });
      } else setError((history.reason as Error).message || tx("تعذر تحميل الأرشيف.", "Could not load the archive."));
      if (status.status === "fulfilled") setRuntime(status.value);
      else {
        setRuntime(null);
        setStatusError((status.reason as Error).message || tx("تعذر تحميل حالة المزامنة.", "Could not load sync status."));
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [direction, search, offset, reload]);

  const syncEnabled = Boolean(manager && runtime?.schema_ready && runtime.sync.configured && runtime.sync.mode === "mirror");
  const syncHint = !manager
    ? tx("المزامنة اليدوية متاحة للمديرين فقط.", "Manual sync is available to managers only.")
    : statusError ? tx("حالة المزامنة غير متاحة؛ أعد تحميل الحالة قبل المتابعة.", "Sync status is unavailable; refresh it before proceeding.")
    : !runtime ? tx("جارٍ التحقق من إعداد المزامنة.", "Checking sync configuration.")
    : !runtime?.sync.configured
      ? tx("غير متاحة: لم تُهيأ مزامنة المصدر الأساسي.", "Unavailable: primary sync is not configured.")
      : runtime.sync.mode !== "mirror"
        ? tx("هذه بيئة الإنتاج الأساسية؛ التطوير هو الذي يسحب تحديثاتها.", "This is the production source; development pulls its updates.")
        : !runtime.schema_ready ? tx("غير متاحة: مخطط الأرشيف غير جاهز.", "Unavailable: archive schema is not ready.") : "";

  const sync = useCallback(async () => {
    if (!syncEnabled || syncing) return;
    setSyncing(true);
    setSyncMessage("");
    setSyncError("");
    try {
      const response = await api("/notifications/whatsapp/sync", { method: "POST", body: "{}" });
      if (response.synchronized) {
        setSyncMessage(tx("اكتملت المزامنة. تم تحديث الأرشيف.", "Sync completed. The archive has been refreshed."));
        setReload((n) => n + 1);
      } else {
        setSyncMessage(response.reason || tx("لم تُجرَ مزامنة.", "No sync was performed."));
      }
      const latest = await api("/notifications/whatsapp/status") as WhatsAppRuntimeStatus;
      setRuntime(latest);
    } catch (e) {
      setSyncError((e as Error).message || tx("فشلت المزامنة.", "Sync failed."));
    } finally { setSyncing(false); }
  }, [syncEnabled, syncing]);

  const rows = result?.rows || [];
  const total = result?.total || 0;
  const first = total ? offset + 1 : 0;
  const last = Math.min(offset + PAGE_SIZE, total);
  return <div className="notify-archive">
    <div className="notify-panel-head archive-head">
      <div><h3>{tx("أرشيف واتساب الوارد والصادر", "Inbound and outbound WhatsApp archive")}</h3><p>{tx("سجل دائم للرسائل المرتبطة بهذا الرقم، منفصل عن قائمة مهام الإرسال.", "A persistent record for messages on this number, separate from the sending queue.")}</p></div>
      <div className="notify-toolbar archive-controls">
        <label className="sr-only" htmlFor="archive-direction">{tx("اتجاه الرسائل", "Message direction")}</label>
        <select id="archive-direction" value={direction} onChange={(e) => { setDirection(e.target.value as typeof direction); setOffset(0); }}><option value="all">{tx("الوارد والصادر", "Inbound and outbound")}</option><option value="inbound">{tx("الوارد", "Inbound")}</option><option value="outbound">{tx("الصادر", "Outbound")}</option></select>
        <label className="sr-only" htmlFor="archive-search">{tx("بحث الأرشيف", "Search archive")}</label>
        <input id="archive-search" type="search" value={search} placeholder={tx("بحث بالرقم أو النص", "Search phone or text")} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} />
        <button type="button" className="btn btn-muted" onClick={() => setReload((n) => n + 1)} disabled={loading}><RefreshCw size={15} />{tx("تحديث", "Refresh")}</button>
      </div>
    </div>
    {runtime && <div className="notify-archive-environment" role="status">
      <strong>{runtime.environment === "production" ? tx("أرشيف بيئة الإنتاج", "Production archive") : tx("أرشيف بيئة التطوير", "Development archive")}</strong>
      <span>{runtime.sync.mode === "primary" ? tx("المصدر الأساسي", "Primary environment") : tx("نسخة مرآة", "Mirror environment")}</span>
      <span>{runtime.sync.configured ? tx("المزامنة مهيأة", "Sync configured") : tx("المزامنة غير مهيأة", "Sync not configured")}</span>
    </div>}
    {statusError && <div className="notify-inline-error" role="alert">{statusError}<button className="btn btn-muted" type="button" onClick={() => setReload((n) => n + 1)}>{tx("إعادة المحاولة", "Retry")}</button></div>}
    <div className="notify-archive-toolbar">
      <span className="notify-archive-count" aria-live="polite">{total.toLocaleString(i18n.language === "en" ? "en" : "ar")} {tx("رسالة مؤرشفة", "archived messages")}</span>
      <div className="notify-sync-action">
        <button type="button" className="btn btn-muted" disabled={!syncEnabled || syncing} onClick={() => void sync()}><RefreshCw size={15} />{syncing ? tx("جارٍ التحقق…", "Syncing…") : tx("مزامنة يدوية", "Manual sync")}</button>
        {!syncEnabled && <small>{syncHint}</small>}
      </div>
    </div>
    {syncMessage && <div className="notify-inline-success" role="status">{syncMessage}</div>}
    {syncError && <div className="notify-inline-error" role="alert"><AlertTriangle size={16} />{syncError}<button type="button" className="btn btn-muted" onClick={() => void sync()} disabled={!syncEnabled || syncing}>{tx("إعادة المحاولة", "Retry")}</button></div>}
    <div className="notify-archive-caveat">
      <strong>{!policy ? tx("حالة تخزين المرفقات غير متاحة.","Attachment storage status is unavailable.")
        : !policy.primary ? tx("تُنزل المرفقات من المصدر الأساسي دون نسخة تخزين ثانية في التطوير.","Attachments are retrieved from the primary archive without a second stored development copy.")
        : !policy.schema_ready ? tx("تخزين المرفقات غير جاهز؛ يلزم تحديث قاعدة البيانات.","Attachment storage is not ready; a database update is required.")
        : policy.enabled ? tx("الحفظ الخاص للمرفقات الجديدة مفعّل.","Private storage for new attachments is enabled.")
        : tx("حفظ المرفقات الجديدة معطّل لحين الموافقة على التفعيل.","Saving new attachments is disabled pending activation approval.")}</strong>
      <p>{tx("احتفاظ دائم دون حذف تلقائي. الحد: 25 MiB للملف و10 GiB إجمالًا. الملفات القديمة أو المرفوضة غير مضمونة الحفظ؛ راجع حالة كل مرفق. لا تُعرض روابط ميتا أو التخزين، ولا تُفتح الملفات داخل الصفحة.","Permanent retention without automatic deletion. Limits: 25 MiB per file and 10 GiB total. Historical or rejected files are not guaranteed to be stored; check each attachment's status. Meta and storage URLs are never displayed, and files are not opened inside the page.")}</p>
      {policy?.primary && policy.schema_ready && <span>{tx("المساحة المستخدمة والمحجوزة","Used and reserved space")}: {(policy.allocated_bytes/(1024**3)).toFixed(2)} / 10 GiB</span>}
    </div>
    {error && <div className="notify-inline-error" role="alert">{error}<button type="button" className="btn btn-muted" onClick={() => setReload((n) => n + 1)}>{tx("إعادة المحاولة", "Retry")}</button></div>}
    {loading ? <div className="notify-archive-skeleton" aria-label={tx("جارٍ تحميل الأرشيف", "Loading archive")}><span /><span /><span /></div>
      : !error && !rows.length ? <div className="notify-empty archive-empty"><strong>{tx("لا توجد رسائل مطابقة", "No matching messages")}</strong>{tx("ستظهر هنا الرسائل الواردة والصادرة بعد حفظها في الأرشيف.", "Inbound and outbound messages will appear here when archived.")}</div>
        : <div className="notify-archive-list" aria-live="polite">{rows.map((message) => <ArchiveRow key={message.id} message={message} />)}</div>}
    <nav className="notify-pagination" aria-label={tx("صفحات الأرشيف", "Archive pages")}>
      <button className="btn btn-muted" type="button" disabled={loading || !offset} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}><ChevronLeft size={16} />{tx("السابق", "Previous")}</button>
      <span>{first}–{last} / {total}</span>
      <button className="btn btn-muted" type="button" disabled={loading || offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>{tx("التالي", "Next")}<ChevronRight size={16} /></button>
    </nav>
  </div>;
}

function ArchiveRow({ message }: { message: WhatsAppArchiveMessage }) {
  const inbound = message.direction === "inbound";
  let metadata = "";
  try { metadata = JSON.stringify(message.content || {}, null, 2); } catch { metadata = tx("بيانات وصفية غير قابلة للعرض.", "Metadata could not be displayed."); }
  return <article className="notify-archive-row">
    <header className="notify-archive-row-head">
      <span className={`notify-direction ${inbound ? "incoming" : "outgoing"}`}>{inbound ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}{inbound ? tx("وارد", "Inbound") : tx("صادر", "Outbound")}</span>
      <time dateTime={message.occurred_at}>{formatDate(message.occurred_at)}</time>
    </header>
    <div className="notify-archive-person"><strong>{message.contact_name || tx("غير معروف", "Unknown contact")}</strong><span dir="ltr">{message.peer || "—"}</span></div>
    <p className="notify-archive-body" dir="auto">{message.body || tx("لا يوجد نص؛ راجع بيانات المحتوى.", "No text body; see content metadata.")}</p>
    <div className="notify-archive-meta">
      <span className={`notify-tag ${/failed|error/i.test(message.status) ? "bad" : /deliver|read|sent/i.test(message.status) ? "good" : "unknown"}`}>{stateLabel(message.status)}</span>
      <span>{tx("نوع المحتوى", "Content type")}: <bdi dir="ltr">{message.message_type || "—"}</bdi></span>
      {message.provider_id && <span>{tx("معرّف المزود", "Provider ID")}: <code dir="ltr">{message.provider_id}</code></span>}
      {message.error_code && <span className="archive-error-code">{tx("رمز الخطأ", "Error code")}: <code dir="ltr">{message.error_code}</code></span>}
    </div>
    <ArchiveAttachment message={message} />
    {Boolean(message.content && Object.keys(message.content).length) && <details className="notify-archive-details">
      <summary>{tx("تفاصيل المرفق والبيانات", "Attachment and message metadata")}</summary>
      <pre dir="auto">{metadata}</pre>
      <small>{tx("بيانات وصفية منقّحة؛ معرّف المرفق وحده لا يعني أن الملف محفوظ. راجع حالة المرفق أعلاه.", "Sanitized metadata; a media identifier alone does not mean the file is stored. Check the attachment status above.")}</small>
    </details>}
  </article>;
}
