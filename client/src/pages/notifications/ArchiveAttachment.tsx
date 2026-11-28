import { Download } from "lucide-react";
import { useState } from "react";
import type { WhatsAppArchiveMessage } from "../../../../shared/whatsapp-archive";
import i18n from "../../i18n";

const tx = (ar: string,en: string) => i18n.language === "en" ? en : ar;
const labels = () => ({
  not_saved:tx("لم يُحفظ الملف؛ البيانات الوصفية فقط","File not saved; metadata only"),
  primary:tx("تحقق من المرفق في المصدر الأساسي","Check attachment in the primary archive"),
  queued:tx("المرفق بانتظار الحفظ","Attachment queued"),
  downloading:tx("جارٍ تنزيل المرفق من ميتا","Downloading attachment from Meta"),
  uploading:tx("جارٍ حفظ المرفق الخاص","Saving private attachment"),
  stored:tx("الملف محفوظ بشكل دائم وخاص","File stored permanently and privately"),
  failed:tx("فشل حفظ المرفق بعد إعادة المحاولة","Attachment could not be saved after retries"),
  rejected:tx("لم يُحفظ: الحجم أو النوع أو التحقق الأمني غير مقبول","Not saved: size, type or security verification rejected"),
  capacity_exceeded:tx("لم يُحفظ: بلغ التخزين الحد المسموح","Not saved: storage limit reached"),
  uncertain:tx("تعذر تأكيد الحفظ؛ المساحة محجوزة للمراجعة","Storage outcome unconfirmed; space reserved for review"),
});
export default function ArchiveAttachment({message}:{message: WhatsAppArchiveMessage}) {
  const [busy,setBusy] = useState(false), [error,setError] = useState("");
  if (!["image","audio","video","document"].includes(message.message_type)) return null;
  const state = message.attachment?.state ?? "not_saved";
  const downloadable = state === "stored" || state === "primary";
  const download = async () => {
    setBusy(true);setError("");
    try {
      const response = await fetch(`/api/notifications/whatsapp/history/${encodeURIComponent(message.id)}/attachment`,{
        credentials:"include",redirect:"error",
      });
      if (!response.ok) {
        const detail = await response.json().catch(()=>({}));
        throw new Error((i18n.language === "en" ? detail.message_en : detail.message)
          || tx("تعذر تنزيل المرفق؛ قد لا يكون محفوظًا أو لم تعد لديك صلاحية.","Could not download the attachment; it may not be stored or you no longer have permission."));
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href=url;link.download="whatsapp-attachment";document.body.append(link);link.click();link.remove();
      } finally { window.setTimeout(()=>URL.revokeObjectURL(url),1000); }
    } catch(e) {
      setError(e instanceof Error ? e.message : tx("تعذر تنزيل المرفق","Could not download attachment"));
    } finally {setBusy(false);}
  };
  return <div className="notify-attachment">
    <span role="status">{labels()[state] ?? labels().not_saved}
      {message.attachment?.bytes ? ` · ${(message.attachment.bytes / (1024*1024)).toFixed(2)} MiB` : ""}
    </span>
    {downloadable && <button type="button" className="btn btn-muted" disabled={busy} onClick={()=>void download()}>
      <Download size={15} aria-hidden="true" />{busy ? tx("جارٍ التنزيل…","Downloading…") : tx("تنزيل المرفق","Download attachment")}
    </button>}
    {error && <span className="notify-inline-error" role="alert">{error}</span>}
  </div>;
}
