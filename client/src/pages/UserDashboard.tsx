import { AlertCircle, ArrowDownLeft, ArrowUpLeft, Check, FilePlus2, MessageCircle, Send, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import PageHero from "../components/PageHero";
import i18n, { intlLocale, translate, translateError } from "../i18n";
import { NetworkRequestError, resilientFetch } from "../lib/resilient-fetch";
import "./user-dashboard.css";

type Recipient = { id: number; display_name: string | null; display_name_ar: string | null };
type Message = { id: number; sender_id: number; recipient_id: number; sender_name: string; recipient_name: string; body: string; reply_to_id: number | null; created_at: string; read_at: string | null };
type RequestRecord = { id: number; type: "leave" | "permission" | "other"; title: string; details: string; status: "pending" | "approved" | "rejected"; response: string | null; created_at: string; leave_start_date?: string | null; leave_end_date?: string | null };
type Violation = { id: number; title: string; details: string; created_at: string; acknowledged_at: string | null };
type DashboardUser = { id?: number; display_name_ar?: string | null; display_name?: string | null; username?: string | null };

class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const api = async <T,>(path: string, options: RequestInit = {}): Promise<T> => {
  let response: Response;
  try {
    response = await resilientFetch(`/api/self${path}`, {
      credentials: "include",
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
  } catch (cause) {
    if (!(cause instanceof NetworkRequestError)) throw cause;
    const read = ["GET", "HEAD"].includes((options.method ?? "GET").toUpperCase());
    throw new ApiError(translate(read
      ? "تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت ثم أعد تحميل البيانات."
      : "تعذر تأكيد تنفيذ العملية بسبب انقطاع الاتصال. حدّث البيانات قبل تكرارها."), 0, "NETWORK_ERROR");
  }
  const body = await response.json().catch(() => ({})) as { message?: string; code?: string };
  if (!response.ok) throw new ApiError(translateError(body.message || "تعذر تنفيذ الطلب"), response.status, body.code);
  return body as T;
};

const post = (path: string, body: unknown) => api(path, { method: "POST", body: JSON.stringify(body) });
const dateTime = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
}).format(new Date(value));
const requestNames: Record<RequestRecord["type"], string> = { leave: "إجازة", permission: "استئذان", other: "أخرى" };
const requestStatus: Record<RequestRecord["status"], string> = { pending: "قيد المراجعة", approved: "مقبول", rejected: "مرفوض" };
const formatCalendarDate = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium",
  calendar: "gregory",
  timeZone: "Asia/Riyadh",
}).format(new Date(`${value}T12:00:00+03:00`));
const leaveRangeLabel = (start?: string | null, end?: string | null) => {
  if (start && end) return translate("الفترة: {{start}} – {{end}}", { start: formatCalendarDate(start), end: formatCalendarDate(end) });
  if (start) return translate("تبدأ الإجازة في {{date}}", { date: formatCalendarDate(start) });
  if (end) return translate("تنتهي الإجازة في {{date}}", { date: formatCalendarDate(end) });
  return "";
};

