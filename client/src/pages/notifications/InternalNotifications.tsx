import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { INTERNAL_SEND_PERMISSIONS, hasNotificationPermission, isHrAttendanceDeepLink, notificationDestinations, safeNotificationLink, type InternalNotification } from "../../../../shared/internal-notifications";
import i18n from "../../i18n";
import { api } from "../../lib/app-api";
import { formatNumber } from "../../lib/format-number";

const tx = (ar: string, en: string) => i18n.language === "en" ? en : ar;
const changed = () => window.dispatchEvent(new Event("notifications-changed"));
type User = { id?: number; permissions?: string[] };
type Target = { id: number; name: string; name_ar?: string };
type Section = { id: string; name: string; name_ar?: string };

export default function InternalNotifications({ user }: { user: User }) {
  const [rows, setRows] = useState<InternalNotification[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [unread, setUnread] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sender = hasNotificationPermission(user.permissions ?? [], INTERNAL_SEND_PERMISSIONS);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(""); setRows([]);
    api(`/notifications/internal?limit=25&offset=${offset}&unread=${unread}`)
      .then(result => { if (active) { setRows(result.rows); setTotal(result.total); } })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user.id, offset, unread, refresh]);
  const mark = async (id?: number) => {
    if (!rows.length) return;
    setBusy(true); setError("");
    try {
      await api(`/notifications/internal/${id ? `${id}/read` : "read-all"}`, {
        method: "POST", body: JSON.stringify(id ? {} : { through_id: Math.max(...rows.map(r => r.id)) }),
      });
      changed(); setRefresh(n => n + 1);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return <div className="notify-panel-body">
    <div className="notify-panel-head"><h3>{tx("تنبيهاتي", "My notifications")}</h3><div className="notify-toolbar">
      <label><input type="checkbox" checked={unread} onChange={e => { setUnread(e.target.checked); setOffset(0); }} /> {tx("غير المقروء فقط", "Unread only")}</label>
      <button className="btn btn-muted" onClick={() => setRefresh(n => n + 1)}>{tx("تحديث", "Refresh")}</button>
      <button className="btn btn-muted" disabled={busy || loading || !rows.some(r => !r.read_at)} onClick={() => void mark()}>{tx("قراءة الكل حتى أحدث تنبيه ظاهر", "Read all through newest shown")}</button>
    </div></div>
    <p className="cell-sub">{tx("تنبيهاتك الخاصة داخل النظام، مستقلة عن مراسلات الموظفين وواتساب.", "Your private in-system notifications, separate from employee messages and WhatsApp.")}</p>
    {error && <div role="alert" className="error">{error}</div>}
    {loading ? <p role="status">{tx("جارٍ تحميل التنبيهات…", "Loading notifications…")}</p> : !rows.length && !error ? <div className="notify-empty">{tx("لا توجد تنبيهات", "No notifications")}</div> : null}
    <div className="internal-inbox">{rows.map(row => {
      const link = safeNotificationLink(row.deep_link, user.permissions ?? []);
      return <article key={row.id} className={`internal-notice${row.read_at ? "" : " is-unread"}`} data-notification-id={row.id}>
        <div className="notify-toolbar"><h4>{row.title}</h4><span className={`notify-tag ${row.read_at ? "" : "good"}`}>{row.read_at ? tx("مقروء", "Read") : tx("غير مقروء", "Unread")}</span></div>
        <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.body}</p>
        <time dateTime={row.created_at}>{new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", { dateStyle: "medium", timeStyle: "short", calendar: "gregory", timeZone: "Asia/Riyadh" }).format(new Date(row.created_at))}</time>
        <div className="notify-toolbar">
          {link && (
            <Link
              className={isHrAttendanceDeepLink(link) ? "btn btn-primary" : "btn btn-muted"}
              href={link}
              onClick={() => {
                if (!row.read_at) {
                  void api(`/notifications/internal/${row.id}/read`, { method: "POST", body: "{}" })
                    .then(() => changed())
                    .catch(() => {});
                }
              }}
            >
              {isHrAttendanceDeepLink(link)
                ? tx("فتح سجل اليوم للتعديل", "Open day's record to edit")
                : tx("فتح الصفحة المرتبطة", "Open linked page")}
            </Link>
          )}
          {!row.read_at && <button className="btn btn-muted" disabled={busy} onClick={() => void mark(row.id)}>{tx("تحديد كمقروء", "Mark as read")}</button>}
        </div>
      </article>;
    })}</div>
    <div className="notify-pagination"><button className="btn btn-muted" disabled={loading || offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))}>{tx("السابق", "Previous")}</button>
      <span>{formatNumber(total ? offset + 1 : 0)}–{formatNumber(Math.min(offset + 25, total))} / {formatNumber(total)}</span>
      <button className="btn btn-muted" disabled={loading || offset + 25 >= total} onClick={() => setOffset(offset + 25)}>{tx("التالي", "Next")}</button></div>
    {sender && <InternalComposer onSent={() => { changed(); setOffset(0); setRefresh(n => n + 1); }} />}
  </div>;
}

