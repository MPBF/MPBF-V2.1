import {
  Activity,
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileCheck2,
  MessagesSquare,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";

import { WHATSAPP_PERMISSIONS } from "../../../shared/internal-notifications";
import {
  NOTIFICATION_VARIABLES,
  variableAllowed,
  type NotificationVariableValue,
} from "../../../shared/notification-variables";
import {
  MESSAGE_STATUSES,
  type NotificationMessage,
  type NotificationOverview,
  type NotificationRecipient,
  type NotificationSettings,
  type WhatsAppTemplate,
} from "../../../shared/notifications";
import i18n from "../i18n";
import { api } from "../lib/app-api";

import InternalNotifications from "./notifications/InternalNotifications";
import VariableValueFields from "./notifications/VariableValueFields";
import WhatsAppArchive from "./notifications/WhatsAppArchive";

import "./notifications.css";

type Props = { user: { id?: number; permissions?: string[] } };
type Section = { id: string; name: string; name_ar: string | null };
type PreviewRecipient = {
  id: number;
  name: string;
  name_ar?: string | null;
  phone: string;
  eligible: boolean;
  reason: string | null;
  body: string;
  parameters: string[];
};
type MessagePreview = {
  body: string;
  recipients: PreviewRecipient[];
  template_name: string;
  language: string;
  preview_token: string;
};
type NotifyTab = "internal" | "sms" | "whatsapp-templates" | "whatsapp-free-inbound";

const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);
const canDo = (user: Props["user"], permissions: string[]) =>
  permissions.some((p) => user.permissions?.includes("*") || user.permissions?.includes(p));
const fmt = (value: string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", {
        dateStyle: "medium",
        timeStyle: "short",
        calendar: "gregory",
        timeZone: "Asia/Riyadh",
      }).format(new Date(value))
    : "—";

const statusCopy = (status: string) =>
  ({
    queued: tx("في قائمة الانتظار", "Queued"),
    sending: tx("جارٍ الإرسال", "Sending"),
    accepted: tx("قبله المزود — لم يتأكد التسليم", "Accepted — delivery unconfirmed"),
    sent: tx("أُرسل للشبكة", "Sent to network"),
    delivered: tx("تم التسليم", "Delivered"),
    read: tx("تمت القراءة", "Read"),
    failed: tx("فشل", "Failed"),
    unknown: tx("غير معروفة — للمراجعة", "Unknown — review required"),
    cancelled: tx("أُلغي", "Cancelled"),
  }[status] || tx("حالة غير معروفة", "Unknown status"));

const statusClass = (status: string) =>
  ["delivered", "read", "sent"].includes(status)
    ? "good"
    : status === "failed"
      ? "bad"
      : status === "unknown"
        ? "unknown"
        : "";