export default function UserDashboard({ user }: { user: DashboardUser }) {
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [requests, setRequests] = useState<RequestRecord[]>([]);
  const [violations, setViolations] = useState<Violation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [errorTitle, setErrorTitle] = useState("");
  const [notice, setNotice] = useState("");
  const [recipientId, setRecipientId] = useState("");
  const [messageBody, setMessageBody] = useState("");
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [requestForm, setRequestForm] = useState({ type: "leave" as RequestRecord["type"], title: "", details: "", leave_start_date: "", leave_end_date: "" });
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const loadController = useRef<AbortController | null>(null);

  const load = useCallback(async (quiet = false) => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    if (!quiet) setLoading(true);
    setError(""); setErrorTitle("");
    const results = await Promise.allSettled([
      api<Recipient[]>("/recipients", { signal: controller.signal }),
      api<Message[]>("/messages", { signal: controller.signal }),
      api<RequestRecord[]>("/requests", { signal: controller.signal }),
      api<Violation[]>("/violations", { signal: controller.signal }),
    ]);
    if (controller.signal.aborted) return;
    loadController.current = null;
    const failures: string[] = [];
    let networkFailure = false;
    const apply = <T,>(result: PromiseSettledResult<T>, setValue: (value: T) => void, section: string) => {
      if (result.status === "fulfilled") setValue(result.value);
      else {
        networkFailure ||= result.reason instanceof ApiError &&
          (result.reason.code === "NETWORK_ERROR" || [502, 503, 504].includes(result.reason.status));
        failures.push(`${translate(section)}: ${(result.reason as Error)?.message || translate("تعذر تحميل البيانات")}`);
      }
    };
    apply(results[0], setRecipients, "قائمة المستلمين");
    apply(results[1], setMessages, "الرسائل");
    apply(results[2], setRequests, "الطلبات");
    apply(results[3], setViolations, "المخالفات");
    if (failures.length) setError(results.every(result =>
      result.status === "rejected" && result.reason instanceof ApiError && result.reason.code === "NETWORK_ERROR")
      ? translate("تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت ثم أعد تحميل البيانات.")
      : failures.join(" · "));
    setNeedsReconnect(networkFailure);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    return () => { loadController.current?.abort(); };
  }, [load]);
  useEffect(() => {
    if (!needsReconnect) return;
    const recover = () => {
      if (document.visibilityState !== "hidden" && !loadController.current) void load();
    };
    window.addEventListener("online", recover);
    window.addEventListener("focus", recover);
    document.addEventListener("visibilitychange", recover);
    return () => {
      window.removeEventListener("online", recover);
      window.removeEventListener("focus", recover);
      document.removeEventListener("visibilitychange", recover);
    };
  }, [load, needsReconnect]);

  const sendMessage = async (event: FormEvent) => {
    event.preventDefault();
    if (!recipientId || !messageBody.trim()) return;
    setBusy("message"); setError(""); setErrorTitle(""); setNotice("");
    try {
      await post("/messages", { recipient_id: Number(recipientId), body: messageBody.trim(), ...(replyTo ? { reply_to_id: replyTo } : {}) });
      setMessageBody(""); setReplyTo(null);
      setNotice(translate("تم إرسال الرسالة."));
      await load(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const markRead = async (message: Message) => {
    setBusy(`read-${message.id}`); setError(""); setErrorTitle("");
    try { await post(`/messages/${message.id}/read`, {}); await load(true); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const submitRequest = async (event: FormEvent) => {
    event.preventDefault();
    setError(""); setErrorTitle(""); setNotice("");
    if (requestForm.type === "leave") {
      if (!requestForm.leave_start_date || !requestForm.leave_end_date) {
        setError(translate("أدخل تاريخ بداية ونهاية صحيحين للإجازة."));
        return;
      }
      if (requestForm.leave_start_date > requestForm.leave_end_date) {
        setError(translate("تاريخ نهاية الإجازة يجب أن يكون في يوم البداية أو بعده."));
        return;
      }
    }
    setBusy("request"); setError(""); setErrorTitle(""); setNotice("");
    try {
      await post("/requests", {
        type: requestForm.type,
        title: requestForm.title,
        details: requestForm.details,
        ...(requestForm.type === "leave" ? {
          leave_start_date: requestForm.leave_start_date,
          leave_end_date: requestForm.leave_end_date,
        } : {}),
      });
      setRequestForm({ type: "leave", title: "", details: "", leave_start_date: "", leave_end_date: "" });
      setNotice(translate("تم إرسال الطلب إلى الإدارة."));
      await load(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const acknowledge = async (violation: Violation) => {
    setBusy(`violation-${violation.id}`); setError(""); setErrorTitle(""); setNotice("");
    try {
      await post(`/violations/${violation.id}/ack`, {});
      setNotice(translate("تم تأكيد الاطلاع على المخالفة."));
      await load(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const displayName = (i18n.language === "en" ? user.display_name || user.display_name_ar : user.display_name_ar || user.display_name) || user.username || translate("زميل");

  return (
    <div className="self-page" dir={document.documentElement.dir}>
      <PageHero kicker={translate("مساحة الموظف · {{name}}", { name: displayName })} title={translate("لوحة المستخدم")} description="تابع يومك وسجلاتك وتواصل مع فريقك من مكان واحد." onRefresh={() => void load()} refreshing={loading || !!busy} />

      {error && <div className="self-alert self-alert-error" role="alert"><AlertCircle size={18} /><div className="self-alert-copy">{errorTitle ? <strong>{errorTitle}</strong> : null}<span>{error}</span>{needsReconnect && <button type="button" className="btn btn-muted" disabled={loading || !!busy} onClick={() => void load()}>{translate("إعادة المحاولة")}</button>}</div></div>}
      {notice && <div className="self-alert self-alert-success" role="status"><Check size={18} /><span>{notice}</span></div>}

      <div className="self-summary" aria-label={translate("إحصاءاتك الشخصية")}>
        <div className="self-summary-item"><span>{translate("الرسائل غير المقروءة")}</span><strong>{messages.filter((message) => message.recipient_id === user.id && !message.read_at).length}</strong></div>
        <div className="self-summary-item"><span>{translate("طلبات قيد المراجعة")}</span><strong>{requests.filter((request) => request.status === "pending").length}</strong></div>
        <div className="self-summary-item"><span>{translate("مخالفات بانتظار الاطلاع")}</span><strong>{violations.filter((violation) => !violation.acknowledged_at).length}</strong></div>
      </div>

      <div className="self-columns">
        <section className="self-panel self-request-panel" id="self-request-panel">
          <div className="self-panel-heading"><div><span className="self-section-kicker"><MessageCircle size={15} />{" "}{translate("تواصل الفريق")}</span><h3>{translate("الرسائل الداخلية")}</h3></div><span className="self-count">{messages.length}</span></div>
          <form className="self-form" onSubmit={sendMessage}>
            <div className="self-field">
              <label htmlFor="self-recipient">{translate("إلى")}</label>
              <select id="self-recipient" value={recipientId} onChange={(event) => setRecipientId(event.target.value)} required>
                <option value="">{translate("اختر مستلمًا")}</option>
                {recipients.map((recipient) => <option key={recipient.id} value={recipient.id}>{(i18n.language === "en" ? recipient.display_name || recipient.display_name_ar : recipient.display_name_ar || recipient.display_name) || `${translate("مستخدم")} ${recipient.id}`}</option>)}
              </select>
            </div>
            {replyTo && <div className="self-replying">{translate("الرد على رسالة #")}{replyTo}<button type="button" onClick={() => setReplyTo(null)}>{translate("إلغاء")}</button></div>}
            <label className="self-field" htmlFor="self-message"><span>{translate("الرسالة")}</span><textarea id="self-message" value={messageBody} onChange={(event) => setMessageBody(event.target.value)} rows={3} maxLength={5000} placeholder={translate("اكتب رسالتك هنا…")} required /></label>
            <button className="self-submit" type="submit" disabled={busy === "message" || !recipientId || !messageBody.trim()}><Send size={16} />{busy === "message" ? translate("جارٍ الإرسال…") : translate("إرسال الرسالة")}</button>
          </form>
          <div className="self-list">
            {loading && !messages.length ? <div className="self-empty">{translate("جارٍ تحميل الرسائل…")}</div> : !messages.length ? <div className="self-empty">{translate("لا توجد رسائل بعد.")}</div> : messages.map((message) => (
              <article className={`self-message ${!message.read_at && message.recipient_id === user.id ? "is-unread" : ""}`} key={message.id}>
                <div className="self-message-top"><strong>{message.sender_id === user.id ? <><ArrowUpLeft size={13} />{" "}{translate("إلى")}{" "}{message.recipient_name}</> : <><ArrowDownLeft size={13} />{" "}{translate("من")}{" "}{message.sender_name}</>}</strong><time dateTime={message.created_at}>{dateTime(message.created_at)}</time></div>
                {message.reply_to_id && <small className="self-reply-reference">{translate("رد على رسالة سابقة")}</small>}
                <p>{message.body}</p>
                <div className="self-message-actions">
                  <button type="button" onClick={() => { setReplyTo(message.id); if (message.sender_id !== user.id) setRecipientId(String(message.sender_id)); else setRecipientId(String(message.recipient_id)); }}><MessageCircle size={13} />{" "}{translate("رد")}</button>
                  {message.recipient_id === user.id && !message.read_at && <button type="button" disabled={busy === `read-${message.id}`} onClick={() => void markRead(message)}><Check size={13} /> {busy === `read-${message.id}` ? translate("جارٍ الحفظ…") : translate("تحديد كمقروءة")}</button>}
                  {message.read_at && message.sender_id === user.id && <small>{translate("قُرئت")}{" "}{dateTime(message.read_at)}</small>}
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="self-panel">
          <div className="self-panel-heading"><div><span className="self-section-kicker"><FilePlus2 size={15} />{" "}{translate("خدمات الموظفين")}</span><h3>{translate("طلب إداري")}</h3></div></div>
          <form className="self-form" onSubmit={submitRequest}>
            <div className="self-form-grid">
              <div className="self-field"><label htmlFor="self-request-type">{translate("نوع الطلب")}</label><select id="self-request-type" value={requestForm.type} onChange={(event) => setRequestForm({ ...requestForm, type: event.target.value as RequestRecord["type"] })}><option value="leave">{translate("إجازة")}</option><option value="permission">{translate("استئذان")}</option><option value="other">{translate("أخرى")}</option></select></div>
              <div className="self-field"><label htmlFor="self-request-title">{translate("العنوان")}</label><input id="self-request-title" value={requestForm.title} maxLength={200} onChange={(event) => setRequestForm({ ...requestForm, title: event.target.value })} required /></div>
            </div>
            {requestForm.type === "leave" && <div className="self-leave-date-fields">
              <label className="self-field" htmlFor="self-request-leave-start"><span>{translate("بداية الإجازة")}</span><input id="self-request-leave-start" type="date" value={requestForm.leave_start_date} max={requestForm.leave_end_date || undefined} onChange={(event) => setRequestForm({ ...requestForm, leave_start_date: event.target.value })} required /></label>
              <label className="self-field" htmlFor="self-request-leave-end"><span>{translate("نهاية الإجازة")}</span><input id="self-request-leave-end" type="date" value={requestForm.leave_end_date} min={requestForm.leave_start_date || undefined} onChange={(event) => setRequestForm({ ...requestForm, leave_end_date: event.target.value })} required /></label>
            </div>}
            <label className="self-field" htmlFor="self-request-details"><span>{translate("التفاصيل")}</span><textarea id="self-request-details" value={requestForm.details} onChange={(event) => setRequestForm({ ...requestForm, details: event.target.value })} rows={3} maxLength={5000} required /></label>
            <button className="self-submit" type="submit" disabled={busy === "request"}><Send size={16} />{busy === "request" ? translate("جارٍ الإرسال…") : translate("إرسال الطلب")}</button>
          </form>
          <div className="self-list">
            {!requests.length ? <div className="self-empty">{translate("لم ترسل أي طلبات حتى الآن.")}</div> : requests.map((request) => <article className="self-request" key={request.id}>
              <div className="self-request-top"><span className={`self-status status-${request.status}`}>{translate(requestStatus[request.status] || "قيد المراجعة")}</span><small>{translate(requestNames[request.type])} · {dateTime(request.created_at)}</small></div>
              <h4>{request.title}</h4><p>{request.details}</p>
              {request.type === "leave" && (request.leave_start_date || request.leave_end_date) && <small className="self-request-leave-range">{leaveRangeLabel(request.leave_start_date, request.leave_end_date)}</small>}
              {request.response && <div className="self-response"><strong>{translate("رد الإدارة")}</strong><p>{request.response}</p></div>}
            </article>)}
          </div>
        </section>
      </div>

      <section className="self-panel">
        <div className="self-panel-heading"><div><span className="self-section-kicker"><ShieldAlert size={15} />{" "}{translate("المتابعة الإدارية")}</span><h3>{translate("المخالفات")}</h3></div><span className="self-count">{violations.length}</span></div>
        {!violations.length ? <div className="self-empty">{translate("لا توجد مخالفات مسجلة.")}</div> : <div className="self-violation-list">
          {violations.map((violation) => <article className="self-violation" key={violation.id}>
            <div className="self-violation-mark"><ShieldAlert size={19} /></div>
            <div className="self-violation-content"><div className="self-violation-top"><strong>{violation.title}</strong><time dateTime={violation.created_at}>{dateTime(violation.created_at)}</time></div><p>{violation.details}</p></div>
            {violation.acknowledged_at
              ? <span className="self-acknowledged"><Check size={14} />{" "}{translate("تم الاطلاع")}{" "}{dateTime(violation.acknowledged_at)}</span>
              : <button className="self-ack-btn" type="button" disabled={busy === `violation-${violation.id}`} onClick={() => void acknowledge(violation)}>{busy === `violation-${violation.id}` ? translate("جارٍ الحفظ…") : translate("تأكيد الاطلاع")}</button>}
          </article>)}
        </div>}
      </section>
    </div>
  );
}
