import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ATTENDANCE_REASON_COPY, type AttendanceReadiness as Readiness } from "../../../../shared/attendance-notifications";
import { api } from "../../lib/app-api";

export default function AttendanceReadiness({ statusCopy }: { statusCopy: (status: string) => string }) {
  const { i18n } = useTranslation();
  const en = i18n.language === "en";
  const text = (ar: string, english: string) => en ? english : ar;
  const [date,setDate] = useState(() => new Date(Date.now()+10800000).toISOString().slice(0,10));
  const [search,setSearch] = useState("");
  const [offset,setOffset] = useState(0);
  const [refresh,setRefresh] = useState(0);
  const [data,setData] = useState<Readiness | null>(null);
  const [error,setError] = useState(false);
  const [loading,setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(false); setData(null);
    if (!date) { setLoading(false); return; }
    const timer = setTimeout(() => {
      api(`/notifications/attendance/readiness?date=${encodeURIComponent(date)}&search=${encodeURIComponent(search)}&limit=25&offset=${offset}`)
        .then(result => { if (active) setData(result); })
        .catch(() => { if (active) setError(true); })
        .finally(() => { if (active) setLoading(false); });
    },250);
    return () => { active=false; clearTimeout(timer); };
  },[date,search,offset,refresh]);
  const formatTime = (value: string) => new Intl.DateTimeFormat(en ? "en-GB" : "ar-SA-u-nu-latn",
    {dateStyle:"short",timeStyle:"short",calendar:"gregory",timeZone:"Asia/Riyadh"}).format(new Date(value));
  return <section className="notify-panel-body" aria-labelledby="attendance-readiness-title">
    <h3 id="attendance-readiness-title">{text("جاهزية رسائل الحضور وأسباب الاستبعاد","Attendance readiness and exclusion reasons")}</h3>
    <p className="notify-note">{text(
      "معاينة للقراءة فقط حسب تاريخ بداية الوردية بتوقيت الرياض، وتشمل الورديات الليلية. تعرض الأهلية الحالية بالإعدادات المحفوظة، وليست سجلًا تاريخيًا لأسباب الاستبعاد. لا تنشئ رسائل ولا تتصل بواتساب. الجاهزية لا تعني الإرسال أو التسليم. الرسائل المنشأة تظهر في سجل الإرسال.",
      "Read-only preview by shift start date in Riyadh time, including overnight shifts. Shows current eligibility using saved settings, not a historical exclusion audit. Does not create messages or contact WhatsApp. Readiness is not sending or delivery. Created messages appear in the delivery log."
    )}</p>
    <div className="notify-grid">
      <div className="field"><label htmlFor="attendance-readiness-date">{text("تاريخ بداية الوردية","Shift start date")}</label>
        <input id="attendance-readiness-date" type="date" required value={date} onChange={e => {setDate(e.target.value);setOffset(0);}} /></div>
      <div className="field"><label htmlFor="attendance-readiness-search">{text("بحث باسم الموظف","Search employee name")}</label>
        <input id="attendance-readiness-search" value={search} maxLength={100} onChange={e => {setSearch(e.target.value);setOffset(0);}} /></div>
    </div>
    <button type="button" className="btn btn-secondary" disabled={loading || !date} onClick={() => setRefresh(v=>v+1)}>{text("تحديث المعاينة","Refresh preview")}</button>
    {!date && <p role="alert">{text("اختر تاريخًا لعرض المعاينة.","Choose a date to preview.")}</p>}
    {loading && <p role="status">{text("جارٍ تحميل الجاهزية…","Loading readiness…")}</p>}
    {error && <p className="error" role="alert">{text("تعذر تحميل جاهزية الحضور. تحقق من الصلاحيات وتطبيق ترحيل إعدادات الحضور ثم أعد المحاولة.","Could not load attendance readiness. Check permissions and the attendance migration, then try again.")}</p>}
    {data && <>
      <p>{text("وقت التقييم الحالي","Current evaluation time")}: {formatTime(data.evaluated_at)}</p>
      <AttendanceReadinessResults rows={data.rows} en={en} statusCopy={statusCopy} />
      <div className="notify-pagination">
        <button type="button" className="btn btn-secondary" disabled={offset===0 || loading} onClick={() => setOffset(v=>Math.max(0,v-25))}>{text("السابق","Previous")}</button>
        <span>{text("عدد الموظفين المطابقين","Matching employees")}: {new Intl.NumberFormat(en ? "en-GB" : "ar-SA-u-nu-latn").format(data.total)}</span>
        <button type="button" className="btn btn-secondary" disabled={offset+25>=data.total || loading} onClick={() => setOffset(v=>v+25)}>{text("التالي","Next")}</button>
      </div>
    </>}
  </section>;
}

export function AttendanceReadinessResults({ rows, en, statusCopy }: {
  rows: Readiness["rows"]; en: boolean; statusCopy: (status: string) => string;
}) {
  const text = (ar: string, english: string) => en ? english : ar;
  const kindCopy = {
    check_in:text("تأكيد الحضور","Check-in confirmation"),check_out:text("تأكيد الانصراف","Checkout confirmation"),
    start:text("تذكير البداية","Start reminder"),end:text("تذكير النهاية","End reminder"),
  };
  const formatTime = (value: string) => new Intl.DateTimeFormat(en ? "en-GB" : "ar-SA-u-nu-latn",
    {dateStyle:"short",timeStyle:"short",calendar:"gregory",timeZone:"Asia/Riyadh"}).format(new Date(value));
  return rows.length === 0 ? <p>{text("لا يوجد موظفون مطابقون.","No matching employees.")}</p> :
    <div className="attendance-readiness-table"><table>
      <thead><tr><th>{text("الموظف","Employee")}</th><th>{text("الرسالة والوقت","Message and time")}</th><th>{text("الجاهزية الحالية","Current readiness")}</th><th>{text("سجل الإرسال","Delivery log")}</th></tr></thead>
      <tbody>{rows.map(row => <tr key={`${row.user_id}-${row.assignment_id}-${row.kind}-${row.event_at}`}>
        <td>{en ? row.name : row.name_ar || row.name}<small className="cell-sub">{text("التكليف","Assignment")}: {row.assignment_id ?? "—"}</small></td>
        <td>{kindCopy[row.kind]}<small className="cell-sub">{row.event_at ? formatTime(row.event_at) : "—"}</small></td>
        <td>{row.reasons.length ? <ul>{row.reasons.map(reason => <li key={reason}>{ATTENDANCE_REASON_COPY[reason][en ? 1 : 0]}</li>)}</ul> :
          text("مؤهل حاليًا — لا يثبت الإرسال","Currently eligible — not proof of sending")}</td>
        <td>{row.message_status ? statusCopy(row.message_status) : text("لم تُنشأ رسالة","No message created")}</td>
      </tr>)}</tbody>
    </table></div>;
}
