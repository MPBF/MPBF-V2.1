import { Activity, AlertTriangle, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock3, MessageSquareText, RefreshCw, Send, Settings2, ShieldCheck, Users, Archive } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type InputHTMLAttributes } from "react";

import { WHATSAPP_PERMISSIONS } from "../../../shared/internal-notifications";
import { NOTIFICATION_VARIABLES, variableAllowed, type NotificationVariableValue } from "../../../shared/notification-variables";
import { MESSAGE_STATUSES, type NotificationMessage, type NotificationOverview, type NotificationRecipient, type NotificationSettings, type WhatsAppTemplate } from "../../../shared/notifications";
import i18n from "../i18n";
import { api } from "../lib/app-api";

import AttendanceNotificationControls from "./AttendanceNotificationControls";
import AttendanceReadiness from "./notifications/AttendanceReadiness";
import InternalNotifications from "./notifications/InternalNotifications";
import VariableMappingEditor from "./notifications/VariableMappingEditor";
import VariableValueFields from "./notifications/VariableValueFields";
import WhatsAppArchive from "./notifications/WhatsAppArchive";
import WhatsAppRuntimePanel from "./notifications/WhatsAppRuntimePanel";

import "./notifications.css";

type Props = { user: { id?: number; permissions?: string[] } };
type Section = { id: string; name: string; name_ar: string | null };
type PreviewRecipient = { id: number; name: string; name_ar?: string | null; phone: string; eligible: boolean; reason: string | null; body: string; parameters: string[] };
type MessagePreview = { body: string; recipients: PreviewRecipient[]; template_name: string; language: string; preview_token: string };
const tx = (ar: string, en: string) => i18n.language === "en" ? en : ar;
const canDo = (user: Props["user"], permissions: string[]) => permissions.some((p) => user.permissions?.includes("*") || user.permissions?.includes(p));
const fmt = (value: string | null | undefined) => value ? new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", { dateStyle: "medium", timeStyle: "short", calendar: "gregory", timeZone: "Asia/Riyadh" }).format(new Date(value)) : "—";
const statusCopy = (status: string) => ({
  queued: tx("في قائمة الانتظار", "Queued"), sending: tx("جارٍ الإرسال", "Sending"),
  accepted: tx("قبله مزود الخدمة — لم يتأكد التسليم", "Accepted by provider — delivery not confirmed"),
  sent: tx("أُرسل إلى الشبكة", "Sent to network"), delivered: tx("تم التسليم", "Delivered"),
  read: tx("تمت القراءة", "Read"), failed: tx("فشل", "Failed"),
  unknown: tx("الحالة غير معروفة — يلزم المراجعة", "Unknown — review required"),
  cancelled: tx("أُلغي", "Cancelled"),
}[status] || tx("حالة غير معروفة — يلزم المراجعة", "Unknown status — review required"));
const statusClass = (status: string) => ["delivered", "read", "sent"].includes(status) ? "good" : status === "failed" ? "bad" : status === "unknown" ? "unknown" : "";
const manualValueValid = (kind: string | undefined, value: string) => {
  if (!value.trim()) return false;
  if (kind === "number") return Number.isFinite(Number(value));
  if (kind === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00`));
  if (kind === "time") return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (kind === "duration") return /^\d{1,3}:[0-5]\d$/.test(value);
  return true;
};
const initialVariableValues = (template?: WhatsAppTemplate) => (template?.variable_mapping?.sources || []).map((source) => {
  const definition = NOTIFICATION_VARIABLES.find((item) => item.key === source);
  return definition?.record ? { mode: "record" as const, value: "" }
    : definition?.group === "custom" ? { mode: "manual" as const, value: "" }
      : { mode: "auto" as const };
});
const eligibilityReasonCopy = (reason: string | null) => {
  if (reason === "MISSING_PARAMETER_DATA") return tx("بيانات المصدر المختار غير متوفرة لهذا الموظف.", "The selected source data is missing for this employee.");
  if (reason === "INVALID_PARAMETER_DATA") return tx("بيانات المصدر المختار غير صالحة لهذا القالب.", "The selected source data is invalid for this template.");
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
  const sender = canDo(user, ["send_notifications", "manage_whatsapp", "admin"]);
  const [tab, setTab] = useState("internal");
  const [overview, setOverview] = useState<NotificationOverview | null>(null);
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [messages, setMessages] = useState<NotificationMessage[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [settingsForm, setSettingsForm] = useState({ waba_id: "", phone_number_id: "", graph_version: "", enabled: false, app_secret: "", verify_token: "" });
  const [saved, setSaved] = useState("");
  const [connectionResult, setConnectionResult] = useState("");
  const [search, setSearch] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [sections, setSections] = useState<Section[]>([]);
  const [recipients, setRecipients] = useState<NotificationRecipient[]>([]);
  const [recipientTotal, setRecipientTotal] = useState(0);
  const [recipientOffset, setRecipientOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [category, setCategory] = useState<"administrative" | "attendance" | "account">("administrative");
  const [variableValues, setVariableValues] = useState<NotificationVariableValue[]>([]);
  const [attendanceDate, setAttendanceDate] = useState("");
  const [preview, setPreview] = useState<MessagePreview | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [sendPending, setSendPending] = useState(false);
  const previewVersion = useRef(0);
  const [confirmed, setConfirmed] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [sendMessage, setSendMessage] = useState("");
  const [messageSearch, setMessageSearch] = useState("");
  const [messageStatus, setMessageStatus] = useState("");
  const [messageOffset, setMessageOffset] = useState(0);
  const [messageTotal, setMessageTotal] = useState(0);
  const [templateForm, setTemplateForm] = useState({ name: "", language: "ar", category: "UTILITY", body: "" });
  const [templateBusy, setTemplateBusy] = useState(false);
  const appSecretSource = settings?.app_secret_source ?? (settings?.has_app_secret ? "settings" : null);
  const verifyTokenSource = settings?.verify_token_source ?? (settings?.has_verify_token ? "settings" : null);

  const loadOverview = useCallback(async () => {
    if (!whatsapp || tab === "internal") return;
    setError("");
    const results = await Promise.allSettled([
      api("/notifications/overview"), api("/notifications/settings"),
      api("/notifications/templates"),
    ]);
    const [overviewResult, settingsResult, templatesResult] = results;
    if (overviewResult.status === "fulfilled") setOverview(overviewResult.value as NotificationOverview);
    else setError((overviewResult.reason as Error).message || tx("تعذر تحميل ملخص الإشعارات", "Could not load notification overview"));
    if (settingsResult.status === "fulfilled") setSettings(settingsResult.value as NotificationSettings);
    else setError((settingsResult.reason as Error).message || tx("تعذر تحميل الإعدادات", "Could not load settings"));
    if (templatesResult.status === "fulfilled") setTemplates((templatesResult.value.rows || []) as WhatsAppTemplate[]);
    else setError((templatesResult.reason as Error).message || tx("تعذر تحميل القوالب", "Could not load templates"));
  }, [whatsapp, tab]);
  useEffect(() => { void loadOverview(); }, [loadOverview, refresh]);
  useEffect(() => {
    if (!settings) return;
    setSettingsForm((form) => ({ ...form, waba_id: settings.waba_id || "", phone_number_id: settings.phone_number_id || "", graph_version: settings.graph_version || "", enabled: settings.enabled }));
  }, [settings]);
  useEffect(() => {
    if (!["compose", "templates"].includes(tab)) return;
    let active = true;
    Promise.all([api("/notifications/sections"), api(`/notifications/recipients?search=${encodeURIComponent(search)}&section_id=${encodeURIComponent(sectionId)}&limit=50&offset=${recipientOffset}`)])
      .then(([sectionResult, recipientResult]) => {
        if (!active) return;
        setSections(sectionResult.rows || []);
        setRecipients(recipientResult.rows || []);
        setRecipientTotal(recipientResult.total || 0);
      }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [tab, search, sectionId, recipientOffset, refresh]);
  useEffect(() => {
    if (tab !== "logs") return;
    let active = true;
    api(`/notifications/messages?status=${encodeURIComponent(messageStatus)}&search=${encodeURIComponent(messageSearch)}&limit=25&offset=${messageOffset}`)
      .then((result) => { if (active) { setMessages(result.rows || []); setMessageTotal(result.total || 0); } })
      .catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [tab, messageStatus, messageSearch, messageOffset, refresh]);
  useEffect(() => {
    if (tab !== "logs") return;
    let active = true;
    const timer = window.setInterval(() => {
      api(`/notifications/messages?status=${encodeURIComponent(messageStatus)}&search=${encodeURIComponent(messageSearch)}&limit=25&offset=${messageOffset}`)
        .then((result) => { if (active) { setMessages(result.rows || []); setMessageTotal(result.total || 0); } })
        .catch((e) => { if (active) setError(e.message); });
    }, 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [tab, messageStatus, messageSearch, messageOffset]);

  const approvedTemplates = useMemo(() => templates.filter((item) => item.status.toLowerCase() === "approved" && item.supported), [templates]);
  const selectedTemplate = templates.find((item) => String(item.id) === templateId);
  const bindingKey = selectedTemplate ? JSON.stringify([selectedTemplate.id, selectedTemplate.revision,
    selectedTemplate.status, selectedTemplate.variable_mapping]) : "";
  useEffect(() => {
    setVariableValues(initialVariableValues(selectedTemplate));
    previewVersion.current += 1;
    setPreviewPending(false); setPreview(null); setConfirmed(false); setRequestId("");
    // bindingKey contains every template field relevant to default selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindingKey]);
  const eligiblePreviewCount = preview?.recipients.filter((recipient) => recipient.eligible).length ?? 0;
  const mappedSources = selectedTemplate?.variable_mapping?.sources || [];
  const mappingRequired = Boolean(selectedTemplate?.parameter_count);
  const mappingReady = Boolean(selectedTemplate && (!mappingRequired || (
    selectedTemplate.variable_mapping?.valid
    && selectedTemplate.variable_mapping.template_signature === selectedTemplate.template_signature
    && mappedSources.length === selectedTemplate.parameter_count
  )));
  const hasAttendanceSource = mappedSources.some((source) => NOTIFICATION_VARIABLES.find((definition) => definition.key === source)?.group === "attendance");
  const valuesComplete = Boolean(selectedTemplate
    && variableValues.length === selectedTemplate.parameter_count
    && variableValues.every((value, index) => {
      if (value.mode === "auto") return true;
      const definition = NOTIFICATION_VARIABLES.find((item) => item.key === mappedSources[index]);
      return Boolean(value.value && (value.mode === "record" ? value.value.trim() : manualValueValid(definition?.kind, value.value)));
    })
    && mappedSources.every((source) => {
      const definition = NOTIFICATION_VARIABLES.find((item) => item.key === source);
      return Boolean(definition && variableAllowed(definition, user.permissions || []));
    }));
  const parametersComplete = Boolean(mappingReady && valuesComplete && (!hasAttendanceSource || attendanceDate));
  const previewReady = Boolean(preview && preview.recipients.length === selectedIds.length
    && Boolean(preview.preview_token)
    && preview.recipients.every((recipient) => selectedIds.includes(recipient.id))
    && eligiblePreviewCount === selectedIds.length
    && parametersComplete);
  const resetIntent = () => {
    previewVersion.current += 1;
    setPreviewPending(false);
    setPreview(null);
    setConfirmed(false);
    setRequestId("");
    setSendMessage("");
  };
  const loadPreview = async () => {
    setError(""); setPreview(null); setConfirmed(false); setSendMessage("");
    if (!selectedTemplate || !selectedTemplate.supported || selectedTemplate.status.toLowerCase() !== "approved") { setError(tx("اختر قالباً نصياً معتمداً ومدعوماً.", "Choose an approved, supported text template.")); return; }
    if (!selectedIds.length) { setError(tx("اختر مستلماً واحداً على الأقل.", "Select at least one recipient.")); return; }
    if (!mappingReady) { setError(tx("عيّن مصادر المتغيرات في تبويب القوالب أولاً.", "Assign variable sources in the Templates tab first.")); return; }
    if (!valuesComplete) { setError(tx("أكمل القيم المطلوبة وتحقق من صلاحيات مصادر المتغيرات.", "Complete required values and check your permission for each variable source.")); return; }
    if (hasAttendanceSource && !attendanceDate) { setError(tx("اختر تاريخ يوم العمل لبيانات الحضور.", "Choose the attendance accounting date.")); return; }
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
      if (hasAttendanceSource) payload.attendance_date = attendanceDate;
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
    setRequestId(id); setBusy(true); setSendPending(true); setError(""); setSendMessage("");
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
      if (hasAttendanceSource) payload.attendance_date = attendanceDate;
      const result = await api("/notifications/messages", { method: "POST", body: JSON.stringify(payload) });
      setSendMessage(result.duplicate ? tx("هذا الطلب مسجل مسبقاً؛ لم تُنشأ دفعة جديدة.", "This intent was already recorded; no new batch was created.") : tx(`تمت إضافة ${result.queued} رسالة إلى قائمة الانتظار. القبول لا يعني التسليم.`, `${result.queued} messages queued. Provider acceptance is not delivery.`));
      setRequestId(""); setConfirmed(false); setPreview(null); setSelectedIds([]); setRefresh((n) => n + 1);
    } catch (e) {
      if ((e as Error & { code?: string }).code === "PREVIEW_REQUIRED") {
        resetIntent();
        setError(tx("تغيرت بيانات المعاينة أو انتهت صلاحيتها؛ لم تُجدول أي رسالة. أعد المعاينة ثم أكد الإرسال.", "Preview data changed or expired; no messages were queued. Preview again before confirming send."));
      } else {
        setError(`${(e as Error).message} ${tx("أعد المحاولة للطلب نفسه فقط؛ لن يتغير معرّف الطلب.", "Retry this same intent only; its request ID is retained.")}`);
      }
    } finally { setBusy(false); setSendPending(false); }
  };
  const saveSettings = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError(""); setSaved("");
    const secretInvalid = (appSecretSource !== "environment" && settingsForm.app_secret.length > 0 && (settingsForm.app_secret.length < 16 || settingsForm.app_secret.length > 500))
      || (verifyTokenSource !== "environment" && settingsForm.verify_token.length > 0 && (settingsForm.verify_token.length < 16 || settingsForm.verify_token.length > 500));
    if (secretInvalid) { setBusy(false); setError(tx("يجب أن تكون القيم الجديدة للأسرار بين 16 و500 حرفاً.", "New credential values must be between 16 and 500 characters.")); return; }
    try {
      const body: Record<string, unknown> = { waba_id: settingsForm.waba_id, phone_number_id: settingsForm.phone_number_id, graph_version: settingsForm.graph_version, enabled: settingsForm.enabled };
      if (appSecretSource !== "environment" && settingsForm.app_secret) body.app_secret = settingsForm.app_secret;
      if (verifyTokenSource !== "environment" && settingsForm.verify_token) body.verify_token = settingsForm.verify_token;
      const result = await api("/notifications/settings", { method: "PUT", body: JSON.stringify(body) });
      setSettings(result); setSettingsForm((f) => ({ ...f, app_secret: "", verify_token: "" })); setSaved(tx("تم حفظ إعدادات واتساب.", "WhatsApp settings saved."));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const testConnection = async () => {
    setBusy(true); setConnectionResult(""); setError("");
    try { const result = await api("/notifications/connection/test", { method: "POST", body: "{}" }); setConnectionResult(`${tx("تم الاتصال", "Connected")} · ${result.phone?.display_phone_number || result.phone?.id} · ${result.phone?.verified_name || ""}`); }
    catch (e) { const message = (e as Error).message; setError(/190/.test(message) ? `${message} ${tx("تحقق من صلاحية رمز الوصول ومراجعة Meta والتطبيق ورقم الهاتف في البيئة الحالية، ثم أعد اختبار الاتصال.", "Check the access token's validity, Meta app review, and phone-number assignment in this environment, then test again.")}` : message); } finally { setBusy(false); }
  };
  const syncTemplates = async () => {
    setBusy(true); setError("");
    try { const result = await api("/notifications/templates/sync", { method: "POST", body: "{}" }); setSaved(tx(`تمت مزامنة ${result.count} قالباً.`, `${result.count} templates synchronized.`)); setRefresh((n) => n + 1); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const createTemplate = async (event: FormEvent) => {
    event.preventDefault();
    if (!window.confirm(tx("سيُرسل هذا النص إلى Meta لمراجعته خارجياً. هل تريد المتابعة؟", "This text will be submitted to Meta for external review. Continue?"))) return;
    setTemplateBusy(true); setError(""); setSaved("");
    try { await api("/notifications/templates", { method: "POST", body: JSON.stringify(templateForm) }); setTemplateForm({ name: "", language: "ar", category: "UTILITY", body: "" }); setSaved(tx("تم إرسال القالب للمراجعة.", "Template submitted for review.")); setRefresh((n) => n + 1); }
    catch (e) { setError((e as Error).message); } finally { setTemplateBusy(false); }
  };
  const toggleConsent = async (recipient: NotificationRecipient) => {
    const next = !recipient.consented;
    const prompt = next
      ? tx("تأكيد موثق: هل لديك موافقة صريحة من هذا الموظف على تلقي رسائل واتساب؟", "Confirm recorded explicit consent from this employee to receive WhatsApp messages?")
      : tx("هل تريد إلغاء تسجيل الموافقة؟", "Remove this recorded consent?");
    if (!window.confirm(prompt)) return;
    setError("");
    try { await api(`/notifications/recipients/${recipient.id}/consent`, { method: "PATCH", body: JSON.stringify({ consented: next }) }); setRefresh((n) => n + 1); }
    catch (e) { setError((e as Error).message); }
  };
  const messageAction = async (message: NotificationMessage, action: "retry" | "cancel") => {
    const endpoint = `/notifications/messages/${message.id}/${action}`;
    if (action === "retry" && (message.status !== "failed" || !message.retryable)) return;
    if (action === "cancel" && message.status !== "queued") return;
    if (!window.confirm(action === "retry" ? tx("إعادة محاولة هذه الرسالة الفاشلة؟", "Retry this failed message?") : tx("إلغاء الرسالة قبل الإرسال؟", "Cancel this queued message?"))) return;
    setError("");
    try { await api(endpoint, { method: "POST", body: "{}" }); setRefresh((n) => n + 1); }
    catch (e) { setError((e as Error).message); }
  };
  const tabs = [
    ["internal", tx("تنبيهاتي", "My notifications"), MessageSquareText],
    ...(whatsapp ? [
    ["compose", tx("إرسال رسالة", "Compose"), Send],
    ["templates", tx("القوالب والموافقة", "Templates & consent"), MessageSquareText],
     ["archive", tx("أرشيف واتساب", "WhatsApp archive"), Archive],
     ["logs", tx("سجل قائمة الإرسال", "Sending queue log"), Activity],
    ["attendance", tx("رسائل الحضور", "Attendance messages"), Clock3],
    ["settings", tx("اتصال واتساب", "WhatsApp connection"), Settings2],
    ] as const : []),
  ] as const;
  const inputText = (id: string, label: string, value: string, onChange: (value: string) => void, props: InputHTMLAttributes<HTMLInputElement> = {}) => <div className="field"><label htmlFor={id}>{label}</label><input id={id} value={value} onChange={(e) => onChange(e.target.value)} {...props} /></div>;

  return <div className="notify-page">
    <header className="notify-hero"><div><div className="eyebrow">{tx("التنبيهات الداخلية والتواصل التشغيلي", "INTERNAL NOTIFICATIONS & OPERATIONS MESSAGING")}</div><h2>{tx("مركز الإشعارات", "Notifications center")}</h2><p>{tx("تنبيهاتك الخاصة وإدارة الإرسال حسب الصلاحيات. إرسال واتساب لا يثبت التسليم.", "Your private notifications and permission-controlled delivery. WhatsApp submission is not proof of delivery.")}</p></div><div className="notify-hero-mark" aria-hidden="true"><MessageSquareText size={30} /></div></header>
    {error && <div className="error" role="alert">{error}<button className="btn btn-plain" type="button" onClick={() => setRefresh((n) => n + 1)}>{tx("إعادة المحاولة", "Retry")}</button></div>}
    {saved && <div className="success" role="status"><Check size={16} />{saved}</div>}
    {tab !== "internal" && (overview ? <section className="notify-summary" aria-label={tx("ملخص الإشعارات", "Notifications summary")}>
      {[
        [tx("إجمالي الرسائل", "Messages total"), overview.total], [tx("الموافقة المسجلة", "Consented employees"), overview.opted_in_users],
        [tx("قوالب معتمدة", "Approved templates"), overview.approved_templates], [tx("في الانتظار", "Queued"), overview.counts.queued || 0],
        [tx("تم التسليم", "Delivered"), overview.counts.delivered || 0],
      ].map(([label, value]) => <div className="notify-metric" key={String(label)}><span>{label}</span><strong>{value}</strong></div>)}
    </section> : <div className="notify-skeleton" aria-label={tx("جارٍ التحميل", "Loading")}><div className="skeleton" /><div className="skeleton" /></div>)}
    <div className="notify-note"><strong>{tx("النطاق الحالي", "Available now")}: </strong>{tx("التنبيهات الداخلية وواتساب حسب الصلاحيات. الرسائل النصية غير مفعّلة. رسائل الحضور لها إعدادات مستقلة وهي متوقفة افتراضيًا؛ كلمات المرور المحفوظة لا تُرسل.", "Internal notifications and WhatsApp according to permissions. SMS is disabled. Attendance messages have separate settings and are disabled by default; stored passwords are never sent.")}</div>
    <div className="notify-tabs" role="tablist" aria-label={tx("أقسام الإشعارات", "Notification sections")}>
      {tabs.map(([id, label, Icon]) => <button type="button" key={id} role="tab" id={`notify-tab-${id}`} aria-controls={`notify-panel-${id}`} aria-selected={tab === id} onClick={() => setTab(id)}><Icon size={16} />{label}</button>)}
    </div>
    <section className="notify-panel" id={`notify-panel-${tab}`} role="tabpanel" aria-labelledby={`notify-tab-${tab}`}>
      {tab === "internal" && <InternalNotifications key={`${user.id}:${JSON.stringify(user.permissions)}`} user={user} />}
      {tab === "compose" && <><div className="notify-panel-head"><h3>{tx("رسالة بقالب معتمد", "Approved-template message")}</h3><span className="notify-tag"><ShieldCheck size={14} />{tx("لا توجد رسالة حرة", "No free-text sending")}</span></div><div className="notify-panel-body">
        {!sender && <div className="notify-note warning">{tx("لديك صلاحية العرض فقط. الإرسال متاح للمخوّلين.", "View only. Sending requires an authorized role.")}</div>}
        <div className="notify-grid">
          <div className="field wide"><label htmlFor="notify-template">{tx("القالب النصي المعتمد", "Approved text template")}</label><select id="notify-template" disabled={sendPending} value={templateId} onChange={(e) => { setTemplateId(e.target.value); resetIntent(); setAttendanceDate(""); const t = templates.find((x) => String(x.id) === e.target.value); setVariableValues(initialVariableValues(t)); }}><option value="">{tx("اختر قالباً", "Choose a template")}</option>{approvedTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.language} · {t.category}</option>)}</select>
            {selectedTemplate?.body && <div className="notify-note" style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{selectedTemplate.body}</div>}
             {selectedTemplate && selectedTemplate.parameter_count > 0 && !mappingReady && <div className="notify-note warning notify-mapping-prompt" role="status">
               <span>{tx("لم تُسند مصادر هذا القالب أو أصبح الربط قديماً. أكمل الربط في تبويب القوالب قبل المعاينة.", "This template has no current variable mapping. Assign its sources in Templates before previewing.")}</span>
               <button type="button" className="btn btn-muted" onClick={() => { resetIntent(); setTab("templates"); }}>{tx("فتح القوالب", "Open Templates")}</button>
             </div>}
          </div>
          <div className="field"><label htmlFor="notify-category">{tx("تصنيف الرسالة", "Message category")}</label><select id="notify-category" disabled={sendPending} value={category} onChange={(e) => { setCategory(e.target.value as typeof category); resetIntent(); }}><option value="administrative">{tx("إدارية", "Administrative")}</option><option value="attendance">{tx("الحضور", "Attendance")}</option><option value="account">{tx("الحساب", "Account")}</option></select><small className="cell-sub">{tx("التصنيف للتنظيم فقط؛ لا يفعّل أي أتمتة.", "Labels only; does not activate automation.")}</small></div>
          <div className="field"><label htmlFor="notify-section">{tx("القسم", "Section")}</label><select id="notify-section" disabled={sendPending} value={sectionId} onChange={(e) => { setSectionId(e.target.value); setRecipientOffset(0); setSelectedIds([]); resetIntent(); }}><option value="">{tx("كل الأقسام", "All sections")}</option>{sections.map((section) => <option key={section.id} value={section.id}>{i18n.language === "en" ? section.name : section.name_ar || section.name}</option>)}</select></div>
          {selectedTemplate && mappingReady && <div className="field wide"><VariableValueFields template={selectedTemplate} values={variableValues} permissions={user.permissions || []} disabled={sendPending} onChange={(values) => { setVariableValues(values); resetIntent(); }} /></div>}
          {selectedTemplate && mappingReady && hasAttendanceSource && <div className="field">
            <label htmlFor="attendance-context-date">{tx("تاريخ يوم الحضور", "Attendance accounting date")}</label>
            <input id="attendance-context-date" type="date" value={attendanceDate} disabled={sendPending} required onChange={(event) => { setAttendanceDate(event.target.value); resetIntent(); }} />
            <small className="cell-sub">{tx("يُستخدم هذا اليوم لتحديد الوردية لكل مستلم.", "This date selects the shift accounting day for every recipient.")}</small>
          </div>}
          <div className="field wide"><label htmlFor="recipient-search">{tx("البحث عن موظف", "Find an employee")}</label><div className="notify-toolbar"><input id="recipient-search" type="search" disabled={sendPending} value={search} onChange={(e) => { setSearch(e.target.value); setRecipientOffset(0); resetIntent(); }} placeholder={tx("الاسم أو اسم المستخدم", "Name or username")} /><span>{recipientTotal} {tx("نتيجة", "results")}</span></div>
            <div className="notify-recipient-list" aria-label={tx("المستلمون", "Recipients")}>{recipients.map((r) => <label className="notify-recipient" key={r.id}><input type="checkbox" checked={selectedIds.includes(r.id)} disabled={sendPending || !r.consented || !r.phone} onChange={(e) => { setSelectedIds((ids) => e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id)); resetIntent(); }} /><span><strong>{i18n.language === "en" ? r.name : r.name_ar || r.name}</strong><small>{r.phone || tx("لا يوجد رقم هاتف", "No phone number")}</small></span><span className={`notify-tag ${r.consented ? "good" : "bad"}`}>{r.consented ? tx("موافقة مسجلة", "Consented") : tx("لا توجد موافقة", "No consent")}</span></label>)}
              {!recipients.length && <div className="notify-empty"><strong>{tx("لا يوجد مستلم مطابق", "No matching recipients")}</strong>{tx("الموظف يحتاج رقماً وموافقة صريحة مسجلة.", "A recipient needs a phone number and explicit recorded consent.")}</div>}</div>
            <div className="notify-pagination"><button className="btn btn-muted" disabled={sendPending || !recipientOffset} onClick={() => setRecipientOffset(Math.max(0, recipientOffset - 50))}><ChevronLeft size={16} />{tx("السابق", "Previous")}</button><span>{recipientOffset + 1}–{Math.min(recipientOffset + 50, recipientTotal)} / {recipientTotal}</span><button className="btn btn-muted" disabled={sendPending || recipientOffset + 50 >= recipientTotal} onClick={() => setRecipientOffset(recipientOffset + 50)}>{tx("التالي", "Next")}<ChevronRight size={16} /></button></div>
          </div>
        </div>
        <div className="notify-toolbar"><button className="btn btn-primary" disabled={busy || previewPending || sendPending || !sender || !selectedTemplate || !selectedIds.length || !parametersComplete} onClick={() => void loadPreview()}><Activity size={16} />{previewPending ? tx("جارٍ التحضير…", "Preparing…") : tx("معاينة الأهلية والرسالة", "Preview message & eligibility")}</button></div>
        {sendMessage && <div className="success" role="status"><Check size={16} />{sendMessage}</div>}
        {preview && <div className="notify-panel" style={{ marginTop: 18 }}><div className="notify-panel-head"><h3>{tx("معاينة قبل الإرسال", "Pre-send preview")}: {preview.template_name} · {preview.language}</h3><span className={`notify-tag ${eligiblePreviewCount === preview.recipients.length ? "good" : "bad"}`}>{eligiblePreviewCount}/{preview.recipients.length} {tx("مؤهل", "eligible")}</span></div><div className="notify-panel-body">
          <div className="notify-recipient-list">{preview.recipients.map((r) => <article className="notify-recipient notify-preview-recipient" key={r.id}><div className="notify-preview-person"><strong>{i18n.language === "en" ? r.name : r.name_ar || r.name}</strong><small>{r.phone}</small></div><span className={`notify-tag ${r.eligible ? "good" : "bad"}`}>{r.eligible ? tx("مؤهل", "Eligible") : eligibilityReasonCopy(r.reason)}</span><p className="notify-preview-body">{r.body}</p></article>)}</div>
          <label className="notify-note warning" style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 14 }}><input type="checkbox" disabled={sendPending} checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span>{tx("أؤكد إرسال هذه الرسالة إلى المستلمين المؤهلين أعلاه. سيتم إرسالها إلى مزود خارجي.", "I confirm sending this message to the eligible recipients above. It will be submitted to an external provider.")}</span></label>
          {!settings?.enabled && <div className="error" role="status">{tx("الإرسال معطّل من إعدادات واتساب.", "Sending is disabled in WhatsApp settings.")}</div>}
          {requestId && <div className="notify-note warning">{tx("معرّف النية محفوظ للمحاولة نفسها:", "Intent ID retained for this same retry:")} <code dir="ltr">{requestId}</code></div>}
          <div className="notify-toolbar" style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={busy || sendPending || !sender || !settings?.enabled || !confirmed || !previewReady} onClick={() => void send()}><Send size={16} />{sendPending ? tx("جارٍ الإرسال…", "Sending…") : requestId ? tx("إعادة المحاولة للنية نفسها", "Retry same intent") : tx("تأكيد الإرسال", "Confirm send")}</button><button className="btn btn-muted" disabled={sendPending} onClick={resetIntent}>{tx("إلغاء المعاينة", "Discard preview")}</button></div>
        </div></div>}
      </div></>}
      {tab === "templates" && <><div className="notify-panel-head"><h3>{tx("القوالب والموافقة", "Templates & consent")}</h3>{manager && <button className="btn btn-muted" disabled={busy} onClick={() => void syncTemplates()}><RefreshCw size={15} />{tx("مزامنة Meta", "Sync Meta")}</button>}</div><div className="notify-panel-body">
        {manager && <form onSubmit={createTemplate} className="notify-panel" style={{ marginBottom: 18 }}><div className="panel-head"><h3>{tx("إرسال قالب نصي للمراجعة", "Submit text template for review")}</h3></div><div className="integration-form" style={{ padding: 16 }}>
          {inputText("template-name", tx("اسم القالب", "Template name"), templateForm.name, (v) => setTemplateForm({ ...templateForm, name: v }), { required: true, pattern: "[a-z0-9_]+", autoComplete: "off" })}
          <div className="field"><label htmlFor="template-language">{tx("اللغة", "Language")}</label><input id="template-language" value={templateForm.language} onChange={(e) => setTemplateForm({ ...templateForm, language: e.target.value })} required /></div>
          <div className="field"><label htmlFor="template-category">{tx("فئة Meta", "Meta category")}</label><select id="template-category" value={templateForm.category} onChange={(e) => setTemplateForm({ ...templateForm, category: e.target.value })}><option value="UTILITY">UTILITY</option><option value="MARKETING">MARKETING</option></select></div>
          <div className="field wide"><label htmlFor="template-body">{tx("نص الرسالة فقط", "Text body only")}</label><textarea id="template-body" value={templateForm.body} onChange={(e) => setTemplateForm({ ...templateForm, body: e.target.value })} required /></div>
          <div className="wide"><button className="btn btn-primary" disabled={templateBusy}><Send size={15} />{templateBusy ? tx("جارٍ الإرسال…", "Submitting…") : tx("إرسال إلى Meta للمراجعة", "Submit to Meta for review")}</button></div>
        </div></form>}
        <div className="integration-layout">{templates.map((t) => <article className="notify-template" key={t.id}><div className="notify-template-head"><strong>{t.name}</strong><span className={`notify-tag ${t.status.toLowerCase() === "approved" ? "good" : "unknown"}`}>{t.status}</span></div><div className="integration-meta"><span>{t.language}</span><span>{t.category}</span><span>{t.parameter_count} {tx("متغير", "parameters")}</span></div><p>{t.body || t.unsupported_reason || tx("لا يوجد نص متاح.", "No body available.")}</p>{!t.supported && <span className="notify-tag bad"><AlertTriangle size={13} />{t.unsupported_reason || tx("نوع غير مدعوم للإرسال", "Unsupported for sending")}</span>}
          <VariableMappingEditor
            key={`${t.id}-${t.template_signature || ""}-${t.variable_mapping?.revision || "unmapped"}`}
            template={t}
            permissions={user.permissions || []}
            canManage={manager}
            onSaved={(updated) => { setTemplates((current) => current.map((item) => item.id === updated.id ? updated : item)); if (String(updated.id) === templateId) { setVariableValues(initialVariableValues(updated)); setAttendanceDate(""); } resetIntent(); setSaved(tx("تم حفظ ربط المتغيرات لهذا القالب واللغة.", "Variable mapping saved for this template and language.")); }}
            onError={(message) => setError(message)}
          />
        </article>)}
          {!templates.length && <div className="notify-empty"><strong>{tx("لا توجد قوالب بعد", "No templates yet")}</strong>{tx("زامن القوالب المعتمدة من Meta. لا تُرسل أنواع القوالب غير المدعومة.", "Sync approved templates from Meta. Unsupported template types cannot be sent.")}</div>}</div>
        <div className="notify-panel" style={{ marginTop: 18 }}><div className="panel-head"><h3>{tx("موافقة الموظفين", "Employee consent")}</h3><span className="notify-tag"><Users size={14} />{tx("موافقة صريحة فقط", "Explicit opt-in only")}</span></div><div className="notify-log-list">{recipients.slice(0, 50).map((r) => <div className="notify-log-row" key={r.id}><strong>{i18n.language === "en" ? r.name : r.name_ar || r.name}</strong><span>{r.phone || "—"}</span><span className={`notify-tag ${r.consented ? "good" : "bad"}`}>{r.consented ? tx("موافقة مسجلة", "Consented") : tx("غير موافق", "Not consented")}</span>{manager && <button className="btn btn-muted" onClick={() => void toggleConsent(r)}>{r.consented ? tx("إزالة الموافقة", "Remove consent") : tx("تأكيد الموافقة", "Record consent")}</button>}</div>)}{!recipients.length && <div className="notify-empty">{tx("لا توجد نتائج.", "No results.")}</div>}</div></div>
      </div></>}
      {tab === "archive" && <WhatsAppArchive manager={manager} />}
      {tab === "logs" && <><div className="notify-panel-head"><h3>{tx("حالة كل رسالة", "Per-message status")}</h3><div className="notify-toolbar"><select aria-label={tx("تصفية حسب الحالة", "Filter by status")} value={messageStatus} onChange={(e) => { setMessageStatus(e.target.value); setMessageOffset(0); }}><option value="">{tx("كل الحالات", "All statuses")}</option>{MESSAGE_STATUSES.map((status) => <option key={status} value={status}>{statusCopy(status)}</option>)}</select><input type="search" aria-label={tx("البحث في الرسائل", "Search messages")} placeholder={tx("بحث", "Search")} value={messageSearch} onChange={(e) => { setMessageSearch(e.target.value); setMessageOffset(0); }} /><button className="btn btn-muted" onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={15} />{tx("تحديث", "Refresh")}</button></div></div><div className="notify-log-list">
        {messages.map((m) => <article className="notify-log-row" key={m.id}><div><strong>{m.recipient_name || "—"}</strong><small className="cell-sub">{m.phone || "—"} · {m.template_name}</small></div><span className={`notify-tag ${statusClass(m.status)}`}>{statusCopy(m.status)}</span><span><small>{tx("تحديث", "Updated")}: {fmt(m.updated_at)}</small><small className="cell-sub">{tx("المحاولات", "Attempts")}: {m.attempts} · {m.error_code || ""}</small></span><div className="notify-log-actions">{m.status === "failed" && m.retryable && <button className="btn btn-muted" onClick={() => void messageAction(m, "retry")}>{tx("إعادة المحاولة", "Retry")}</button>}{m.status === "queued" && <button className="btn btn-danger" onClick={() => void messageAction(m, "cancel")}>{tx("إلغاء", "Cancel")}</button>}</div></article>)}
        {!messages.length && <div className="notify-empty"><strong>{tx("لا توجد رسائل في السجل", "No messages in this log")}</strong>{tx("ستظهر الرسائل بعد إرسالها إلى قائمة الانتظار.", "Messages appear here once queued.")}</div>}
      </div><div className="notify-pagination"><button className="btn btn-muted" disabled={!messageOffset} onClick={() => setMessageOffset(Math.max(0, messageOffset - 25))}>{tx("السابق", "Previous")}</button><span>{messageTotal ? messageOffset + 1 : 0}–{Math.min(messageOffset + 25, messageTotal)} / {messageTotal}</span><button className="btn btn-muted" disabled={messageOffset + 25 >= messageTotal} onClick={() => setMessageOffset(messageOffset + 25)}>{tx("التالي", "Next")}</button></div></>}
      {tab === "attendance" && <><AttendanceNotificationControls manager={manager} templates={templates} /><AttendanceReadiness statusCopy={statusCopy} /></>}
      {tab === "settings" && <><div className="notify-panel-head"><h3>{tx("تهيئة اتصال WhatsApp Business", "WhatsApp Business connection")}</h3><span className={`notify-tag ${settings?.enabled ? "good" : "bad"}`}>{settings?.enabled ? tx("الإرسال مفعّل", "Sending enabled") : tx("الإرسال متوقف", "Sending disabled")}</span></div><div className="notify-panel-body">
        {!manager && <div className="notify-note warning">{tx("إعدادات للعرض فقط. مفاتيح الاتصال الحساسة لا تُعرض بعد الحفظ.", "Read-only settings. Sensitive credentials are never shown after saving.")}</div>}
         <WhatsAppRuntimePanel />
        <form className="notify-grid" onSubmit={saveSettings}>
          {inputText("waba-id", "WABA ID", settingsForm.waba_id, (v) => setSettingsForm({ ...settingsForm, waba_id: v }), { disabled: !manager || !settings, autoComplete: "off" })}
          {inputText("phone-number-id", tx("معرّف رقم الهاتف", "Phone number ID"), settingsForm.phone_number_id, (v) => setSettingsForm({ ...settingsForm, phone_number_id: v }), { disabled: !manager || !settings, autoComplete: "off" })}
          {inputText("graph-version", "Graph API version", settingsForm.graph_version, (v) => setSettingsForm({ ...settingsForm, graph_version: v }), { disabled: !manager || !settings, autoComplete: "off" })}
           {appSecretSource !== "environment" && <div className="field"><label htmlFor="app-secret">{tx("سر التطبيق", "App secret")}</label><input id="app-secret" type="password" value={settingsForm.app_secret} minLength={16} maxLength={500} autoComplete="new-password" disabled={!manager || !settings} onChange={(e) => setSettingsForm({ ...settingsForm, app_secret: e.target.value })} aria-describedby="app-secret-help" /><small id="app-secret-help" className="cell-sub">{appSecretSource === "settings" ? tx("قيمة محفوظة؛ لن تُعرض هنا. أدخل قيمة جديدة للاستبدال.", "A value is saved; it is never shown here. Enter a new value to replace it.") : tx("16 إلى 500 حرفاً؛ القيمة لا تظهر بعد الحفظ.", "16–500 characters; the value is never shown after saving.")} · {tx("المصدر", "Source")}: {appSecretSource === "settings" ? tx("إعدادات واتساب", "WhatsApp settings") : tx("غير مضبوط", "Not configured")}</small></div>}
           {appSecretSource === "environment" && <div className="field"><span className="notify-source-label">{tx("سر التطبيق", "App secret")}</span><div className="notify-source"><code dir="ltr">META_APP_SECRET</code>{tx("من أسرار المشروع", "Provided by project Secrets")}<small>{tx("لن يتم طلبه أو حفظ قيمة بديلة من هذه الشاشة.", "This screen will not request or save an override.")}</small></div></div>}
           {verifyTokenSource !== "environment" && <div className="field"><label htmlFor="verify-token">{tx("رمز التحقق", "Verify token")}</label><input id="verify-token" type="password" value={settingsForm.verify_token} minLength={16} maxLength={500} autoComplete="new-password" disabled={!manager || !settings} onChange={(e) => setSettingsForm({ ...settingsForm, verify_token: e.target.value })} aria-describedby="verify-token-help" /><small id="verify-token-help" className="cell-sub">{verifyTokenSource === "settings" ? tx("قيمة محفوظة؛ لن تُعرض هنا. أدخل قيمة جديدة للاستبدال.", "A value is saved; it is never shown here. Enter a new value to replace it.") : tx("16 إلى 500 حرفاً؛ القيمة لا تظهر بعد الحفظ.", "16–500 characters; the value is never shown after saving.")} · {tx("المصدر", "Source")}: {verifyTokenSource === "settings" ? tx("إعدادات واتساب", "WhatsApp settings") : tx("غير مضبوط", "Not configured")}</small></div>}
           {verifyTokenSource === "environment" && <div className="field"><span className="notify-source-label">{tx("رمز التحقق", "Verify token")}</span><div className="notify-source"><code dir="ltr">META_VERIFY_TOKEN</code>{tx("من أسرار المشروع", "Provided by project Secrets")}<small>{tx("لن يتم طلبه أو حفظ قيمة بديلة من هذه الشاشة.", "This screen will not request or save an override.")}</small></div></div>}
           <div className="field"><span className="notify-source-label">{tx("رمز الوصول", "Access token")}</span><div className="notify-source">{settings?.access_token_source === "environment" ? <><code dir="ltr">META_ACCESS_TOKEN</code>{tx("من أسرار المشروع", "Project Secrets")}</> : tx("موصل واتساب", "WhatsApp connector")}<small>{settings?.has_access_token ? tx("مهيأ؛ القيمة محمية ولا تُعرض.", "Configured; value is protected and never shown.") : tx("استخدم اختبار الاتصال للتحقق من موصل واتساب.", "Use the connection test to check the WhatsApp connector.")}</small></div></div>
          <div className="field wide"><label className="check-row"><input type="checkbox" checked={settingsForm.enabled} disabled={!manager || !settings} onChange={(e) => setSettingsForm({ ...settingsForm, enabled: e.target.checked })} />{tx("السماح بالإرسال الخارجي", "Allow external sending")}</label></div>
           <div className="field wide"><label>{tx("مسار Webhook", "Webhook path")}</label><code className="notify-code">{settings?.webhook_path || "/api/notifications/webhook"}</code></div>
           <div className="field wide"><div className="notify-note">{tx("استقبال Webhook منفصل عن خيار السماح بالإرسال. يتم حفظ بيانات الرسائل والنص وبيانات وصفية للمرفقات فقط؛ لا تُحفظ ملفات الصور أو الصوت أو الفيديو نفسها.", "Webhook receiving is independent from the external sending switch. Message records, text and attachment metadata are retained; media binaries such as images, audio and video are not.")}</div></div>
          {manager && <div className="wide notify-toolbar"><button className="btn btn-primary" disabled={busy || !settings}><Check size={16} />{tx("حفظ الإعدادات", "Save settings")}</button><button type="button" className="btn btn-muted" disabled={busy || !settings} onClick={() => void testConnection()}><CheckCircle2 size={16} />{tx("اختبار الاتصال", "Test connection")}</button>{connectionResult && <span className="notify-tag good">{connectionResult}</span>}</div>}
        </form>
         <div className="notify-note" style={{ marginTop: 12 }}><Clock3 size={16} style={{ verticalAlign: "middle" }} /> {tx("يتطلب الإرسال موافقة موثقة وقالباً معتمداً وتأكيداً يدوياً. القبول من Meta لا يثبت التسليم. تغييرات الأسرار تتطلب إعادة تشغيل أو إعادة نشر الخدمة في البيئة الصحيحة.", "Sending requires recorded consent, an approved template, and manual confirmation. Meta acceptance does not establish delivery. Secret changes require restarting or republishing the service in the correct environment.")}</div>
      </div></>}
    </section>
  </div>;
}
