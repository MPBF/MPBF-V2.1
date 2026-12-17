import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  FileCheck2,
  Link2,
  MessageSquareText,
  Printer,
  RefreshCw,
  Send,
  Settings2,
  Smartphone,
  Trash2,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type InputHTMLAttributes } from "react";

import {
  MESSAGE_STATUSES,
  type NotificationMessage,
  type NotificationOverview,
  type NotificationRecipient,
  type NotificationSettings,
  type WhatsAppTemplate,
} from "../../../../shared/notifications";
import i18n from "../../i18n";
import { api } from "../../lib/app-api";
import VariableMappingEditor from "../notifications/VariableMappingEditor";
import WhatsAppRuntimePanel from "../notifications/WhatsAppRuntimePanel";

import "../notifications.css";

type Props = {
  user: { id?: number; permissions?: string[] };
  refreshToken?: number;
  initialSection?: string | null;
};

type Section = { id: string; name: string; name_ar: string | null };
type AdminSubTab = "connection" | "templates" | "consent" | "queue";
type SmsStatusInfo = {
  environment: "production" | "development";
  provider: "taqnyat";
  has_api_key: boolean;
  sender_name: string;
  has_webhook_token: boolean;
  schema_ready: boolean;
  webhooks: {
    whatsapp: { path: string; production_url: string; development_url: string | null };
    sms: { path: string; production_url: string; development_url: string | null };
  };
};

const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);
const describeRejectionReason = (code: string | null | undefined) => {
  const normalized = String(code ?? "").trim().toUpperCase();
  if (!normalized || normalized === "NONE") return null;
  const map: Record<string, [string, string]> = {
    INVALID_FORMAT: ["تنسيق المتغيرات أو النص غير صالح (تحقق من الأقواس {{1}} وعدم بدايتها/نهايتها بمتغير)", "Invalid variable or text format (check {{1}} placeholders and surrounding text)"],
    PROMOTIONAL: ["محتوى ترويجي ضمن فئة خدمات (UTILITY) — أعد إنشاءه كـ MARKETING", "Promotional content submitted under UTILITY — recreate under MARKETING"],
    ABUSIVE_CONTENT: ["محتوى مخالف لسياسات واتساب أو غير لائق", "Content violates WhatsApp policies (abusive content)"],
    INCORRECT_CATEGORY: ["فئة القالب غير مطابقة لمحتواه (جرّب تغيير الفئة بين UTILITY و MARKETING)", "Template category does not match its content (try switching UTILITY / MARKETING)"],
    SCAM: ["تم تصنيفه كمحتوى احتيالي أو مضلل من قِبل Meta", "Flagged as scam or misleading content by Meta"],
    TAG_CONTENT_MISMATCH: ["عدم تطابق المحتوى مع الوسم أو الفئة المختارة", "Content does not match the selected tag or category"],
  };
  const found = map[normalized];
  return found ? tx(found[0], found[1]) : normalized;
};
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

const normalizeSubTab = (raw: string | null | undefined): AdminSubTab =>
  raw === "templates" || raw === "consent" || raw === "queue" ? raw : "connection";