function InternalComposer({ onSent }: { onSent: () => void }) {
  const [targets, setTargets] = useState<Target[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [section, setSection] = useState("");
  const [offset, setOffset] = useState(0);
  const [userIds, setUserIds] = useState<number[]>([]);
  const [sectionIds, setSectionIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [link, setLink] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(""); setTargets([]);
    const timer = window.setTimeout(() => {
      api(`/notifications/internal/targets?search=${encodeURIComponent(search)}&section_id=${encodeURIComponent(section)}&offset=${offset}`)
        .then(data => { if (active) { setTargets(data.rows); setSections(data.sections); setTotal(data.total); } })
        .catch(e => { if (active) setError(e.message); })
        .finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [search, section, offset, reload]);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!confirmed || (!userIds.length && !sectionIds.length)) return;
    const id = requestId || crypto.randomUUID(); setRequestId(id); setBusy(true); setError(""); setResult("");
    try {
      const data = await api("/notifications/internal", { method: "POST", body: JSON.stringify({
        request_id: id, title, body, deep_link: link || null, user_ids: userIds, section_ids: sectionIds, confirmed: true,
      }) });
      setResult(tx(`تم حفظ التنبيه لـ ${formatNumber(data.delivered)} مستلم.`, `Notification saved for ${formatNumber(data.delivered)} recipients.`));
      setRequestId(""); setConfirmed(false); setUserIds([]); setSectionIds([]); setTitle(""); setBody(""); setLink(""); onSent();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const toggleUser = (id: number) => setUserIds(ids => ids.includes(id) ? ids.filter(v => v !== id) : [...ids, id]);
  return <form onSubmit={send} className="notify-panel internal-composer">
    <div className="notify-panel-head"><h3>{tx("إرسال تنبيه داخلي", "Send internal notification")}</h3></div>
    <div className="notify-panel-body">
      {error && <div className="error" role="alert">{error}<button type="button" className="btn btn-muted" onClick={() => setReload(n => n + 1)}>{tx("تحديث المستلمين", "Reload recipients")}</button></div>}
      {result && <div className="success" role="status">{result}</div>}
      <fieldset disabled={busy || !!requestId} className="internal-fields">
        <div className="notify-grid">
          <div className="field wide"><label htmlFor="internal-title">{tx("عنوان التنبيه", "Notification title")}</label><input id="internal-title" required maxLength={160} value={title} onChange={e => setTitle(e.target.value)} /></div>
          <div className="field wide"><label htmlFor="internal-body">{tx("نص التنبيه", "Notification text")}</label><textarea id="internal-body" required maxLength={4000} value={body} onChange={e => setBody(e.target.value)} /></div>
          <div className="field"><label htmlFor="internal-link">{tx("رابط داخلي اختياري", "Optional internal link")}</label><select id="internal-link" value={link} onChange={e => setLink(e.target.value)}><option value="">{tx("بدون رابط", "No link")}</option>{notificationDestinations.map(d => <option key={d.path} value={d.path}>{i18n.language === "en" ? d.en : d.ar}</option>)}</select></div>
          <div className="field"><label htmlFor="internal-search">{tx("البحث عن مستخدم", "Find a user")}</label><input id="internal-search" type="search" value={search} onChange={e => { setSearch(e.target.value); setOffset(0); }} /></div>
          <div className="field"><label htmlFor="internal-section-filter">{tx("تصفية المستخدمين بالقسم", "Filter users by section")}</label><select id="internal-section-filter" value={section} onChange={e => { setSection(e.target.value); setOffset(0); }}><option value="">{tx("كل الأقسام", "All sections")}</option>{sections.map(s => <option key={s.id} value={s.id}>{i18n.language === "en" ? s.name : s.name_ar || s.name}</option>)}</select></div>
        </div>
        <fieldset><legend>{tx("إرسال إلى أقسام كاملة", "Send to entire sections")}</legend><div className="notify-toolbar">{sections.map(s => <label key={s.id}><input type="checkbox" value={s.id} checked={sectionIds.includes(s.id)} onChange={() => setSectionIds(ids => ids.includes(s.id) ? ids.filter(v => v !== s.id) : [...ids, s.id])} /> {i18n.language === "en" ? s.name : s.name_ar || s.name}</label>)}</div></fieldset>
        <fieldset><legend>{tx("اختيار مستخدمين محددين", "Select individual users")}</legend>
          {loading && <p role="status">{tx("جارٍ تحميل المستخدمين…", "Loading users…")}</p>}
          {!loading && !targets.length && <p>{tx("لا يوجد مستخدم مؤهل مطابق", "No matching eligible users")}</p>}
          <div className="notify-recipient-list">{targets.map(target => <label key={target.id} className="notify-recipient"><input type="checkbox" checked={userIds.includes(target.id)} onChange={() => toggleUser(target.id)} /><span>{i18n.language === "en" ? target.name : target.name_ar || target.name}</span></label>)}</div>
          <div className="notify-pagination"><button type="button" className="btn btn-muted" disabled={loading || !offset} onClick={() => setOffset(Math.max(0, offset - 50))}>{tx("السابق", "Previous")}</button><span>{formatNumber(total)} {tx("مستخدم مؤهل", "eligible users")}</span><button type="button" className="btn btn-muted" disabled={loading || offset + 50 >= total} onClick={() => setOffset(offset + 50)}>{tx("التالي", "Next")}</button></div>
        </fieldset>
        <p>{tx(`المحدد: ${formatNumber(userIds.length)} مستخدم، ${formatNumber(sectionIds.length)} قسم.`, `Selected: ${formatNumber(userIds.length)} users, ${formatNumber(sectionIds.length)} sections.`)}</p>
        <p className="cell-sub">{tx("يشمل الإرسال المستخدمين النشطين المخوّلين بفتح الإشعارات وقت الإرسال، دون تكرار. الروابط تظهر حسب صلاحية المستلم.", "Delivery includes active users with notification access at send time, without duplicates. Links respect recipient permissions.")}</p>
        <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> {tx("أؤكد إرسال النص أعلاه إلى المستخدمين والأقسام المحددة", "I confirm sending the text above to the selected users and sections")}</label>
      </fieldset>
      {requestId && !busy && <div className="notify-note warning">{tx("قد يكون الطلب حُفظ بالفعل. أعد المحاولة بالمعرّف نفسه لمنع التكرار.", "This request may already be saved. Retry with the same ID to prevent duplicates.")}</div>}
      <div className="notify-toolbar"><button type="submit" className="btn btn-primary" disabled={busy || !confirmed || (!userIds.length && !sectionIds.length)}>{busy ? tx("جارٍ الحفظ…", "Saving…") : requestId ? tx("إعادة المحاولة نفسها", "Retry same request") : tx("إرسال التنبيه", "Send notification")}</button>
        {requestId && !busy && <button type="button" className="btn btn-muted" onClick={() => { if (window.confirm(tx("قد يكون التنبيه أُرسل. إنهاء المحاولة لا يلغي إرساله. هل تريد المتابعة؟", "The notification may have been sent. Ending this attempt does not undo delivery. Continue?"))) { setRequestId(""); setConfirmed(false); } }}>{tx("إنهاء المحاولة", "End attempt")}</button>}
      </div>
    </div>
  </form>;
}
