import { useEffect, useState, type FormEvent } from "react";
import type { AttendanceNotificationSettings } from "../../../shared/attendance-notifications";
import { ATTENDANCE_KINDS } from "../../../shared/attendance-notifications";
import type { WhatsAppTemplate } from "../../../shared/notifications";
import { api } from "../lib/app-api";
import i18n from "../i18n";

export default function AttendanceNotificationControls({ manager, templates }: { manager: boolean; templates: WhatsAppTemplate[] }) {
  const en = i18n.language === "en";
  const text = (ar: string, english: string) => en ? english : ar;
  const [settings,setSettings] = useState<AttendanceNotificationSettings | null>(null);
  const [error,setError] = useState("");
  const [saved,setSaved] = useState("");
  const [busy,setBusy] = useState(false);
  const [activationConfirmed,setActivationConfirmed] = useState(false);
  useEffect(() => {
    let live = true;
    api("/notifications/attendance").then(data => {
      if (!live) return;
      const { enabled,confirmations,reminders,start_minutes,end_minutes,check_in_template,check_out_template,start_template,end_template } = data;
      setSettings({enabled,confirmations,reminders,start_minutes,end_minutes,check_in_template,check_out_template,start_template,end_template});
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  },[]);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!manager || !settings || (settings.enabled && !activationConfirmed)) return;
    setBusy(true); setError(""); setSaved("");
    try {
      await api("/notifications/attendance",{method:"PUT",body:JSON.stringify(settings)});
      setSaved(text("تم حفظ إعدادات رسائل الحضور.","Attendance notification settings saved."));
      setActivationConfirmed(false);
    } catch(e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const labels = {
    check_in:text("تأكيد الحضور","Check-in confirmation"),check_out:text("تأكيد الانصراف","Checkout confirmation"),
    start:text("تذكير بداية الوردية","Shift start reminder"),end:text("تذكير نهاية الوردية","Shift end reminder"),
  };
  return <div className="notify-panel-body">
    <h3>{text("تأكيدات الحضور وتذكيرات الورديات","Attendance confirmations and shift reminders")}</h3>
    <p className="notify-note">{text("الإرسال متوقف افتراضيًا. التأكيد بعد التسجيل، والتذكير قبل البداية بـ30 دقيقة وقبل النهاية بـ15 دقيقة. جميع الأوقات بتوقيت الرياض، والوردية الليلية تتبع تاريخ بدايتها. لا تُرسل رسائل عن فترات سابقة عند التفعيل.","Sending is disabled by default. Confirmations follow recording; reminders default to 30 minutes before start and 15 before end. All times use Riyadh time; overnight shifts retain their start date. Activation does not send historical messages.")}</p>
    <p>{text("اختر قوالب خدمة معتمدة بثلاثة متغيرات بالترتيب: اسم الموظف، تاريخ بداية الوردية، الوقت. يُستبعد غير الموافقين والإجازات المعتمدة. تذكير البداية لمن لم يحضر، وتذكير النهاية للحاضر الذي لم ينصرف. تُلغى الرسائل المنتظرة إذا تغيرت الإعدادات أو الأهلية؛ لا تُعاد الحالات غير المؤكدة تلقائيًا.","Select approved utility templates with three parameters in order: employee name, shift start date, time. Consent and approved leave are respected. Start reminders target employees not yet checked in; end reminders require an open session. Pending messages are cancelled if settings or eligibility change; uncertain outcomes are never retried automatically.")}</p>
    {error && <p className="error" role="alert">{error}</p>}
    {saved && <p role="status">{saved}</p>}
    {settings && <form onSubmit={save}>
      <fieldset disabled={!manager || busy} style={{border:0,padding:0,minWidth:0}}>
        <div className="notify-grid">
          <label><input id="attendance-enabled" type="checkbox" checked={settings.enabled} onChange={e => {setSettings({...settings,enabled:e.target.checked});setActivationConfirmed(false);}} /> {text("تفعيل الإرسال التلقائي","Enable automatic sending")}</label>
          <label><input type="checkbox" checked={settings.confirmations} onChange={e => setSettings({...settings,confirmations:e.target.checked})} /> {text("تأكيد الحضور والانصراف","Check-in and checkout confirmations")}</label>
          <label><input type="checkbox" checked={settings.reminders} onChange={e => setSettings({...settings,reminders:e.target.checked})} /> {text("تذكيرات الورديات","Shift reminders")}</label>
          {(["start","end"] as const).map(kind => <div className="field" key={kind}>
            <label htmlFor={`attendance-${kind}-minutes`}>{kind === "start" ? text("دقائق قبل بداية الوردية","Minutes before shift start") : text("دقائق قبل نهاية الوردية","Minutes before shift end")}</label>
            <input id={`attendance-${kind}-minutes`} type="number" min={1} max={240} required value={settings[`${kind}_minutes`]} onChange={e => setSettings({...settings,[`${kind}_minutes`]:Number(e.target.value)})} />
          </div>)}
          {ATTENDANCE_KINDS.map(kind => <div className="field" key={kind}>
            <label htmlFor={`attendance-${kind}-template`}>{labels[kind]}</label>
            <select id={`attendance-${kind}-template`} value={settings[`${kind}_template`] ?? ""} onChange={e => setSettings({...settings,[`${kind}_template`]:e.target.value ? Number(e.target.value) : null})}>
              <option value="">{text("اختر قالبًا معتمدًا","Choose an approved template")}</option>
              {templates.filter(t => t.status === "APPROVED" && t.supported && t.category === "UTILITY" && t.parameter_count === 3).map(t => <option value={t.id} key={t.id}>{t.name} ({t.language})</option>)}
            </select>
          </div>)}
        </div>
        {settings.enabled && <label className="notify-note warning"><input id="attendance-activation-confirmed" type="checkbox" checked={activationConfirmed} onChange={e => setActivationConfirmed(e.target.checked)} /> {text("أوافق على إرسال رسائل واتساب فعلية تلقائيًا للمؤهلين وما قد يترتب عليها من رسوم.","I approve automatic real WhatsApp messages to eligible recipients and any associated fees.")}</label>}
        {manager && <button id="attendance-save" type="submit" className="btn btn-primary" disabled={busy || (settings.enabled && !activationConfirmed)}>{text("حفظ إعدادات الحضور","Save attendance settings")}</button>}
      </fieldset>
    </form>}
  </div>;
}