export default function NotificationsAdmin({ user, refreshToken = 0, initialSection }: Props) {
  const manager = canDo(user, ["manage_whatsapp", "admin"]);
  const [subTab, setSubTab] = useState<AdminSubTab>(() => normalizeSubTab(initialSection));
  const [overview, setOverview] = useState<NotificationOverview | null>(null);
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [smsStatus, setSmsStatus] = useState<SmsStatusInfo | null>(null);
  const [copiedUrl, setCopiedUrl] = useState("");
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [messages, setMessages] = useState<NotificationMessage[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [recipients, setRecipients] = useState<NotificationRecipient[]>([]);
  const [recipientTotal, setRecipientTotal] = useState(0);
  const [recipientOffset, setRecipientOffset] = useState(0);
  const [recipientSearch, setRecipientSearch] = useState("");
  const [recipientSectionId, setRecipientSectionId] = useState("");
  const [consentFilter, setConsentFilter] = useState<"all" | "consented" | "unconsented">("all");
  const [messageStatus, setMessageStatus] = useState("");
  const [messageSearch, setMessageSearch] = useState("");
  const [messageOffset, setMessageOffset] = useState(0);
  const [messageTotal, setMessageTotal] = useState(0);
  const [settingsForm, setSettingsForm] = useState({
    waba_id: "",
    phone_number_id: "",
    graph_version: "",
    enabled: false,
    app_secret: "",
    verify_token: "",
  });
  const [templateForm, setTemplateForm] = useState({ name: "", language: "ar", category: "UTILITY", body: "" });
  const [showCreateTemplate, setShowCreateTemplate] = useState(false);
  const [templateSearch, setTemplateSearch] = useState("");
  const [templateStatusFilter, setTemplateStatusFilter] = useState("");
  const [templateBusy, setTemplateBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [connectionResult, setConnectionResult] = useState("");
  const [reload, setReload] = useState(0);

  const appSecretSource = settings?.app_secret_source ?? (settings?.has_app_secret ? "settings" : null);
  const verifyTokenSource = settings?.verify_token_source ?? (settings?.has_verify_token ? "settings" : null);

  useEffect(() => {
    if (initialSection) setSubTab(normalizeSubTab(initialSection));
  }, [initialSection]);

  const loadCore = useCallback(async () => {
    setError("");
    const [overviewRes, settingsRes, templatesRes, smsRes] = await Promise.allSettled([
      api("/notifications/overview"),
      api("/notifications/settings"),
      api("/notifications/templates"),
      api("/notifications/sms/status"),
    ]);
    if (overviewRes.status === "fulfilled") setOverview(overviewRes.value as NotificationOverview);
    else setError((overviewRes.reason as Error).message || tx("تعذر تحميل ملخص الإشعارات", "Could not load overview"));
    if (settingsRes.status === "fulfilled") setSettings(settingsRes.value as NotificationSettings);
    else setError((settingsRes.reason as Error).message || tx("تعذر تحميل إعدادات واتساب", "Could not load settings"));
    if (templatesRes.status === "fulfilled") setTemplates((templatesRes.value.rows || []) as WhatsAppTemplate[]);
    else setError((templatesRes.reason as Error).message || tx("تعذر تحميل القوالب", "Could not load templates"));
    if (smsRes.status === "fulfilled") setSmsStatus(smsRes.value as SmsStatusInfo);
  }, []);

  const copyWebhookUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      window.setTimeout(() => setCopiedUrl((prev) => (prev === url ? "" : prev)), 2000);
    } catch {
      setError(tx("تعذر النسخ التلقائي؛ انسخ الرابط يدوياً.", "Could not copy automatically; copy the URL manually."));
    }
  };

  useEffect(() => {
    void loadCore();
  }, [loadCore, reload, refreshToken]);

  useEffect(() => {
    if (!settings) return;
    setSettingsForm((form) => ({
      ...form,
      waba_id: settings.waba_id || "",
      phone_number_id: settings.phone_number_id || "",
      graph_version: settings.graph_version || "",
      enabled: settings.enabled,
    }));
  }, [settings]);

  useEffect(() => {
    if (subTab !== "consent") return;
    let active = true;
    Promise.all([
      api("/notifications/sections"),
      api(
        `/notifications/recipients?search=${encodeURIComponent(recipientSearch)}&section_id=${encodeURIComponent(recipientSectionId)}&limit=50&offset=${recipientOffset}`,
      ),
    ])
      .then(([secRes, recRes]) => {
        if (!active) return;
        setSections(secRes.rows || []);
        setRecipients(recRes.rows || []);
        setRecipientTotal(recRes.total || 0);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [subTab, recipientSearch, recipientSectionId, recipientOffset, reload, refreshToken]);

  useEffect(() => {
    if (subTab !== "queue") return;
    let active = true;
    const fetchQueue = () =>
      api(
        `/notifications/messages?status=${encodeURIComponent(messageStatus)}&search=${encodeURIComponent(messageSearch)}&limit=25&offset=${messageOffset}`,
      )
        .then((res) => {
          if (!active) return;
          setMessages(res.rows || []);
          setMessageTotal(res.total || 0);
        })
        .catch((e) => {
          if (active) setError((e as Error).message);
        });
    void fetchQueue();
    const timer = window.setInterval(() => void fetchQueue(), 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [subTab, messageStatus, messageSearch, messageOffset, reload, refreshToken]);

  const saveSettings = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSaved("");
    const secretInvalid =
      (appSecretSource !== "environment" &&
        settingsForm.app_secret.length > 0 &&
        (settingsForm.app_secret.length < 16 || settingsForm.app_secret.length > 500)) ||
      (verifyTokenSource !== "environment" &&
        settingsForm.verify_token.length > 0 &&
        (settingsForm.verify_token.length < 16 || settingsForm.verify_token.length > 500));
    if (secretInvalid) {
      setBusy(false);
      setError(tx("يجب أن تكون القيم الجديدة للأسرار بين 16 و500 حرفاً.", "New credential values must be between 16 and 500 characters."));
      return;
    }
    try {
      const body: Record<string, unknown> = {
        waba_id: settingsForm.waba_id,
        phone_number_id: settingsForm.phone_number_id,
        graph_version: settingsForm.graph_version,
        enabled: settingsForm.enabled,
      };
      if (appSecretSource !== "environment" && settingsForm.app_secret) body.app_secret = settingsForm.app_secret;
      if (verifyTokenSource !== "environment" && settingsForm.verify_token) body.verify_token = settingsForm.verify_token;
      const result = await api("/notifications/settings", { method: "PUT", body: JSON.stringify(body) });
      setSettings(result);
      setSettingsForm((f) => ({ ...f, app_secret: "", verify_token: "" }));
      setSaved(tx("تم حفظ إعدادات واتساب بنجاح.", "WhatsApp settings saved."));
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const testConnection = async () => {
    setBusy(true);
    setConnectionResult("");
    setError("");
    try {
      const result = await api("/notifications/connection/test", { method: "POST", body: "{}" });
      setConnectionResult(
        `${tx("تم الاتصال", "Connected")} · ${result.phone?.display_phone_number || result.phone?.id} · ${result.phone?.verified_name || ""}`,
      );
    } catch (e) {
      const message = (e as Error).message;
      setError(
        /190/.test(message)
          ? `${message} ${tx("تحقق من صلاحية رمز الوصول وربط رقم الهاتف في Meta ثم أعد الاختبار.", "Check the access token validity and Meta phone assignment, then test again.")}`
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  const syncTemplates = async () => {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const result = await api("/notifications/templates/sync", { method: "POST", body: "{}" });
      setSaved(tx(`تمت مزامنة ${result.count} قالباً من Meta.`, `${result.count} templates synchronized from Meta.`));
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deleteTemplate = async (template: WhatsAppTemplate) => {
    setDeletingId(template.id);
    setError("");
    setSaved("");
    try {
      const result = await api(`/notifications/templates/${template.id}`, { method: "DELETE" });
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      setConfirmDeleteId(null);
      setSaved(
        result?.deleted_from_meta
          ? tx(`تم حذف القالب «${template.name}» من Meta ومن النظام.`, `Template "${template.name}" deleted from Meta and the system.`)
          : tx(`تم حذف القالب «${template.name}» من النظام.`, `Template "${template.name}" deleted from the system.`),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  const createTemplate = async (event: FormEvent) => {
    event.preventDefault();
    if (
      !window.confirm(
        tx("سيُرسل هذا القالب إلى Meta لمراجعته خارجياً. هل تريد المتابعة؟", "This template will be submitted to Meta for external review. Continue?"),
      )
    ) {
      return;
    }
    setTemplateBusy(true);
    setError("");
    setSaved("");
    try {
      await api("/notifications/templates", { method: "POST", body: JSON.stringify(templateForm) });
      setTemplateForm({ name: "", language: "ar", category: "UTILITY", body: "" });
      setShowCreateTemplate(false);
      setSaved(tx("تم إرسال القالب إلى Meta للمراجعة.", "Template submitted to Meta for review."));
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTemplateBusy(false);
    }
  };

  const toggleConsent = async (recipient: NotificationRecipient) => {
    const next = !recipient.consented;
    const prompt = next
      ? tx("تأكيد موثق: هل لديك موافقة صريحة من هذا الموظف على تلقي رسائل واتساب؟", "Confirm explicit consent from this employee to receive WhatsApp messages?")
      : tx("هل تريد إزالة تسجيل الموافقة لهذا الموظف؟", "Remove recorded consent for this employee?");
    if (!window.confirm(prompt)) return;
    setError("");
    try {
      await api(`/notifications/recipients/${recipient.id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({ consented: next }),
      });
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const messageAction = async (message: NotificationMessage, action: "retry" | "cancel") => {
    if (action === "retry" && (message.status !== "failed" || !message.retryable)) return;
    if (action === "cancel" && message.status !== "queued") return;
    if (
      !window.confirm(
        action === "retry"
          ? tx("إعادة محاولة هذه الرسالة الفاشلة؟", "Retry this failed message?")
          : tx("إلغاء الرسالة قبل الإرسال؟", "Cancel this queued message?"),
      )
    ) {
      return;
    }
    setError("");
    try {
      await api(`/notifications/messages/${message.id}/${action}`, { method: "POST", body: "{}" });
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const filteredTemplates = templates.filter((t) => {
    const q = templateSearch.trim().toLowerCase();
    const matchesQuery = !q || t.name.toLowerCase().includes(q) || (t.body || "").toLowerCase().includes(q);
    const matchesStatus = !templateStatusFilter || t.status.toLowerCase() === templateStatusFilter;
    return matchesQuery && matchesStatus;
  });

  const filteredRecipients = recipients.filter((r) => {
    if (consentFilter === "consented") return r.consented;
    if (consentFilter === "unconsented") return !r.consented;
    return true;
  });

  const inputText = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    props: InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} value={value} onChange={(e) => onChange(e.target.value)} {...props} />
    </div>
  );

  const subTabs: readonly [AdminSubTab, string, typeof Settings2][] = [
    ["connection", tx("اتصال واتساب والقنوات", "WhatsApp & channels"), Settings2],
    ["templates", tx("إدارة قوالب واتساب", "WhatsApp templates"), FileCheck2],
    ["consent", tx("موافقات الموظفين", "Employee consent"), Users],
    ["queue", tx("سجل قائمة الإرسال", "Sending queue"), Activity],
  ];

  return (
    <div className="notify-page notify-admin-page">
      <section className="notify-channels-strip" aria-label={tx("حالة قنوات الاتصال", "Communication channels status")}>
        <article className="notify-channel-card is-active">
          <div className="notify-channel-card-head">
            <MessageSquareText size={18} aria-hidden="true" />
            <strong>{tx("الإشعارات الداخلية", "Internal notifications")}</strong>
            <span className="notify-tag good">{tx("مفعّلة", "Active")}</span>
          </div>
          <small>{tx("صندوق خاص لكل مستخدم وإرسال مستهدف حسب الصلاحيات.", "Private user inbox and permission-scoped internal sending.")}</small>
        </article>
        <article className={`notify-channel-card ${settings?.enabled ? "is-active" : "is-paused"}`}>
          <div className="notify-channel-card-head">
            <Send size={18} aria-hidden="true" />
            <strong>{tx("واتساب للأعمال (Meta)", "WhatsApp Business")}</strong>
            <span className={`notify-tag ${settings?.enabled ? "good" : "unknown"}`}>
              {settings?.enabled ? tx("الإرسال مفعّل", "Sending enabled") : tx("الإرسال متوقف", "Sending paused")}
            </span>
          </div>
          <small>
            {tx(
              `${overview?.approved_templates ?? 0} قالب معتمد · ${overview?.opted_in_users ?? 0} موظف بموافقة مسجلة.`,
              `${overview?.approved_templates ?? 0} approved templates · ${overview?.opted_in_users ?? 0} consented employees.`,
            )}
          </small>
        </article>
        <article className={`notify-channel-card ${smsStatus?.has_api_key ? "is-active" : "is-disabled"}`}>
          <div className="notify-channel-card-head">
            <Smartphone size={18} aria-hidden="true" />
            <strong>{tx("الرسائل النصية (SMS — Taqnyat)", "SMS (Taqnyat)")}</strong>
            <span className={`notify-tag ${smsStatus?.has_api_key ? "good" : ""}`}>
              {smsStatus?.has_api_key ? tx("مهيأة", "Configured") : tx("غير مهيأة", "Not configured")}
            </span>
          </div>
          <small>
            {smsStatus?.has_api_key
              ? tx(
                  `اسم المرسل: ${smsStatus.sender_name} · الإرسال من مركز الإشعارات والاستقبال عبر Webhook.`,
                  `Sender: ${smsStatus.sender_name} · Send from Notification Center, receive via Webhook.`,
                )
              : tx("أضف TAQNYAT_API_KEY في أسرار المشروع لتفعيل الإرسال النصي.", "Add TAQNYAT_API_KEY in project Secrets to enable SMS sending.")}
          </small>
        </article>
      </section>

      {error && (
        <div className="error" role="alert">
          {error}
          <button className="btn btn-plain" type="button" onClick={() => setReload((n) => n + 1)}>
            {tx("إعادة المحاولة", "Retry")}
          </button>
        </div>
      )}
      {saved && (
        <div className="success" role="status">
          <Check size={16} />
          {saved}
        </div>
      )}

      <div className="notify-subtabs" role="tablist" aria-label={tx("أقسام إدارة الإشعارات", "Notification administration sections")}>
        {subTabs.map(([id, label, Icon]) => (
          <button
            type="button"
            key={id}
            role="tab"
            id={`notify-admin-tab-${id}`}
            aria-controls={`notify-admin-panel-${id}`}
            aria-selected={subTab === id}
            onClick={() => setSubTab(id)}
          >
            <Icon size={15} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <section
        className="notify-panel"
        id={`notify-admin-panel-${subTab}`}
        role="tabpanel"
        aria-labelledby={`notify-admin-tab-${subTab}`}
      >
        {subTab === "connection" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("تهيئة اتصال WhatsApp Business", "WhatsApp Business connection")}</h3>
                <small className="cell-sub">{tx("إعدادات الربط ومفاتيح التحقق ووضع التشغيل في البيئة الحالية.", "Connection settings, credential sources, and runtime status.")}</small>
              </div>
              <span className={`notify-tag ${settings?.enabled ? "good" : "bad"}`}>
                {settings?.enabled ? tx("الإرسال مفعّل", "Sending enabled") : tx("الإرسال متوقف", "Sending disabled")}
              </span>
            </div>
            <div className="notify-panel-body">
              {!manager && (
                <div className="notify-note warning" style={{ marginBottom: 14 }}>
                  {tx("إعدادات للعرض فقط. التعديل يتطلب صلاحية إدارة واتساب أو الإدارة.", "Read-only view. Editing requires WhatsApp management or admin permission.")}
                </div>
              )}
              {smsStatus && (
                <section className="notify-runtime" style={{ marginBottom: 18 }} aria-label={tx("روابط Webhook للتطوير والإنتاج", "Development & Production Webhook URLs")}>
                  <div className="notify-runtime-head">
                    <div>
                      <span className="notify-runtime-kicker">{tx("روابط الاستقبال (WEBHOOKS)", "WEBHOOK ENDPOINTS")}</span>
                      <h4>
                        <Link2 size={15} style={{ verticalAlign: "middle", marginInlineEnd: 6 }} />
                        {tx("روابط التطوير والإنتاج للواتساب والرسائل النصية", "Development & Production URLs for WhatsApp & SMS")}
                      </h4>
                    </div>
                  </div>
                  <div className="notify-grid" style={{ gap: 12 }}>
                    <div className="notify-webhook-address">
                      <span>{tx("واتساب — رابط الإنتاج (Meta)", "WhatsApp — Production URL (Meta)")}</span>
                      <div className="notify-toolbar">
                        <code dir="ltr" style={{ flex: 1 }}>{smsStatus.webhooks.whatsapp.production_url}</code>
                        <button type="button" className="btn btn-muted" title={tx("نسخ", "Copy")} onClick={() => void copyWebhookUrl(smsStatus.webhooks.whatsapp.production_url)}>
                          {copiedUrl === smsStatus.webhooks.whatsapp.production_url ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                      </div>
                    </div>
                    <div className="notify-webhook-address">
                      <span>{tx("واتساب — رابط التطوير (خاص ومؤقت)", "WhatsApp — Development URL (private)")}</span>
                      <div className="notify-toolbar">
                        <code dir="ltr" style={{ flex: 1 }}>
                          {smsStatus.webhooks.whatsapp.development_url || smsStatus.webhooks.whatsapp.path}
                        </code>
                        {smsStatus.webhooks.whatsapp.development_url && (
                          <button type="button" className="btn btn-muted" title={tx("نسخ", "Copy")} onClick={() => void copyWebhookUrl(smsStatus.webhooks.whatsapp.development_url!)}>
                            {copiedUrl === smsStatus.webhooks.whatsapp.development_url ? <Check size={14} /> : <Copy size={14} />}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="notify-webhook-address">
                      <span>{tx("الرسائل النصية SMS — رابط الإنتاج (Taqnyat)", "SMS — Production URL (Taqnyat)")}</span>
                      <div className="notify-toolbar">
                        <code dir="ltr" style={{ flex: 1 }}>{smsStatus.webhooks.sms.production_url}</code>
                        <button type="button" className="btn btn-muted" title={tx("نسخ", "Copy")} onClick={() => void copyWebhookUrl(smsStatus.webhooks.sms.production_url)}>
                          {copiedUrl === smsStatus.webhooks.sms.production_url ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                      </div>
                    </div>
                    <div className="notify-webhook-address">
                      <span>{tx("الرسائل النصية SMS — رابط التطوير (خاص ومؤقت)", "SMS — Development URL (private)")}</span>
                      <div className="notify-toolbar">
                        <code dir="ltr" style={{ flex: 1 }}>
                          {smsStatus.webhooks.sms.development_url || smsStatus.webhooks.sms.path}
                        </code>
                        {smsStatus.webhooks.sms.development_url && (
                          <button type="button" className="btn btn-muted" title={tx("نسخ", "Copy")} onClick={() => void copyWebhookUrl(smsStatus.webhooks.sms.development_url!)}>
                            {copiedUrl === smsStatus.webhooks.sms.development_url ? <Check size={14} /> : <Copy size={14} />}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  <p className="notify-runtime-footnote">
                    {tx(
                      "رابط الإنتاج عام ومتاح للاستقبال المباشر. رابط التطوير خاص افتراضياً؛ لاختباره من مزود خارجي استخدم Development External Access Token من إعدادات النشر.",
                      "Production URLs are public and ready for direct provider callbacks. Development URLs are private by default; use a Development External Access Token from Publishing settings to test external callbacks.",
                    )}
                  </p>
                </section>
              )}
              <WhatsAppRuntimePanel />
              <form className="notify-grid" onSubmit={saveSettings}>
                {inputText("waba-id", "WABA ID", settingsForm.waba_id, (v) => setSettingsForm({ ...settingsForm, waba_id: v }), {
                  disabled: !manager || !settings,
                  autoComplete: "off",
                })}
                {inputText(
                  "phone-number-id",
                  tx("معرّف رقم الهاتف", "Phone number ID"),
                  settingsForm.phone_number_id,
                  (v) => setSettingsForm({ ...settingsForm, phone_number_id: v }),
                  { disabled: !manager || !settings, autoComplete: "off" },
                )}
                {inputText(
                  "graph-version",
                  "Graph API version",
                  settingsForm.graph_version,
                  (v) => setSettingsForm({ ...settingsForm, graph_version: v }),
                  { disabled: !manager || !settings, autoComplete: "off" },
                )}
                {appSecretSource !== "environment" ? (
                  <div className="field">
                    <label htmlFor="app-secret">{tx("سر التطبيق", "App secret")}</label>
                    <input
                      id="app-secret"
                      type="password"
                      value={settingsForm.app_secret}
                      minLength={16}
                      maxLength={500}
                      autoComplete="new-password"
                      disabled={!manager || !settings}
                      onChange={(e) => setSettingsForm({ ...settingsForm, app_secret: e.target.value })}
                      aria-describedby="app-secret-help"
                    />
                    <small id="app-secret-help" className="cell-sub">
                      {appSecretSource === "settings"
                        ? tx("قيمة محفوظة ولا تُعرض. أدخل قيمة جديدة للاستبدال.", "Saved value hidden. Enter a new value to replace.")
                        : tx("16 إلى 500 حرفاً؛ لا تظهر بعد الحفظ.", "16–500 characters; hidden after saving.")}
                    </small>
                  </div>
                ) : (
                  <div className="field">
                    <span className="notify-source-label">{tx("سر التطبيق", "App secret")}</span>
                    <div className="notify-source">
                      <code dir="ltr">META_APP_SECRET</code> {tx("من أسرار المشروع", "from project Secrets")}
                      <small>{tx("محمي على مستوى البيئة.", "Protected at environment level.")}</small>
                    </div>
                  </div>
                )}
                {verifyTokenSource !== "environment" ? (
                  <div className="field">
                    <label htmlFor="verify-token">{tx("رمز التحقق", "Verify token")}</label>
                    <input
                      id="verify-token"
                      type="password"
                      value={settingsForm.verify_token}
                      minLength={16}
                      maxLength={500}
                      autoComplete="new-password"
                      disabled={!manager || !settings}
                      onChange={(e) => setSettingsForm({ ...settingsForm, verify_token: e.target.value })}
                      aria-describedby="verify-token-help"
                    />
                    <small id="verify-token-help" className="cell-sub">
                      {verifyTokenSource === "settings"
                        ? tx("قيمة محفوظة ولا تُعرض. أدخل قيمة جديدة للاستبدال.", "Saved value hidden. Enter a new value to replace.")
                        : tx("16 إلى 500 حرفاً؛ لا تظهر بعد الحفظ.", "16–500 characters; hidden after saving.")}
                    </small>
                  </div>
                ) : (
                  <div className="field">
                    <span className="notify-source-label">{tx("رمز التحقق", "Verify token")}</span>
                    <div className="notify-source">
                      <code dir="ltr">META_VERIFY_TOKEN</code> {tx("من أسرار المشروع", "from project Secrets")}
                      <small>{tx("محمي على مستوى البيئة.", "Protected at environment level.")}</small>
                    </div>
                  </div>
                )}
                <div className="field">
                  <span className="notify-source-label">{tx("رمز الوصول", "Access token")}</span>
                  <div className="notify-source">
                    {settings?.access_token_source === "environment" ? (
                      <>
                        <code dir="ltr">META_ACCESS_TOKEN</code> {tx("من أسرار المشروع", "from project Secrets")}
                      </>
                    ) : (
                      tx("موصل واتساب", "WhatsApp connector")
                    )}
                    <small>
                      {settings?.has_access_token
                        ? tx("مهيأ ومحمي.", "Configured and protected.")
                        : tx("استخدم اختبار الاتصال للتحقق.", "Use Test connection to verify.")}
                    </small>
                  </div>
                </div>
                <div className="field wide">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={settingsForm.enabled}
                      disabled={!manager || !settings}
                      onChange={(e) => setSettingsForm({ ...settingsForm, enabled: e.target.checked })}
                    />
                    {tx("السماح بالإرسال الخارجي عبر واتساب", "Allow external WhatsApp sending")}
                  </label>
                </div>
                <div className="field wide">
                  <label>{tx("مسار Webhook", "Webhook path")}</label>
                  <code className="notify-code">{settings?.webhook_path || "/api/notifications/webhook"}</code>
                </div>
                {manager && (
                  <div className="wide notify-toolbar">
                    <button className="btn btn-primary" disabled={busy || !settings}>
                      <Check size={16} />
                      {tx("حفظ الإعدادات", "Save settings")}
                    </button>
                    <button type="button" className="btn btn-muted" disabled={busy || !settings} onClick={() => void testConnection()}>
                      <CheckCircle2 size={16} />
                      {tx("اختبار الاتصال", "Test connection")}
                    </button>
                    {connectionResult && <span className="notify-tag good">{connectionResult}</span>}
                  </div>
                )}
              </form>
              <p className="notify-footnote-compact">
                <Clock3 size={14} aria-hidden="true" />
                <span>
                  {tx(
                    "استقبال Webhook مستقل عن مفتاح الإرسال الخارجي. الإرسال يتطلب موافقة موثقة وقالباً معتمداً وتأكيداً يدوياً.",
                    "Webhook reception is independent from outbound sending. Sending requires recorded consent, an approved template, and manual confirmation.",
                  )}
                </span>
              </p>
            </div>
          </>
        )}

        {subTab === "templates" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("إدارة قوالب واتساب وربط المتغيرات", "WhatsApp templates & variable mapping")}</h3>
                <small className="cell-sub">{tx("مزامنة القوالب من Meta وتعيين مصادر المتغيرات قبل الإرسال.", "Sync Meta templates and assign variable sources before sending.")}</small>
              </div>
              <div className="notify-toolbar">
                {manager && (
                  <>
                    <button
                      type="button"
                      className="btn btn-muted"
                      onClick={() => setShowCreateTemplate((v) => !v)}
                    >
                      <Send size={15} />
                      {showCreateTemplate ? tx("إخفاء النموذج", "Hide form") : tx("قالب جديد لـ Meta", "New Meta template")}
                    </button>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void syncTemplates()}>
                      <RefreshCw size={15} />
                      {tx("مزامنة Meta", "Sync Meta")}
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="notify-panel-body">
              {manager && showCreateTemplate && (
                <form onSubmit={createTemplate} className="notify-panel" style={{ marginBottom: 18 }}>
                  <div className="notify-panel-head">
                    <h3>{tx("إرسال قالب نصي جديد للمراجعة", "Submit new text template for review")}</h3>
                  </div>
                  <div className="integration-form" style={{ padding: 16 }}>
                    {inputText(
                      "template-name",
                      tx("اسم القالب (أحرف إنجليزية صغيرة وأرقام و _)", "Template name (lowercase, digits, _)"),
                      templateForm.name,
                      (v) => setTemplateForm({ ...templateForm, name: v }),
                      { required: true, pattern: "[a-z0-9_]+", autoComplete: "off" },
                    )}
                    <div className="field">
                      <label htmlFor="template-language">{tx("اللغة", "Language")}</label>
                      <select
                        id="template-language"
                        value={templateForm.language}
                        onChange={(e) => setTemplateForm({ ...templateForm, language: e.target.value })}
                      >
                        <option value="ar">العربية (ar)</option>
                        <option value="en">English (en)</option>
                        <option value="en_US">English US (en_US)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="template-category">{tx("فئة Meta", "Meta category")}</label>
                      <select
                        id="template-category"
                        value={templateForm.category}
                        onChange={(e) => setTemplateForm({ ...templateForm, category: e.target.value })}
                      >
                        <option value="UTILITY">UTILITY</option>
                        <option value="MARKETING">MARKETING</option>
                      </select>
                    </div>
                    <div className="field wide">
                      <label htmlFor="template-body">{tx("نص القالب", "Template text body")}</label>
                      <textarea
                        id="template-body"
                        value={templateForm.body}
                        onChange={(e) => setTemplateForm({ ...templateForm, body: e.target.value })}
                        required
                      />
                    </div>
                    <div className="wide">
                      <button className="btn btn-primary" disabled={templateBusy}>
                        <Send size={15} />
                        {templateBusy ? tx("جارٍ الإرسال…", "Submitting…") : tx("إرسال إلى Meta للمراجعة", "Submit to Meta")}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              <div className="notify-toolbar" style={{ marginBottom: 14 }}>
                <input
                  type="search"
                  aria-label={tx("البحث في القوالب", "Search templates")}
                  placeholder={tx("بحث باسم القالب أو النص", "Search template name or body")}
                  value={templateSearch}
                  onChange={(e) => setTemplateSearch(e.target.value)}
                />
                <select
                  aria-label={tx("تصفية حالة القالب", "Filter template status")}
                  value={templateStatusFilter}
                  onChange={(e) => setTemplateStatusFilter(e.target.value)}
                >
                  <option value="">{tx("كل الحالات", "All statuses")}</option>
                  <option value="approved">{tx("معتمد (APPROVED)", "Approved")}</option>
                  <option value="pending">{tx("قيد المراجعة (PENDING)", "Pending")}</option>
                  <option value="rejected">{tx("مرفوض (REJECTED)", "Rejected")}</option>
                </select>
                <span className="notify-count-badge">
                  {filteredTemplates.length} / {templates.length}
                </span>
              </div>

              <div className="integration-layout">
                {filteredTemplates.map((t) => {
                  const statusLower = t.status.toLowerCase();
                  const rejectionText = describeRejectionReason(t.rejected_reason);
                  const isRejected = statusLower === "rejected" || !!rejectionText;
                  return (
                  <article className="notify-template" key={t.id}>
                    <div className="notify-template-head">
                      <strong>{t.name}</strong>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span className={`notify-tag ${statusLower === "approved" ? "good" : statusLower === "rejected" ? "bad" : "unknown"}`}>{t.status}</span>
                        {manager && confirmDeleteId !== t.id && (
                          <button
                            type="button"
                            className="btn btn-plain"
                            aria-label={tx(`حذف القالب ${t.name}`, `Delete template ${t.name}`)}
                            title={tx("حذف القالب", "Delete template")}
                            disabled={deletingId === t.id}
                            onClick={() => setConfirmDeleteId(t.id)}
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    </div>
                    {manager && confirmDeleteId === t.id && (
                      <div className="notify-inline-error" role="alert" style={{ marginTop: 8, marginBottom: 8 }}>
                        <span>{tx("سيُحذف هذا القالب من Meta ومن النظام. هل أنت متأكد؟", "This deletes the template from Meta and the system. Continue?")}</span>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={deletingId === t.id}
                            onClick={() => void deleteTemplate(t)}
                          >
                            {deletingId === t.id ? tx("جارٍ الحذف…", "Deleting…") : tx("تأكيد الحذف", "Confirm delete")}
                          </button>
                          <button
                            type="button"
                            className="btn btn-muted"
                            disabled={deletingId === t.id}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {tx("إلغاء", "Cancel")}
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="integration-meta">
                      <span>{t.language}</span>
                      <span>{t.category}</span>
                      <span>
                        {t.parameter_count} {tx("متغير", "parameters")}
                      </span>
                    </div>
                    <p>{t.body || t.unsupported_reason || tx("لا يوجد نص متاح.", "No body available.")}</p>
                    {isRejected && (
                      <div className="notify-inline-error" role="status" style={{ marginTop: 6, marginBottom: 6 }}>
                        <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                        <span>
                          <strong>{tx("سبب الرفض:", "Rejection reason:")}</strong>{" "}
                          {rejectionText
                            ? <>{rejectionText}{t.rejected_reason && rejectionText !== t.rejected_reason && <> (<code dir="ltr">{t.rejected_reason}</code>)</>}</>
                            : tx("غير متوفر حالياً — اضغط «مزامنة القوالب» لجلب السبب من Meta.", "Not synced yet — click Sync templates to fetch the reason from Meta.")}
                        </span>
                      </div>
                    )}
                    {!t.supported && (
                      <span className="notify-tag bad">
                        <AlertTriangle size={13} />
                        {t.unsupported_reason || tx("نوع غير مدعوم للإرسال", "Unsupported for sending")}
                      </span>
                    )}
                    <VariableMappingEditor
                      key={`${t.id}-${t.template_signature || ""}-${t.variable_mapping?.revision || "unmapped"}`}
                      template={t}
                      permissions={user.permissions || []}
                      canManage={manager}
                      onSaved={(updated) => {
                        setTemplates((current) => current.map((item) => (item.id === updated.id ? updated : item)));
                        setSaved(tx("تم حفظ ربط المتغيرات لهذا القالب.", "Variable mapping saved for this template."));
                      }}
                      onError={(message) => setError(message)}
                    />
                  </article>
                  );
                })}
                {!filteredTemplates.length && (
                  <div className="notify-empty">
                    <strong>{tx("لا توجد قوالب مطابقة", "No matching templates")}</strong>
                    {tx("زامن القوالب المعتمدة من Meta أو عدّل معايير التصفية.", "Sync approved templates from Meta or adjust filters.")}
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {subTab === "consent" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("موافقات الموظفين على واتساب", "Employee WhatsApp consent")}</h3>
                <small className="cell-sub">{tx("لا يُسمح بإرسال رسائل واتساب إلا بعد تسجيل موافقة صريحة.", "WhatsApp sending requires explicit recorded employee consent.")}</small>
              </div>
              <div className="notify-toolbar">
                <select
                  aria-label={tx("تصفية حسب القسم", "Filter by section")}
                  value={recipientSectionId}
                  onChange={(e) => {
                    setRecipientSectionId(e.target.value);
                    setRecipientOffset(0);
                  }}
                >
                  <option value="">{tx("كل الأقسام", "All sections")}</option>
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {i18n.language === "en" ? s.name : s.name_ar || s.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={tx("حالة الموافقة", "Consent status")}
                  value={consentFilter}
                  onChange={(e) => setConsentFilter(e.target.value as typeof consentFilter)}
                >
                  <option value="all">{tx("الكل", "All")}</option>
                  <option value="consented">{tx("موافقة مسجلة", "Consented")}</option>
                  <option value="unconsented">{tx("غير موافق", "Not consented")}</option>
                </select>
                <input
                  type="search"
                  aria-label={tx("البحث عن موظف", "Search employee")}
                  placeholder={tx("الاسم أو اسم المستخدم", "Name or username")}
                  value={recipientSearch}
                  onChange={(e) => {
                    setRecipientSearch(e.target.value);
                    setRecipientOffset(0);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-muted"
                  title={tx("طباعة الجدول", "Print table")}
                  aria-label={tx("طباعة الجدول", "Print table")}
                  onClick={() => window.print()}
                >
                  <Printer size={15} />
                </button>
              </div>
            </div>
            <div className="notify-table-wrap">
              <table className="notify-data-table">
                <thead>
                  <tr>
                    <th>{tx("الموظف", "Employee")}</th>
                    <th>{tx("القسم", "Section")}</th>
                    <th>{tx("الهاتف", "Phone")}</th>
                    <th>{tx("الحالة", "Status")}</th>
                    {manager && <th>{tx("إجراء", "Action")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredRecipients.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <strong>{i18n.language === "en" ? r.name : r.name_ar || r.name}</strong>
                        {r.username && <small className="cell-sub" dir="ltr">{r.username}</small>}
                      </td>
                      <td>{i18n.language === "en" ? r.section_name || "—" : r.section_name_ar || r.section_name || "—"}</td>
                      <td dir="ltr">{r.phone || "—"}</td>
                      <td>
                        <span className={`notify-tag ${r.consented ? "good" : "bad"}`}>
                          {r.consented ? tx("موافقة مسجلة", "Consented") : tx("غير موافق", "Not consented")}
                        </span>
                      </td>
                      {manager && (
                        <td>
                          <button type="button" className="btn btn-muted" onClick={() => void toggleConsent(r)}>
                            {r.consented ? tx("إزالة الموافقة", "Remove consent") : tx("تسجيل الموافقة", "Record consent")}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {!filteredRecipients.length && (
                    <tr>
                      <td colSpan={manager ? 5 : 4} className="notify-empty">
                        {tx("لا توجد نتائج مطابقة.", "No matching results.")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="notify-pagination">
              <button
                type="button"
                className="btn btn-muted"
                disabled={!recipientOffset}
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
                disabled={recipientOffset + 50 >= recipientTotal}
                onClick={() => setRecipientOffset(recipientOffset + 50)}
              >
                {tx("التالي", "Next")}
                <ChevronRight size={16} />
              </button>
            </div>
          </>
        )}

        {subTab === "queue" && (
          <>
            <div className="notify-panel-head">
              <div>
                <h3>{tx("سجل قائمة الإرسال ومتابعة التنفيذ", "Sending queue log")}</h3>
                <small className="cell-sub">{tx("مراقبة حالات الإرسال وإعادة المحاولة أو الإلغاء.", "Monitor delivery status, retry failed items, or cancel queued items.")}</small>
              </div>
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
                  placeholder={tx("بحث بالمستلم أو القالب", "Search recipient or template")}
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
                  onClick={() => setReload((n) => n + 1)}
                >
                  <RefreshCw size={15} />
                </button>
                <button
                  type="button"
                  className="btn btn-muted"
                  title={tx("طباعة السجل", "Print log")}
                  aria-label={tx("طباعة السجل", "Print log")}
                  onClick={() => window.print()}
                >
                  <Printer size={15} />
                </button>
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
                  <div className="notify-log-actions">
                    {manager && m.status === "failed" && m.retryable && (
                      <button type="button" className="btn btn-muted" onClick={() => void messageAction(m, "retry")}>
                        {tx("إعادة المحاولة", "Retry")}
                      </button>
                    )}
                    {manager && m.status === "queued" && (
                      <button type="button" className="btn btn-danger" onClick={() => void messageAction(m, "cancel")}>
                        {tx("إلغاء", "Cancel")}
                      </button>
                    )}
                  </div>
                </article>
              ))}
              {!messages.length && (
                <div className="notify-empty">
                  <strong>{tx("لا توجد رسائل في السجل", "No messages in queue log")}</strong>
                  {tx("ستظهر الرسائل هنا فور إضافتها إلى قائمة الإرسال.", "Messages appear here once queued for sending.")}
                </div>
              )}
            </div>
            <div className="notify-pagination">
              <button
                type="button"
                className="btn btn-muted"
                disabled={!messageOffset}
                onClick={() => setMessageOffset(Math.max(0, messageOffset - 25))}
              >
                <ChevronLeft size={16} />
                {tx("السابق", "Previous")}
              </button>
              <span>
                {messageTotal ? messageOffset + 1 : 0}–{Math.min(messageOffset + 25, messageTotal)} / {messageTotal}
              </span>
              <button
                type="button"
                className="btn btn-muted"
                disabled={messageOffset + 25 >= messageTotal}
                onClick={() => setMessageOffset(messageOffset + 25)}
              >
                {tx("التالي", "Next")}
                <ChevronRight size={16} />
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
