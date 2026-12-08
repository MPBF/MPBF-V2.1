import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { LocateFixed, MapPin } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/app-api";
import type { SitePoint } from "./AttendanceSiteMap";

const AttendanceSiteMap = lazy(() => import("./AttendanceSiteMap"));
type LocationTarget = number | "new";

type Site = { name: string; latitude: string; longitude: string; radiusMeters: string };
type Settings = { scheduledAttendance: boolean; sites: Site[] };
const blankSite = (): Site => ({ name: "", latitude: "", longitude: "", radiusMeters: "300" });

function sitePoint(site?: Site): SitePoint | undefined {
  if (!site?.latitude.trim() || !site.longitude.trim()) return;
  const latitude = Number(site.latitude), longitude = Number(site.longitude);
  if (Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180)
    return { latitude, longitude };
}

export default function FactoryAttendanceSettings({ refreshToken }: { refreshToken: number }) {
  const { i18n } = useTranslation();
  const label = (ar: string, en: string) => i18n.language.startsWith("en") ? en : ar;
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState<LocationTarget | null>(null);
  const [mapTarget, setMapTarget] = useState<LocationTarget | null>(null);
  const [locationStatus, setLocationStatus] = useState("");
  const locationRequest = useRef(0);

  useEffect(() => {
    let active = true;
    setLocating(null);
    setMapTarget(null);
    setLocationStatus("");
    api("/factory-attendance").then(value => {
      if (!active) return;
      setSettings({ scheduledAttendance: value.scheduledAttendance, sites: value.sites.map((site: Site) => ({
        name: site.name, latitude: String(site.latitude), longitude: String(site.longitude),
        radiusMeters: String(site.radiusMeters),
      })) });
    }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; locationRequest.current++; };
  }, [refreshToken]);

  function usePoint(target: LocationTarget, point: SitePoint) {
    const coordinates = { latitude: point.latitude.toFixed(6), longitude: point.longitude.toFixed(6) };
    const defaultName = label("موقع جديد", "New site");
    setSettings(current => {
      if (!current) return current;
      const sites = target === "new"
        ? [...current.sites, { ...blankSite(), name: defaultName, ...coordinates }]
        : current.sites.map((site, index) => index === target ? { ...site, ...coordinates } : site);
      return { ...current, sites };
    });
    setSaved(false);
    setError("");
    setMapTarget(null);
    setLocationStatus(label("تم تحديد الموقع. اضغط حفظ إعدادات الحضور لاعتماده.", "Site selected. Save attendance settings to apply it."));
  }

  function openMap(target: LocationTarget) {
    setError("");
    setLocationStatus("");
    setMapTarget(target);
  }

  function useCurrentLocation(target: LocationTarget) {
    if (locating !== null || saving) return;
    setError(""); setLocationStatus(""); setSaved(false);
    if (!navigator.geolocation) {
      setMapTarget(target);
      setError(label("المتصفح لا يتيح موقع الجهاز. اختر موقع المصنع من الخريطة.", "This browser does not provide device location. Choose the factory on the map."));
      return;
    }
    const request = ++locationRequest.current;
    setLocating(target);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (request !== locationRequest.current) return;
      setLocating(null);
      usePoint(target, coords);
    }, failure => {
      if (request !== locationRequest.current) return;
      setLocating(null);
      setMapTarget(target);
      const inEmbeddedFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();
      setError(failure.code === 1
        ? (inEmbeddedFrame
          ? label("نافذة المعاينة تمنع الوصول إلى موقع الجهاز. افتح التطبيق في تبويب مستقل لاستخدام موقعك الحالي، أو اختر موقع المصنع من الخريطة أدناه.", "The embedded preview blocks device location. Open the app in a separate tab to use your current location, or choose the factory on the map below.")
          : label("لم يسمح المتصفح بالوصول إلى موقع الجهاز. اختر موقع المصنع على الخريطة.", "Location permission was denied. Choose the factory on the map."))
        : label("تعذّر تحديد موقع الجهاز. اختر موقع المصنع على الخريطة.", "Could not find your device. Choose the factory on the map."));
    }, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || locating !== null || mapTarget !== null) return;
    if (settings.sites.some(site => !sitePoint(site))) {
      setError(label("اختر موقع المصنع من الخريطة أو استخدم موقعك الحالي لكل موقع قبل الحفظ.", "Choose each site on the map or use your current location before saving."));
      return;
    }
    setSaving(true); setError(""); setSaved(false); setLocationStatus("");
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
      <div className="wide">
        <button type="button" className="btn btn-primary" disabled={saving || locating !== null || mapTarget !== null || settings.sites.length >= 30}
          onClick={() => useCurrentLocation("new")}>
          <LocateFixed size={16} aria-hidden="true" />{" "}{locating === "new"
            ? label("جارٍ تحديد الموقع…", "Finding location…") : label("إضافة موقعي الحالي", "Add my current location")}
        </button>{" "}
        <button type="button" className="btn" disabled={saving || locating !== null || mapTarget !== null || settings.sites.length >= 30}
          onClick={() => openMap("new")}>
          <MapPin size={16} aria-hidden="true" />{" "}{label("إضافة من الخريطة", "Add from map")}
        </button>
      </div>
      {mapTarget !== null && <Suspense fallback={<p className="wide" role="status">{label("جارٍ تحميل الخريطة…", "Loading map…")}</p>}>
        <AttendanceSiteMap
          initial={typeof mapTarget === "number" ? sitePoint(settings.sites[mapTarget]) : undefined}
          center={settings.sites.map(sitePoint).find(Boolean)}
          english={i18n.language.startsWith("en")}
          onChoose={point => usePoint(mapTarget, point)}
          onCancel={() => setMapTarget(null)}
        />
      </Suspense>}
      {locationStatus && <p role="status" className="wide">{locationStatus}</p>}
      {settings.sites.map((site, index) => {
        const update = (key: keyof Site, value: string) => setSettings({ ...settings,
          sites: settings.sites.map((row, position) => position === index ? { ...row, [key]: value } : row) });
        const point = sitePoint(site);
        return <fieldset key={index} className="wide form-grid">
          <legend>{label("موقع", "Site")} {index + 1}</legend>
          <label className="field">{label("اسم الموقع", "Site name")}<input required maxLength={120} value={site.name}
            onChange={event => update("name", event.target.value)} /></label>
          <label className="field">{label("نصف القطر بالمتر", "Radius in meters")}<input required type="number" step={1} min={20} max={5000}
            value={site.radiusMeters} onChange={event => update("radiusMeters", event.target.value)} /></label>
          <div className="field">
            <span>{label("الإحداثيات المختارة", "Selected coordinates")}</span>
            <p style={{ margin: "6px 0 0", fontSize: 13 }} dir="ltr">
              {point ? `${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}` : label("غير محدد — اختر من الخريطة أو استخدم موقعك الحالي", "Not set — choose on map or use current location")}
            </p>
          </div>
          <div className="wide">
            <button type="button" className="btn" disabled={saving || locating !== null || mapTarget !== null}
              onClick={() => useCurrentLocation(index)}>
              <LocateFixed size={16} aria-hidden="true" />{" "}{locating === index
                ? label("جارٍ تحديد الموقع…", "Finding location…") : label("استخدام موقعي الحالي", "Use my current location")}
            </button>{" "}
            <button type="button" className="btn" disabled={saving || locating !== null || mapTarget !== null}
              onClick={() => openMap(index)}><MapPin size={16} aria-hidden="true" />{" "}
              {label("تحديد على الخريطة", "Choose on map")}</button>{" "}
            <button type="button" className="btn" disabled={saving || locating !== null || mapTarget !== null} onClick={() => setSettings({ ...settings,
            sites: settings.sites.filter((_, position) => position !== index) })}>{label("إزالة موقع", "Remove site")}</button></div>
        </fieldset>;
      })}
      <div className="wide">
        <button type="submit" className="btn btn-primary" disabled={saving || locating !== null || mapTarget !== null || settings.scheduledAttendance && !settings.sites.length}>
          {label("حفظ إعدادات الحضور", "Save attendance settings")}</button>
      </div>
      {saved && <p role="status" className="wide">{label("تم حفظ إعدادات الحضور", "Attendance settings saved")}</p>}
    </form>}
  </section>;
}