const manualValueValid = (kind: string | undefined, value: string) => {
  if (!value.trim()) return false;
  if (kind === "number") return Number.isFinite(Number(value));
  if (kind === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00`));
  if (kind === "time") return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (kind === "duration") return /^\d{1,3}:[0-5]\d$/.test(value);
  return true;
};

const initialVariableValues = (template?: WhatsAppTemplate) =>
  (template?.variable_mapping?.sources || []).map((source) => {
    const definition = NOTIFICATION_VARIABLES.find((item) => item.key === source);
    return definition?.record
      ? { mode: "record" as const, value: "" }
      : definition?.group === "custom"
        ? { mode: "manual" as const, value: "" }
        : { mode: "auto" as const };
  });

const eligibilityReasonCopy = (reason: string | null) => {
  if (reason === "MISSING_PARAMETER_DATA") return tx("بيانات المصدر المختار غير متوفرة لهذا الموظف.", "Selected source data is missing for this employee.");
  if (reason === "INVALID_PARAMETER_DATA") return tx("بيانات المصدر المختار غير صالحة لهذا القالب.", "Selected source data is invalid for this template.");
  if (reason === "USER_NOT_FOUND") return tx("الموظف غير موجود.", "Employee not found.");
  if (reason === "USER_INACTIVE") return tx("حساب الموظف غير نشط.", "Employee account is inactive.");
  if (reason === "INVALID_PHONE") return tx("رقم هاتف الموظف غير صالح.", "Employee phone number is invalid.");
  if (reason === "CONSENT_REQUIRED") return tx("تلزم موافقة مسجلة على رقم الهاتف الحالي.", "Recorded consent for the current phone number is required.");
  if (reason === "AMBIGUOUS_ATTENDANCE") return tx("تعذر تحديد سجل حضور واحد لهذا التاريخ.", "More than one attendance record matches this date.");
  return tx("غير مؤهل للإرسال.", "Not eligible to send.");
};

export default function NotificationsPage({ user }: Props) {
  const whatsapp = canDo(user, [...WHATSAPP_PERMISSIONS]);
  const manager = canDo(user, ["manage_whatsapp", "admin"]);
  const adminAccess = canDo(user, ["manage_whatsapp", "manage_alerts", "admin"]);
  const sender = canDo(user, ["send_notifications", "manage_whatsapp", "admin"]);

  const [tab, setTab] = useState<NotifyTab>("internal");
  const [overview, setOverview] = useState<NotificationOverview | null>(null);
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [messages, setMessages] = useState<NotificationMessage[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const [search, setSearch] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [sections, setSections] = useState<Section[]>([]);
  const [recipients, setRecipients] = useState<NotificationRecipient[]>([]);
  const [recipientTotal, setRecipientTotal] = useState(0);
  const [recipientOffset, setRecipientOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [category, setCategory] = useState<"administrative" | "account">("administrative");
  const [variableValues, setVariableValues] = useState<NotificationVariableValue[]>([]);
  const [preview, setPreview] = useState<MessagePreview | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [sendPending, setSendPending] = useState(false);
  const previewVersion = useRef(0);
  const [confirmed, setConfirmed] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [sendMessage, setSendMessage] = useState("");

  const [showRecentLog, setShowRecentLog] = useState(false);
  const [messageStatus, setMessageStatus] = useState("");
  const [messageSearch, setMessageSearch] = useState("");
  const [messageOffset, setMessageOffset] = useState(0);
  const [messageTotal, setMessageTotal] = useState(0);

  const isWhatsAppTab = tab === "whatsapp-templates" || tab === "whatsapp-free-inbound";

  const loadOverview = useCallback(async () => {
    if (!whatsapp || !isWhatsAppTab) return;
    setError("");
    const [overviewResult, settingsResult, templatesResult] = await Promise.allSettled([
      api("/notifications/overview"),
      api("/notifications/settings"),
      api("/notifications/templates"),
    ]);
    if (overviewResult.status === "fulfilled") setOverview(overviewResult.value as NotificationOverview);
    else setError((overviewResult.reason as Error).message || tx("تعذر تحميل ملخص الإشعارات", "Could not load notification overview"));
    if (settingsResult.status === "fulfilled") setSettings(settingsResult.value as NotificationSettings);
    else setError((settingsResult.reason as Error).message || tx("تعذر تحميل الإعدادات", "Could not load settings"));
    if (templatesResult.status === "fulfilled") setTemplates((templatesResult.value.rows || []) as WhatsAppTemplate[]);
    else setError((templatesResult.reason as Error).message || tx("تعذر تحميل القوالب", "Could not load templates"));
  }, [whatsapp, isWhatsAppTab]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refresh]);

  useEffect(() => {
    if (!whatsapp || tab !== "whatsapp-templates") return;
    let active = true;
    Promise.all([
      api("/notifications/sections"),
      api(
        `/notifications/recipients?search=${encodeURIComponent(search)}&section_id=${encodeURIComponent(sectionId)}&limit=50&offset=${recipientOffset}`,
      ),
    ])
      .then(([sectionResult, recipientResult]) => {
        if (!active) return;
        setSections(sectionResult.rows || []);
        setRecipients(recipientResult.rows || []);
        setRecipientTotal(recipientResult.total || 0);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [whatsapp, tab, search, sectionId, recipientOffset, refresh]);

  useEffect(() => {
    if (!whatsapp || tab !== "whatsapp-templates" || !showRecentLog) return;
    let active = true;
    const fetchRecent = () =>
      api(
        `/notifications/messages?status=${encodeURIComponent(messageStatus)}&search=${encodeURIComponent(messageSearch)}&limit=15&offset=${messageOffset}`,
      )
        .then((result) => {
          if (!active) return;
          setMessages(result.rows || []);
          setMessageTotal(result.total || 0);
        })
        .catch((e) => {
          if (active) setError((e as Error).message);
        });
    void fetchRecent();
    const timer = window.setInterval(() => void fetchRecent(), 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [whatsapp, tab, showRecentLog, messageStatus, messageSearch, messageOffset, refresh]);

  const approvedTemplates = useMemo(
    () => templates.filter((item) => item.status.toLowerCase() === "approved" && item.supported),
    [templates],
  );
  const selectedTemplate = templates.find((item) => String(item.id) === templateId);
  const bindingKey = selectedTemplate
    ? JSON.stringify([selectedTemplate.id, selectedTemplate.revision, selectedTemplate.status, selectedTemplate.variable_mapping])
    : "";

  useEffect(() => {
    setVariableValues(initialVariableValues(selectedTemplate));
    previewVersion.current += 1;
    setPreviewPending(false);
    setPreview(null);
    setConfirmed(false);
    setRequestId("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindingKey]);

  const eligiblePreviewCount = preview?.recipients.filter((recipient) => recipient.eligible).length ?? 0;
  const mappedSources = selectedTemplate?.variable_mapping?.sources || [];
  const mappingRequired = Boolean(selectedTemplate?.parameter_count);
  const mappingReady = Boolean(
    selectedTemplate &&
      (!mappingRequired ||
        (selectedTemplate.variable_mapping?.valid &&
          selectedTemplate.variable_mapping.template_signature === selectedTemplate.template_signature &&
          mappedSources.length === selectedTemplate.parameter_count)),
  );
  const valuesComplete = Boolean(
    selectedTemplate &&
      variableValues.length === selectedTemplate.parameter_count &&
      variableValues.every((value, index) => {
        if (value.mode === "auto") return true;
        const definition = NOTIFICATION_VARIABLES.find((item) => item.key === mappedSources[index]);
        return Boolean(
          value.value && (value.mode === "record" ? value.value.trim() : manualValueValid(definition?.kind, value.value)),
        );
      }) &&
      mappedSources.every((source) => {
        const definition = NOTIFICATION_VARIABLES.find((item) => item.key === source);
        return Boolean(definition && variableAllowed(definition, user.permissions || []));
      }),
  );
  const parametersComplete = Boolean(mappingReady && valuesComplete);
  const previewReady = Boolean(
    preview &&
      preview.recipients.length === selectedIds.length &&
      Boolean(preview.preview_token) &&
      preview.recipients.every((recipient) => selectedIds.includes(recipient.id)) &&
      eligiblePreviewCount === selectedIds.length &&
      parametersComplete,
  );

  const resetIntent = () => {
    previewVersion.current += 1;
    setPreviewPending(false);
    setPreview(null);
    setConfirmed(false);
    setRequestId("");
    setSendMessage("");
  };

  const loadPreview = async () => {
    setError("");
    setPreview(null);
    setConfirmed(false);
    setSendMessage("");
    if (!selectedTemplate || !selectedTemplate.supported || selectedTemplate.status.toLowerCase() !== "approved") {
      setError(tx("اختر قالباً نصياً معتمداً ومدعوماً.", "Choose an approved, supported text template."));
      return;
    }
    if (!selectedIds.length) {
      setError(tx("اختر مستلماً واحداً على الأقل.", "Select at least one recipient."));
      return;
    }
    if (!mappingReady) {
      setError(tx("عيّن مصادر المتغيرات لهذا القالب في إدارة الإشعارات والاتصالات أولاً.", "Assign variable sources for this template in Notifications & Communications Management first."));
      return;
    }
    if (!valuesComplete) {
      setError(tx("أكمل القيم المطلوبة وتحقق من صلاحيات مصادر المتغيرات.", "Complete required values and check permissions for each variable source."));
      return;
    }
    const version = ++previewVersion.current;
    setPreviewPending(true);
    try {
      const payload: Record<string, unknown> = {
        template_id: selectedTemplate.id,
        template_revision: selectedTemplate.revision,
        user_ids: selectedIds,
        category,
        parameters: [],
        variable_values: variableValues,
      };
      if (selectedTemplate.parameter_count) payload.mapping_revision = selectedTemplate.variable_mapping?.revision;
      const result = await api("/notifications/messages/preview", { method: "POST", body: JSON.stringify(payload) });
      if (version === previewVersion.current) setPreview(result as MessagePreview);
    } catch (e) {
      if (version === previewVersion.current) setError((e as Error).message);
    } finally {
      if (version === previewVersion.current) setPreviewPending(false);
    }
  };

  const send = async () => {
    if (!sender || !settings?.enabled || !confirmed || !previewReady || !preview || !selectedTemplate || sendPending) return;
    const id = requestId || crypto.randomUUID();
    setRequestId(id);
    setBusy(true);
    setSendPending(true);
    setError("");
    setSendMessage("");
    try {
      const payload: Record<string, unknown> = {
        request_id: id,
        template_id: selectedTemplate.id,
        template_revision: selectedTemplate.revision,
        user_ids: selectedIds,
        category,
        parameters: [],
        variable_values: variableValues,
        confirmed: true,
        preview_token: preview.preview_token,
      };
      if (selectedTemplate.parameter_count) payload.mapping_revision = selectedTemplate.variable_mapping?.revision;
      const result = await api("/notifications/messages", { method: "POST", body: JSON.stringify(payload) });
      setSendMessage(
        result.duplicate
          ? tx("هذا الطلب مسجل مسبقاً؛ لم تُنشأ دفعة جديدة.", "This intent was already recorded; no new batch was created.")
          : tx(
              `تمت إضافة ${result.queued} رسالة إلى قائمة الانتظار. القبول لا يعني التسليم.`,
              `${result.queued} messages queued. Provider acceptance is not delivery.`,
            ),
      );
      setRequestId("");
      setConfirmed(false);
      setPreview(null);
      setSelectedIds([]);
      setRefresh((n) => n + 1);
    } catch (e) {
      if ((e as Error & { code?: string }).code === "PREVIEW_REQUIRED") {
        resetIntent();
        setError(
          tx(
            "تغيرت بيانات المعاينة أو انتهت صلاحيتها؛ لم تُجدول أي رسالة. أعد المعاينة ثم أكد الإرسال.",
            "Preview data changed or expired; no messages were queued. Preview again before confirming send.",
          ),
        );
      } else {
        setError(
          `${(e as Error).message} ${tx("أعد المحاولة للطلب نفسه فقط؛ لن يتغير معرّف الطلب.", "Retry this same intent only; its request ID is retained.")}`,
        );
      }
    } finally {
      setBusy(false);
      setSendPending(false);
    }
  };

  const tabs: readonly (readonly [NotifyTab, string, typeof Bell])[] = [
    ["internal", tx("الإشعارات الداخلية", "Internal notifications"), Bell],
    ["sms", tx("الإشعارات النصية (SMS)", "SMS notifications"), Smartphone],
    ...(whatsapp
      ? ([
          ["whatsapp-templates", tx("قوالب الواتساب", "WhatsApp templates"), FileCheck2],
          ["whatsapp-free-inbound", tx("رسائل الواتساب الحرة والواردة", "WhatsApp free & inbound"), MessagesSquare],
        ] as const)
      : []),
  ];

  return (
    <div className="notify-page">
      <header className="notify-hero">
        <div className="notify-hero-copy">
          <div className="eyebrow">{tx("مركز التواصل والتنبيهات التشغيلية", "OPERATIONS MESSAGING & ALERTS")}</div>
          <h2>{tx("مركز الإشعارات", "Notifications center")}</h2>
          <p>
            {tx(
              "مساحة موحدة للإشعارات الداخلية والرسائل النصية وقوالب ورسائل واتساب حسب الصلاحيات.",
              "Unified workspace for internal notifications, SMS, and WhatsApp templates & inbound messages.",
            )}
          </p>
        </div>
        <div className="notify-hero-actions">
          {adminAccess && (
            <Link href="/admin?tab=notifications-admin" className="btn btn-muted notify-admin-shortcut">
              <Settings2 size={16} aria-hidden="true" />
              <span>{tx("إدارة الإشعارات والاتصالات", "Notifications & Comms Admin")}</span>
            </Link>
          )}
          <div className="notify-hero-mark" aria-hidden="true">
            <Bell size={28} />
          </div>
        </div>
      </header>

      {error && (
        <div className="error" role="alert">
          {error}
          <button className="btn btn-plain" type="button" onClick={() => setRefresh((n) => n + 1)}>
            {tx("إعادة المحاولة", "Retry")}
          </button>
        </div>
      )}

      {isWhatsAppTab &&
        (overview ? (
          <section className="notify-summary" aria-label={tx("ملخص واتساب", "WhatsApp summary")}>
            {[
              [tx("إجمالي الرسائل", "Total messages"), overview.total],
              [tx("موافقات الموظفين", "Consented staff"), overview.opted_in_users],
              [tx("القوالب المعتمدة", "Approved templates"), overview.approved_templates],
              [tx("في الانتظار", "Queued"), overview.counts.queued || 0],
              [tx("تم التسليم", "Delivered"), overview.counts.delivered || 0],
            ].map(([label, value]) => (
              <div className="notify-metric" key={String(label)}>
                <span>{label}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </section>
        ) : (
          <div className="notify-skeleton" aria-label={tx("جارٍ التحميل", "Loading")}>
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        ))}

      <div className="notify-tabs" role="tablist" aria-label={tx("تبويبات مركز الإشعارات", "Notification center tabs")}>
        {tabs.map(([id, label, Icon]) => (
          <button
            type="button"
            key={id}
            role="tab"
            id={`notify-tab-${id}`}
            aria-controls={`notify-panel-${id}`}
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <section
        className="notify-panel"
        id={`notify-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`notify-tab-${tab}`}
      >
        {tab === "internal" && (
          <InternalNotifications key={`${user.id}:${JSON.stringify(user.permissions)}`} user={user} />
        )}

        {tab === "sms" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("الإشعارات النصية (SMS)", "SMS notifications")}</h3>
                <small className="cell-sub">{tx("إرسال التنبيهات القصيرة عبر بوابة الرسائل النصية.", "Short text alerts via SMS gateway.")}</small>
              </div>
              <span className="notify-tag unknown">{tx("غير مفعّلة حالياً", "Currently inactive")}</span>
            </div>
            <div className="notify-panel-body">
              <div className="notify-channel-placeholder">
                <div className="notify-channel-placeholder-icon" aria-hidden="true">
                  <Smartphone size={28} />
                </div>
                <div className="notify-channel-placeholder-copy">
                  <h4>{tx("قناة الرسائل النصية غير مفعّلة بعد", "SMS channel is not enabled yet")}</h4>
                  <p>
                    {tx(
                      "هذه المساحة مخصصة لإرسال ومتابعة الرسائل النصية القصيرة. لتفعيلها، يلزم ربط مزود الخدمة واعتماد الإرسال الخارجي من إدارة الإشعارات والاتصالات.",
                      "This tab is ready for outbound SMS alerts and tracking. To activate it, configure an SMS gateway and approve outbound sending in Administration.",
                    )}
                  </p>
                  <div className="notify-toolbar" style={{ marginTop: 12 }}>
                    {adminAccess && (
                      <Link href="/admin?tab=notifications-admin&section=connection" className="btn btn-muted">
                        <Settings2 size={15} />
                        {tx("فتح إدارة الإشعارات والاتصالات", "Open Notifications & Comms Admin")}
                      </Link>
                    )}
                    {whatsapp && (
                      <button type="button" className="btn btn-primary" onClick={() => setTab("whatsapp-templates")}>
                        <FileCheck2 size={15} />
                        {tx("استخدام قوالب الواتساب", "Use WhatsApp templates")}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        {tab === "whatsapp-templates" && whatsapp && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("إرسال رسائل بقوالب الواتساب المعتمدة", "Send approved WhatsApp template messages")}</h3>
                <small className="cell-sub">
                  {tx("اختر قالباً معتمداً من Meta وعاين الرسالة قبل تأكيد الإرسال.", "Select a Meta-approved template and preview eligibility before sending.")}
                </small>
              </div>
              <div className="notify-toolbar">
                <span className={`notify-tag ${settings?.enabled ? "good" : "bad"}`}>
                  <ShieldCheck size={14} />
                  {settings?.enabled ? tx("الإرسال مفعّل", "Sending enabled") : tx("الإرسال متوقف", "Sending disabled")}
                </span>
                {adminAccess && (
                  <Link href="/admin?tab=notifications-admin&section=templates" className="btn btn-muted">
                    <Settings2 size={15} />
                    {tx("إدارة القوالب", "Manage templates")}
                  </Link>
                )}
              </div>
            </div>
            <div className="notify-panel-body">
              {!sender && (
                <div className="notify-note warning" style={{ marginBottom: 14 }}>
                  {tx("لديك صلاحية العرض فقط. الإرسال متاح للأدوار المخوّلة.", "View only. Sending requires an authorized role.")}
                </div>
              )}

              <div className="notify-grid">
                <div className="field wide">
                  <label htmlFor="notify-template">{tx("القالب المعتمد", "Approved template")}</label>
                  <select
                    id="notify-template"
                    disabled={sendPending}
                    value={templateId}
                    onChange={(e) => {
                      setTemplateId(e.target.value);
                      resetIntent();
                      const t = templates.find((x) => String(x.id) === e.target.value);
                      setVariableValues(initialVariableValues(t));
                    }}
                  >
                    <option value="">{tx("اختر قالباً معتمداً", "Choose an approved template")}</option>
                    {approvedTemplates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} · {t.language} · {t.category}
                      </option>
                    ))}
                  </select>
                  {selectedTemplate?.body && (
                    <div className="notify-note" style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>
                      {selectedTemplate.body}
                    </div>
                  )}
                  {selectedTemplate && selectedTemplate.parameter_count > 0 && !mappingReady && (
                    <div className="notify-note warning notify-mapping-prompt" role="status">
                      <span>
                        {tx(
                          "لم تُسند مصادر متغيرات هذا القالب أو تغيرت بنيته. أكمل الربط من إدارة الإشعارات والاتصالات أولاً.",
                          "This template's variable sources are not mapped yet. Assign them in Administration first.",
                        )}
                      </span>
                      {adminAccess && (
                        <Link href="/admin?tab=notifications-admin&section=templates" className="btn btn-muted">
                          <Settings2 size={14} />
                          {tx("فتح إدارة القوالب", "Open template management")}
                        </Link>
                      )}
                    </div>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="notify-category">{tx("تصنيف الرسالة", "Message category")}</label>
                  <select
                    id="notify-category"
                    disabled={sendPending}
                    value={category}
                    onChange={(e) => {
                      setCategory(e.target.value as typeof category);
                      resetIntent();
                    }}
                  >
                    <option value="administrative">{tx("إدارية", "Administrative")}</option>
                    <option value="account">{tx("الحساب", "Account")}</option>
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="notify-section">{tx("القسم", "Section")}</label>
                  <select
                    id="notify-section"
                    disabled={sendPending}
                    value={sectionId}
                    onChange={(e) => {
                      setSectionId(e.target.value);
                      setRecipientOffset(0);
                      setSelectedIds([]);
                      resetIntent();
                    }}
                  >
                    <option value="">{tx("كل الأقسام", "All sections")}</option>
                    {sections.map((section) => (
                      <option key={section.id} value={section.id}>
                        {i18n.language === "en" ? section.name : section.name_ar || section.name}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedTemplate && mappingReady && (
                  <div className="field wide">
                    <VariableValueFields
                      template={selectedTemplate}
                      values={variableValues}
                      permissions={user.permissions || []}
                      disabled={sendPending}
                      onChange={(values) => {
                        setVariableValues(values);
                        resetIntent();
                      }}
                    />
                  </div>
                )}

                <div className="field wide">
                  <label htmlFor="recipient-search">{tx("اختيار المستلمين (بموافقة مسجلة)", "Select consented recipients")}</label>
                  <div className="notify-toolbar">
                    <input
                      id="recipient-search"
                      type="search"
                      disabled={sendPending}
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setRecipientOffset(0);
                        resetIntent();
                      }}
                      placeholder={tx("بحث بالاسم أو اسم المستخدم", "Search name or username")}
                    />
                    <span className="notify-count-badge">
                      {selectedIds.length} {tx("محدد", "selected")} · {recipientTotal} {tx("نتيجة", "results")}
                    </span>
                  </div>
                  <div className="notify-recipient-list" aria-label={tx("المستلمون", "Recipients")}>
                    {recipients.map((r) => (
                      <label className="notify-recipient" key={r.id}>
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(r.id)}
                          disabled={sendPending || !r.consented || !r.phone}
                          onChange={(e) => {
                            setSelectedIds((ids) =>
                              e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id),
                            );
                            resetIntent();
                          }}
                        />
                        <span>
                          <strong>{i18n.language === "en" ? r.name : r.name_ar || r.name}</strong>
                          <small>{r.phone || tx("لا يوجد رقم هاتف", "No phone number")}</small>
                        </span>
                        <span className={`notify-tag ${r.consented ? "good" : "bad"}`}>
                          {r.consented ? tx("موافقة مسجلة", "Consented") : tx("لا توجد موافقة", "No consent")}
                        </span>
                      </label>
                    ))}
                    {!recipients.length && (
                      <div className="notify-empty">
                        <strong>{tx("لا يوجد مستلم مطابق", "No matching recipients")}</strong>
                        {tx("يلزم رقم هاتف وموافقة مسجلة من إدارة الإشعارات والاتصالات.", "A phone number and recorded consent in Administration are required.")}
                      </div>
                    )}
                  </div>
                  <div className="notify-pagination">
                    <button
                      type="button"
                      className="btn btn-muted"
                      disabled={sendPending || !recipientOffset}
                      onClick={() => setRecipientOffset(Math.max(0, recipientOffset - 50))}
                    >
                      <ChevronLeft size={16} />
                      {tx("السابق", "Previous")}
                    </button>
                    <span>
                      {recipientTotal ? recipientOffset + 1 : 0}–{Math.min(recipientOffset + 50, recipientTotal)} / {recipientTotal}
                    </span>
                    <button
                      type="button"
                      className="btn btn-muted"
                      disabled={sendPending || recipientOffset + 50 >= recipientTotal}
                      onClick={() => setRecipientOffset(recipientOffset + 50)}
                    >
                      {tx("التالي", "Next")}
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="notify-toolbar" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || previewPending || sendPending || !sender || !selectedTemplate || !selectedIds.length || !parametersComplete}
                  onClick={() => void loadPreview()}
                >
                  <Activity size={16} />
                  {previewPending ? tx("جارٍ التحضير…", "Preparing…") : tx("معاينة الأهلية والرسالة", "Preview message & eligibility")}
                </button>
                <button
                  type="button"
                  className="btn btn-muted"
                  onClick={() => setShowRecentLog((v) => !v)}
                >
                  <Clock3 size={15} />
                  {showRecentLog ? tx("إخفاء آخر حالات الإرسال", "Hide recent sends") : tx("عرض آخر حالات الإرسال", "Show recent sends")}
                </button>
              </div>

              {sendMessage && (
                <div className="success" role="status" style={{ marginTop: 12 }}>
                  <Check size={16} />
                  {sendMessage}
                </div>
              )}

              {preview && (
                <div className="notify-panel" style={{ marginTop: 18 }}>
                  <div className="notify-panel-head">
                    <h3>
                      {tx("معاينة قبل الإرسال", "Pre-send preview")}: {preview.template_name} · {preview.language}
                    </h3>
                    <span className={`notify-tag ${eligiblePreviewCount === preview.recipients.length ? "good" : "bad"}`}>
                      {eligiblePreviewCount}/{preview.recipients.length} {tx("مؤهل", "eligible")}
                    </span>
                  </div>
                  <div className="notify-panel-body">
                    <div className="notify-recipient-list">
                      {preview.recipients.map((r) => (
                        <article className="notify-recipient notify-preview-recipient" key={r.id}>
                          <div className="notify-preview-person">
                            <strong>{i18n.language === "en" ? r.name : r.name_ar || r.name}</strong>
                            <small>{r.phone}</small>
                          </div>
                          <span className={`notify-tag ${r.eligible ? "good" : "bad"}`}>
                            {r.eligible ? tx("مؤهل", "Eligible") : eligibilityReasonCopy(r.reason)}
                          </span>
                          <p className="notify-preview-body">{r.body}</p>
                        </article>
                      ))}
                    </div>
                    <label
                      className="notify-note warning"
                      style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 14 }}
                    >
                      <input
                        type="checkbox"
                        disabled={sendPending}
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />
                      <span>
                        {tx(
                          "أؤكد إرسال هذه الرسالة إلى المستلمين المؤهلين أعلاه عبر واتساب.",
                          "I confirm sending this message to the eligible recipients above via WhatsApp.",
                        )}
                      </span>
                    </label>
                    {!settings?.enabled && (
                      <div className="error" role="status" style={{ marginTop: 10 }}>
                        {tx("الإرسال معطّل حالياً من إدارة الإشعارات والاتصالات.", "Sending is currently disabled in Notifications & Communications Management.")}
                      </div>
                    )}
                    {requestId && (
                      <div className="notify-note warning" style={{ marginTop: 10 }}>
                        {tx("معرّف الطلب محفوظ للمحاولة نفسها:", "Intent ID retained for this retry:")}{" "}
                        <code dir="ltr">{requestId}</code>
                      </div>
                    )}
                    <div className="notify-toolbar" style={{ marginTop: 12 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || sendPending || !sender || !settings?.enabled || !confirmed || !previewReady}
                        onClick={() => void send()}
                      >
                        <Send size={16} />
                        {sendPending
                          ? tx("جارٍ الإرسال…", "Sending…")
                          : requestId
                            ? tx("إعادة المحاولة للطلب نفسه", "Retry same intent")
                            : tx("تأكيد الإرسال", "Confirm send")}
                      </button>
                      <button type="button" className="btn btn-muted" disabled={sendPending} onClick={resetIntent}>
                        {tx("إلغاء المعاينة", "Discard preview")}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {showRecentLog && (
                <div className="notify-panel" style={{ marginTop: 18 }}>
                  <div className="notify-panel-head">
                    <h3>{tx("آخر حالات إرسال القوالب", "Recent template send status")}</h3>
                    <div className="notify-toolbar">
                      <select
                        aria-label={tx("تصفية حسب الحالة", "Filter by status")}
                        value={messageStatus}
                        onChange={(e) => {
                          setMessageStatus(e.target.value);
                          setMessageOffset(0);
                        }}
                      >
                        <option value="">{tx("كل الحالات", "All statuses")}</option>
                        {MESSAGE_STATUSES.map((status) => (
                          <option key={status} value={status}>
                            {statusCopy(status)}
                          </option>
                        ))}
                      </select>
                      <input
                        type="search"
                        aria-label={tx("البحث في الرسائل", "Search messages")}
                        placeholder={tx("بحث", "Search")}
                        value={messageSearch}
                        onChange={(e) => {
                          setMessageSearch(e.target.value);
                          setMessageOffset(0);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-muted"
                        title={tx("تحديث", "Refresh")}
                        aria-label={tx("تحديث", "Refresh")}
                        onClick={() => setRefresh((n) => n + 1)}
                      >
                        <RefreshCw size={15} />
                      </button>
                      {adminAccess && (
                        <Link href="/admin?tab=notifications-admin&section=queue" className="btn btn-muted">
                          <Settings2 size={14} />
                          {tx("إدارة السجل", "Manage queue")}
                        </Link>
                      )}
                    </div>
                  </div>
                  <div className="notify-log-list">
                    {messages.map((m) => (
                      <article className="notify-log-row" key={m.id}>
                        <div>
                          <strong>{m.recipient_name || "—"}</strong>
                          <small className="cell-sub">
                            {m.phone || "—"} · {m.template_name}
                          </small>
                        </div>
                        <span className={`notify-tag ${statusClass(m.status)}`}>{statusCopy(m.status)}</span>
                        <span>
                          <small>{fmt(m.updated_at)}</small>
                          <small className="cell-sub">
                            {tx("المحاولات", "Attempts")}: {m.attempts} {m.error_code ? `· ${m.error_code}` : ""}
                          </small>
                        </span>
                      </article>
                    ))}
                    {!messages.length && (
                      <div className="notify-empty">
                        <strong>{tx("لا توجد رسائل حديثة", "No recent messages")}</strong>
                      </div>
                    )}
                  </div>
                  {messageTotal > 15 && (
                    <div className="notify-pagination">
                      <button
                        type="button"
                        className="btn btn-muted"
                        disabled={!messageOffset}
                        onClick={() => setMessageOffset(Math.max(0, messageOffset - 15))}
                      >
                        <ChevronLeft size={16} />
                        {tx("السابق", "Previous")}
                      </button>
                      <span>
                        {messageOffset + 1}–{Math.min(messageOffset + 15, messageTotal)} / {messageTotal}
                      </span>
                      <button
                        type="button"
                        className="btn btn-muted"
                        disabled={messageOffset + 15 >= messageTotal}
                        onClick={() => setMessageOffset(messageOffset + 15)}
                      >
                        {tx("التالي", "Next")}
                        <ChevronRight size={16} />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {tab === "whatsapp-free-inbound" && whatsapp && (
          <div className="notify-free-inbound">
            <div className="notify-free-policy-banner">
              <div>
                <strong>{tx("الرسائل الحرة (نافذة 24 ساعة من Meta)", "Free-text messages (Meta 24-hour window)")}</strong>
                <small>
                  {tx(
                    "الإرسال الحر المباشر متوقف حالياً وفق سياسة الإرسال الآمن؛ يُستخدم هذا التبويب لمتابعة الرسائل الواردة وأرشيف المحادثات، بينما يتم إرسال القوالب المعتمدة من تبويب «قوالب الواتساب».",
                    "Direct free-text outbound sending is disabled by policy. Use this tab to review inbound messages and conversation archive; send approved templates from the WhatsApp Templates tab.",
                  )}
                </small>
              </div>
              <button type="button" className="btn btn-muted" onClick={() => setTab("whatsapp-templates")}>
                <FileCheck2 size={15} />
                {tx("قوالب الواتساب", "WhatsApp templates")}
              </button>
            </div>
            <WhatsAppArchive manager={manager} />
          </div>
        )}
      </section>
    </div>
  );
}
