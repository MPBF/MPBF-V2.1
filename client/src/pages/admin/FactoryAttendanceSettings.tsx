import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/app-api";

type Site = { name: string; latitude: string; longitude: string; radiusMeters: string };
type Settings = { scheduledAttendance: boolean; sites: Site[] };
const blankSite = (): Site => ({ name: "", latitude: "", longitude: "", radiusMeters: "300" });

export default function FactoryAttendanceSettings({ refreshToken }: { refreshToken: number }) {
  const { i18n } = useTranslation();
  const label = (ar: string, en: string) => i18n.language.startsWith("en") ? en : ar;
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api("/factory-attendance").then(value => {
      if (!active) return;
      setSettings({ scheduledAttendance: value.scheduledAttendance, sites: value.sites.map((site: Site) => ({
        name: site.name, latitude: String(site.latitude), longitude: String(site.longitude),
        radiusMeters: String(site.radiusMeters),
      })) });
    }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [refreshToken]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setSaving(true); setError(""); setSaved(false);
    try {
      await api("/factory-attendance", { method: "PUT", body: JSON.stringify({
        scheduledAttendance: settings.scheduledAttendance, sites: settings.sites.map(site => ({
          name: site.name, latitude: Number(site.latitude), longitude: Number(site.longitude),
          radiusMeters: Number(site.radiusMeters),
        })),
      }) });
      setSaved(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setSaving(false); }
  }

  return <section className="panel settings-section">
    <div className="panel-head"><h3>{label("مواقع الحضور والورديات", "Attendance sites and shifts")}</h3></div>
    {error && <div className="error" role="alert">{error}</div>}
    {settings && <form className="form-grid" onSubmit={save}>
      <label className="wide"><input type="checkbox" checked={settings.scheduledAttendance}
        onChange={event => setSettings({ ...settings, scheduledAttendance: event.target.checked })} />
        {" "}{label("تفعيل التسجيل حسب الورديات", "Enable shift-based attendance")}</label>
      <p className="wide">{label("الوردية النهارية 07:00–15:00 والليلية 19:00–03:00. الدقة المطلوبة 300 متر أو أفضل.",
        "Day shift 07:00–15:00 and night shift 19:00–03:00. Required location accuracy is 300 meters or better.")}</p>
      {settings.sites.map((site, index) => {
        const update = (key: keyof Site, value: string) => setSettings({ ...settings,
          sites: settings.sites.map((row, position) => position === index ? { ...row, [key]: value } : row) });
        return <fieldset key={index} className="wide form-grid">
          <legend>{label("موقع", "Site")} {index + 1}</legend>
          <label className="field">{label("اسم الموقع", "Site name")}<input required maxLength={120} value={site.name}
            onChange={event => update("name", event.target.value)} /></label>
          <label className="field">{label("خط العرض", "Latitude")}<input required type="number" step="any" min={-90} max={90}
            value={site.latitude} onChange={event => update("latitude", event.target.value)} /></label>
          <label className="field">{label("خط الطول", "Longitude")}<input required type="number" step="any" min={-180} max={180}
            value={site.longitude} onChange={event => update("longitude", event.target.value)} /></label>
          <label className="field">{label("نصف القطر بالمتر", "Radius in meters")}<input required type="number" step={1} min={20} max={5000}
            value={site.radiusMeters} onChange={event => update("radiusMeters", event.target.value)} /></label>
          <div className="wide"><button type="button" className="btn" onClick={() => setSettings({ ...settings,
            sites: settings.sites.filter((_, position) => position !== index) })}>{label("إزالة موقع", "Remove site")}</button></div>
        </fieldset>;
      })}
      <div className="wide">
        <button type="button" className="btn" disabled={settings.sites.length >= 30}
          onClick={() => setSettings({ ...settings, sites: [...settings.sites, blankSite()] })}>{label("إضافة موقع", "Add site")}</button>{" "}
        <button type="submit" className="btn btn-primary" disabled={saving || settings.scheduledAttendance && !settings.sites.length}>
          {label("حفظ إعدادات الحضور", "Save attendance settings")}</button>
      </div>
      {saved && <p role="status" className="wide">{label("تم حفظ إعدادات الحضور", "Attendance settings saved")}</p>}
    </form>}
  </section>;
}
