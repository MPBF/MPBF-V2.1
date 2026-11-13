import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import i18n from "../../i18n";
import { api } from "../../lib/app-api";

import type { WhatsAppRuntimeStatus } from "../../../../shared/whatsapp-archive";

const tx = (ar: string, en: string) => i18n.language === "en" ? en : ar;
const date = (value: string | null) => value
  ? new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", { dateStyle: "medium", timeStyle: "short", calendar: "gregory", timeZone: "Asia/Riyadh" }).format(new Date(value))
  : tx("لا يوجد سجل", "No record yet");

export default function WhatsAppRuntimePanel() {
  const [status, setStatus] = useState<WhatsAppRuntimeStatus | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setStatus(await api("/notifications/whatsapp/status") as WhatsAppRuntimeStatus); }
    catch (e) { setError((e as Error).message || tx("تعذر تحميل حالة التشغيل.", "Could not load runtime status.")); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const hookPath = "/api/notifications/webhook";
  const productionHook = status?.sync.primary_url ? `${status.sync.primary_url}${hookPath}` : null;
  return <section className="notify-runtime" aria-labelledby="notify-runtime-title">
    <div className="notify-runtime-head">
      <div><span className="notify-runtime-kicker">{tx("حالة التشغيل والأرشيف", "RUNTIME & ARCHIVE")}</span><h4 id="notify-runtime-title">{tx("أين تُحفظ الرسائل؟", "Where messages are stored")}</h4></div>
      <button className="btn btn-muted" type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15} />{tx("تحديث الحالة", "Refresh status")}</button>
    </div>
    {loading && !status ? <div className="notify-runtime-skeleton" aria-label={tx("جارٍ تحميل الحالة", "Loading runtime status")}><span /><span /><span /></div> :
      error ? <div className="notify-inline-error" role="alert">{error}<button type="button" className="btn btn-muted" onClick={() => void load()}>{tx("إعادة المحاولة", "Retry")}</button></div> :
      status && <>
        <div className="notify-runtime-facts">
          <div><span>{tx("البيئة الحالية", "Current environment")}</span><strong>{status.environment === "production" ? tx("الإنتاج", "Production") : tx("التطوير", "Development")}</strong></div>
          <div><span>{tx("مخطط الأرشيف", "Archive schema")}</span><strong className={status.schema_ready ? "is-ready" : "is-warning"}>{status.schema_ready ? tx("جاهز", "Ready") : tx("غير جاهز", "Not ready")}</strong></div>
          <div><span>{tx("وضع المزامنة", "Sync role")}</span><strong>{status.sync.mode === "primary" ? tx("المصدر الأساسي", "Primary") : tx("نسخة مرآة", "Mirror")}</strong></div>
          <div><span>{tx("آخر Webhook مستلم", "Last webhook received")}</span><strong>{date(status.last_webhook_at)}</strong></div>
          <div><span>{tx("آخر مزامنة ناجحة", "Last successful sync")}</span><strong>{date(status.sync.last_success_at)}</strong></div>
        </div>
        <div className={`notify-runtime-sync ${status.sync.configured && status.sync.mode === "primary" ? "ready" : "pending"}`} role="status">
          {status.sync.configured && status.sync.mode === "primary" ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
          <span><strong>{status.sync.configured ? tx("مزامنة الأرشيف مهيأة", "Archive sync is configured") : tx("المزامنة غير مهيأة", "Archive sync is not configured")}</strong>
          <small>{status.sync.configured
            ? status.sync.mode === "mirror" ? tx("هذه البيئة تسحب رسائل الإنتاج وتزامن سجل الصادر؛ تستأنف المزامنة عند عودة التطوير للعمل.", "This environment pulls production messages and synchronizes the outbound archive; sync resumes when development runs.") : tx("هذه البيئة هي المصدر الأساسي؛ تحفظ رسائل ميتا حتى أثناء توقف التطوير.", "This is the primary environment; it stores Meta messages even while development is stopped.")
            : tx("لا تفترض أن التطوير يزامن تلقائياً مع الإنتاج. يعتمد الأرشيف على إعدادات المصدر الأساسي.", "Development does not automatically sync with production. Archive synchronization depends on primary-environment configuration.")}</small></span>
        </div>
        {status.sync.error_code && <div className="notify-runtime-error" role="status">{tx("رمز خطأ المزامنة الآمن", "Safe sync error code")}: <code dir="ltr">{status.sync.error_code}</code></div>}
        <div className="notify-webhook-address">
          <span>{tx("عنوان Webhook للإنتاج", "Production webhook URL")}</span>
          {productionHook ? <code dir="ltr">{productionHook}</code> : <><code dir="ltr">{hookPath}</code><small>{tx("المسار فقط؛ أضف أصل نطاق الإنتاج المعتمد يدوياً. لا تستخدم عنوان معاينة التطوير.", "Path only; prepend your approved production origin manually. Do not use a development preview URL.")}</small></>}
        </div>
        <p className="notify-runtime-footnote">{tx("استقبال Webhook لا يعني أن الإرسال الخارجي مفعّل. كل بيئة لها وجهة وإعدادات تشغيلها الخاصة.", "Receiving webhooks does not mean outbound sending is enabled. Each environment has its own runtime destination and configuration.")}</p>
      </>}
  </section>;
}
