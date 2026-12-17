import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Send,
  Settings2,
  Smartphone,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";

import i18n from "../../i18n";
import { api } from "../../lib/app-api";

type Props = {
  sender: boolean;
  adminAccess: boolean;
  whatsappEnabled: boolean;
  onOpenTemplates: () => void;
};

type Section = { id: string; name: string; name_ar: string | null };
type Recipient = {
  id: number;
  name: string;
  name_ar: string | null;
  phone: string | null;
};
type SmsStatus = {
  environment: "production" | "development";
  provider: "taqnyat";
  has_api_key: boolean;
  sender_name: string;
  schema_ready: boolean;
  last_inbound_at: string | null;
};
type SmsMessageRow = {
  id: number;
  direction: "outbound" | "inbound";
  provider: string;
  provider_id: string | null;
  sender_name: string | null;
  recipient_name: string | null;
  phone: string;
  body: string;
  status: string;
  error_code: string | null;
  created_at: string;
};

const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);
const fmt = (value: string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", {
        dateStyle: "medium",
        timeStyle: "short",
        calendar: "gregory",
        timeZone: "Asia/Riyadh",
      }).format(new Date(value))
    : "—";

const smsStatusCopy = (status: string) =>
  ({
    queued: tx("في الانتظار", "Queued"),
    accepted: tx("قبله تقنيات — بانتظار تأكيد التسليم", "Accepted — awaiting DLR"),
    delivered: tx("تم التسليم", "Delivered"),
    received: tx("مستلمة", "Received"),
    failed: tx("فشل", "Failed"),
  }[status] || status);

const smsStatusClass = (status: string) =>
  status === "delivered" || status === "received" ? "good" : status === "failed" ? "bad" : "unknown";

export default function SmsNotificationsPanel({ sender, adminAccess }: Props) {
  const [status, setStatus] = useState<SmsStatus | null>(null);
  const [sections, setSections] = useState<Section[]>([]);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [sectionId, setSectionId] = useState("");
  const [recipientSearch, setRecipientSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [manualPhones, setManualPhones] = useState("");
  const [body, setBody] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [direction, setDirection] = useState<"all" | "outbound" | "inbound">("all");
  const [logSearch, setLogSearch] = useState("");
  const [logOffset, setLogOffset] = useState(0);
  const [messages, setMessages] = useState<SmsMessageRow[]>([]);
  const [messageTotal, setMessageTotal] = useState(0);
  const [reload, setReload] = useState(0);

  const loadStatus = useCallback(async () => {
    try {
      setStatus((await api("/notifications/sms/status")) as SmsStatus);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, reload]);

  useEffect(() => {
    let active = true;
    Promise.all([
      api("/notifications/sections"),
      api(`/notifications/recipients?search=${encodeURIComponent(recipientSearch)}&section_id=${encodeURIComponent(sectionId)}&limit=40&offset=0`),
    ])
      .then(([secRes, recRes]) => {
        if (!active) return;
        setSections(secRes.rows || []);
        setRecipients(recRes.rows || []);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [recipientSearch, sectionId]);

  useEffect(() => {
    let active = true;
    api(
      `/notifications/sms/messages?direction=${direction}&search=${encodeURIComponent(logSearch)}&limit=20&offset=${logOffset}`,
    )
      .then((res) => {
        if (!active) return;
        setMessages(res.rows || []);
        setMessageTotal(res.total || 0);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [direction, logSearch, logOffset, reload]);

  const parsedManualPhones = manualPhones
    .split(/[\s,;،]+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 7);

  const handleSend = async () => {
    if (!sender || !confirmed || !body.trim() || (!selectedIds.length && !parsedManualPhones.length) || sending) return;
    setSending(true);
    setError("");
    setSuccess("");
    try {
      const result = await api("/notifications/sms/send", {
        method: "POST",
        body: JSON.stringify({
          user_ids: selectedIds,
          manual_phones: parsedManualPhones,
          body: body.trim(),
          confirmed: true,
        }),
      });
      setSuccess(
        tx(
          `تم تسليم ${result.sent} رسالة إلى تقنيات (فشل: ${result.failed}).`,
          `Submitted ${result.sent} SMS to Taqnyat (failed: ${result.failed}).`,
        ),
      );
      setBody("");
      setManualPhones("");
      setSelectedIds([]);
      setConfirmed(false);
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const canSubmit = Boolean(
    sender &&
      status?.has_api_key &&
      status?.schema_ready &&
      confirmed &&
      body.trim().length > 0 &&
      (selectedIds.length > 0 || parsedManualPhones.length > 0) &&
      !sending,
  );

  return (
    <>
      <div className="notify-panel-head">
        <div>
          <h3>{tx("الإشعارات النصية (SMS — تقنيات Taqnyat)", "SMS notifications (Taqnyat)")}</h3>
          <small className="cell-sub">
            {tx(
              `اسم المرسل: ${status?.sender_name || "MPBF"} · يتم استقبال حالات التسليم والرسائل الواردة عبر رابط Webhook.`,
              `Sender: ${status?.sender_name || "MPBF"} · Delivery reports and inbound replies arrive via SMS webhook.`,
            )}
          </small>
        </div>
        <div className="notify-toolbar">
          <span className={`notify-tag ${status?.has_api_key ? "good" : "bad"}`}>
            <Smartphone size={14} />
            {status?.has_api_key ? tx("تقنيات مهيأ", "Taqnyat configured") : tx("المفتاح غير مهيأ", "API key missing")}
          </span>
          {adminAccess && (
            <Link href="/admin?tab=notifications-admin&section=connection" className="btn btn-muted">
              <Settings2 size={15} />
              {tx("روابط Webhook والإعدادات", "Webhook URLs & settings")}
            </Link>
          )}
        </div>
      </div>

      <div className="notify-panel-body">
        {error && (
          <div className="error" role="alert" style={{ marginBottom: 14 }}>
            {error}
          </div>
        )}
        {success && (
          <div className="success" role="status" style={{ marginBottom: 14 }}>
            <Check size={16} />
            {success}
          </div>
        )}
        {!sender && (
          <div className="notify-note warning" style={{ marginBottom: 14 }}>
            {tx("لديك صلاحية العرض فقط. الإرسال متاح للأدوار المخوّلة.", "View only. Sending requires an authorized role.")}
          </div>
        )}

        <div className="notify-grid">
          <div className="field">
            <label htmlFor="sms-section">{tx("القسم", "Section")}</label>
            <select
              id="sms-section"
              disabled={sending}
              value={sectionId}
              onChange={(e) => setSectionId(e.target.value)}
            >
              <option value="">{tx("كل الأقسام", "All sections")}</option>
              {sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {i18n.language === "en" ? s.name : s.name_ar || s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sms-manual-phones">{tx("أرقام هواتف إضافية (اختياري)", "Additional phone numbers (optional)")}</label>
            <input
              id="sms-manual-phones"
              type="text"
              dir="ltr"
              disabled={!sender || sending}
              value={manualPhones}
              onChange={(e) => setManualPhones(e.target.value)}
              placeholder="05XXXXXXXX, 9665XXXXXXXX"
            />
          </div>

          <div className="field wide">
            <label htmlFor="sms-recipient-search">{tx("اختيار موظفين", "Select employees")}</label>
            <div className="notify-toolbar">
              <input
                id="sms-recipient-search"
                type="search"
                disabled={sending}
                value={recipientSearch}
                onChange={(e) => setRecipientSearch(e.target.value)}
                placeholder={tx("بحث بالاسم أو اسم المستخدم", "Search name or username")}
              />
              <span className="notify-count-badge">
                {selectedIds.length} {tx("موظف محدد", "selected")}
              </span>
            </div>
            <div className="notify-recipient-list" style={{ maxHeight: 220 }}>
              {recipients.map((r) => (
                <label className="notify-recipient" key={r.id}>
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(r.id)}
                    disabled={!sender || sending || !r.phone}
                    onChange={(e) =>
                      setSelectedIds((ids) => (e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id)))
                    }
                  />
                  <span>
                    <strong>{i18n.language === "en" ? r.name : r.name_ar || r.name}</strong>
                    <small>{r.phone || tx("لا يوجد رقم هاتف", "No phone number")}</small>
                  </span>
                </label>
              ))}
              {!recipients.length && <div className="notify-empty">{tx("لا توجد نتائج.", "No results.")}</div>}
            </div>
          </div>

          <div className="field wide">
            <label htmlFor="sms-body">
              {tx("نص الرسالة النصية", "SMS message text")} ({body.length}/1000)
            </label>
            <textarea
              id="sms-body"
              rows={3}
              maxLength={1000}
              disabled={!sender || sending}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={tx("اكتب نص الرسالة النصية هنا…", "Write the SMS text here…")}
            />
          </div>
        </div>

        <label className="notify-note warning" style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 10 }}>
          <input
            type="checkbox"
            disabled={!sender || sending}
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>
            {tx(
              "أؤكد إرسال هذه الرسالة النصية عبر بوابة تقنيات (Taqnyat) إلى الأرقام المحددة.",
              "I confirm sending this SMS via Taqnyat to the selected recipients.",
            )}
          </span>
        </label>

        <div className="notify-toolbar" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-primary" disabled={!canSubmit} onClick={() => void handleSend()}>
            <Send size={15} />
            {sending ? tx("جارٍ الإرسال…", "Sending…") : tx("إرسال الرسالة النصية", "Send SMS")}
          </button>
        </div>

        <div className="notify-panel" style={{ marginTop: 22 }}>
          <div className="notify-panel-head">
            <h3>{tx("سجل الرسائل النصية (الصادر والوارد)", "SMS log (outbound & inbound)")}</h3>
            <div className="notify-toolbar">
              <select
                aria-label={tx("اتجاه الرسائل النصية", "SMS direction")}
                value={direction}
                onChange={(e) => {
                  setDirection(e.target.value as typeof direction);
                  setLogOffset(0);
                }}
              >
                <option value="all">{tx("الكل", "All")}</option>
                <option value="outbound">{tx("الصادر", "Outbound")}</option>
                <option value="inbound">{tx("الوارد", "Inbound")}</option>
              </select>
              <input
                type="search"
                aria-label={tx("بحث في سجل الرسائل النصية", "Search SMS log")}
                placeholder={tx("بحث بالرقم أو النص", "Search phone or text")}
                value={logSearch}
                onChange={(e) => {
                  setLogSearch(e.target.value);
                  setLogOffset(0);
                }}
              />
              <button
                type="button"
                className="btn btn-muted"
                title={tx("تحديث", "Refresh")}
                aria-label={tx("تحديث", "Refresh")}
                onClick={() => setReload((n) => n + 1)}
              >
                <RefreshCw size={15} />
              </button>
            </div>
          </div>
          <div className="notify-log-list">
            {messages.map((m) => (
              <article className="notify-log-row" key={m.id}>
                <div>
                  <span className={`notify-direction ${m.direction === "inbound" ? "incoming" : "outgoing"}`}>
                    {m.direction === "inbound" ? <ArrowDownLeft size={13} /> : <ArrowUpRight size={13} />}
                    {m.direction === "inbound" ? tx("وارد", "Inbound") : tx("صادر", "Outbound")}
                  </span>
                  <strong style={{ marginTop: 4 }}>{m.recipient_name || m.phone}</strong>
                  <small className="cell-sub" dir="ltr">
                    {m.phone}
                  </small>
                </div>
                <p style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 13 }}>{m.body || "—"}</p>
                <span className={`notify-tag ${smsStatusClass(m.status)}`}>{smsStatusCopy(m.status)}</span>
                <span>
                  <small>{fmt(m.created_at)}</small>
                  {m.error_code && <small className="cell-sub">{m.error_code}</small>}
                </span>
              </article>
            ))}
            {!messages.length && (
              <div className="notify-empty">
                <strong>{tx("لا توجد رسائل نصية مسجلة بعد", "No SMS messages recorded yet")}</strong>
              </div>
            )}
          </div>
          {messageTotal > 20 && (
            <div className="notify-pagination">
              <button
                type="button"
                className="btn btn-muted"
                disabled={!logOffset}
                onClick={() => setLogOffset(Math.max(0, logOffset - 20))}
              >
                <ChevronLeft size={16} />
                {tx("السابق", "Previous")}
              </button>
              <span>
                {logOffset + 1}–{Math.min(logOffset + 20, messageTotal)} / {messageTotal}
              </span>
              <button
                type="button"
                className="btn btn-muted"
                disabled={logOffset + 20 >= messageTotal}
                onClick={() => setLogOffset(logOffset + 20)}
              >
                {tx("التالي", "Next")}
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
