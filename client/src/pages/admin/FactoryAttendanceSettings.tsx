import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Check, LocateFixed, MapPin, Pencil, Plus, RotateCw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/app-api";
import type { SitePoint } from "./AttendanceSiteMap";
import { settingsMessage as message, renderSettingsMessage, settingsRequestError, type SettingsMessage } from "./settings-messages";
import "./attendance-settings.css";

const AttendanceSiteMap = lazy(() => import("./AttendanceSiteMap"));
type WeeklyRestDay = "sunday" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday";
type ShiftOverridePriority = "shift_overrides_factory" | "factory_only";
type Site = { id?: string; clientKey?: string; name: string; latitude: string; longitude: string; radiusMeters: string };
type Settings = {
  scheduledAttendance: boolean;
  sites: Site[];
  gpsAccuracyEnforced: boolean;
  gpsAccuracyThresholdMeters: string;
  weeklyRestDay: WeeklyRestDay;
  dailyBasicHours: string;
  overtimeMultiplier: string;
  restDayOvertimeEnabled: boolean;
  maxDailyOvertimeHours: string;
  shiftOverridePriority: ShiftOverridePriority;
};
type LoadedSettings = { settings: Settings; revision?: string; configured: boolean };
type SiteEditorDraft = { kind: "new" } | { kind: "edit"; index: number };
type ActiveSiteEditor = { target: SiteEditorDraft; site: Site };

let draftSiteSequence = 0;
const blankSite = (): Site => ({
  id: `site-${crypto.randomUUID()}`,
  clientKey: `draft-${++draftSiteSequence}`,
  name: "",
  latitude: "",
  longitude: "",
  radiusMeters: "300",
});
const WEEKDAY_OPTIONS: { value: WeeklyRestDay; ar: string; en: string }[] = [
  { value: "sunday", ar: "الأحد", en: "Sunday" },
  { value: "monday", ar: "الاثنين", en: "Monday" },
  { value: "tuesday", ar: "الثلاثاء", en: "Tuesday" },
  { value: "wednesday", ar: "الأربعاء", en: "Wednesday" },
  { value: "thursday", ar: "الخميس", en: "Thursday" },
  { value: "friday", ar: "الجمعة", en: "Friday" },
  { value: "saturday", ar: "السبت", en: "Saturday" },
];

function sitePoint(site?: Site): SitePoint | undefined {
  if (!site?.latitude.trim() || !site.longitude.trim()) return;
  const latitude = Number(site.latitude);
  const longitude = Number(site.longitude);
  if (Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180) {
    return { latitude, longitude };
  }
}

function fromResponse(value: any): LoadedSettings {
  return {
    settings: {
      scheduledAttendance: Boolean(value?.scheduledAttendance),
      sites: Array.isArray(value?.sites) ? value.sites.map((site: any, index: number) => ({
        ...(site.id ? { id: String(site.id) } : {}),
        clientKey: `saved-${site.id ? String(site.id) : index}`,
        name: String(site.name ?? ""),
        latitude: String(site.latitude ?? ""),
        longitude: String(site.longitude ?? ""),
        radiusMeters: String(site.radiusMeters ?? 300),
      })) : [],
      gpsAccuracyEnforced: value?.gpsAccuracyEnforced ?? true,
      gpsAccuracyThresholdMeters: String(value?.gpsAccuracyThresholdMeters ?? 300),
      weeklyRestDay: value?.weeklyRestDay ?? "friday",
      dailyBasicHours: String(value?.dailyBasicHours ?? 8),
      overtimeMultiplier: String(value?.overtimeMultiplier ?? 1.5),
      restDayOvertimeEnabled: value?.restDayOvertimeEnabled ?? true,
      maxDailyOvertimeHours: String(value?.maxDailyOvertimeHours ?? 4),
      shiftOverridePriority: value?.shiftOverridePriority ?? "shift_overrides_factory",
    },
    revision: typeof value?.revision === "string" ? value.revision : undefined,
    configured: Boolean(value?.configured),
  };
}

export default function FactoryAttendanceSettings({ refreshToken }: { refreshToken: number }) {
  const { i18n } = useTranslation();
  const isEn = i18n.language.startsWith("en");
  const label = (ar: string, en: string) => isEn ? en : ar;
  const [settings, setSettings] = useState<Settings>();
  const [approvedSites, setApprovedSites] = useState<Site[]>([]);
  const [revision, setRevision] = useState<string>();
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<SettingsMessage>("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [editor, setEditor] = useState<ActiveSiteEditor | null>(null);
  const [locationStatus, setLocationStatus] = useState<SettingsMessage>("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);
  const editVersion = useRef(0);
  const dirty = useRef(false);
  const saveGuard = useRef(false);
  const requestId = useRef(0);
  const locationRequest = useRef(0);
  const removedSites = useRef<Site[]>([]);
  const activeEditor = useRef<ActiveSiteEditor | null>(null);
  activeEditor.current = editor;

  const applyFieldEdit = useCallback((next: Settings) => {
    editVersion.current++;
    dirty.current = true;
    setSettings(next);
    setSaved(false);
    setError("");
    setLocationStatus("");
  }, []);

  const cancelLocationRequest = () => {
    locationRequest.current++;
    setLocating(false);
  };

  const load = useCallback(async (explicit = false) => {
    if (saveGuard.current) return;
    const request = ++requestId.current;
    setLoading(true);
    try {
      const response = await api("/factory-attendance");
      if (request !== requestId.current) return;
      const loaded = fromResponse(response);
      if (explicit && (dirty.current || activeEditor.current)) {
        const confirmed = window.confirm(label(
          "لديك تغييرات غير محفوظة. سيؤدي استبدالها بالإعدادات المحملة إلى فقدانها. هل تريد المتابعة؟",
          "You have unsaved changes. Replacing them with the loaded settings will discard them. Continue?",
        ));
        if (!confirmed) return;
      } else if (!explicit && (dirty.current || activeEditor.current)) {
        return;
      }
      setConfigured(loaded.configured);
      setRevision(loaded.revision);
      setSettings(loaded.settings);
      setApprovedSites(loaded.settings.sites.map(site => ({ ...site })));
      dirty.current = false;
      setSaved(false);
      setEditor(null);
      setConfirmRemove(null);
      removedSites.current = [];
      cancelLocationRequest();
      setLocationStatus("");
      setError("");
    } catch (cause) {
      if (request === requestId.current) setError(settingsRequestError(cause));
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [isEn]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);
  useEffect(() => () => {
    requestId.current++;
    locationRequest.current++;
  }, []);

  const openEditor = (index: number | "new") => {
    if (!settings || saving || editor) return;
    setSaved(false);
    cancelLocationRequest();
    if (index === "new") {
      if (settings.sites.length >= 30) return;
      setEditor({ target: { kind: "new" }, site: blankSite() });
    } else {
      const site = settings.sites[index];
      if (!site) return;
      setEditor({ target: { kind: "edit", index }, site: { ...site } });
    }
    setConfirmRemove(null);
  };

  const closeEditor = () => {
    if (!editor) return;
    cancelLocationRequest();
    setEditor(null);
    setLocationStatus("");
  };

  const updateSite = (key: keyof Site, value: string) => {
    setEditor(current => current ? {
      ...current,
      site: { ...current.site, [key]: value },
    } : current);
    setSaved(false);
    setError("");
  };

  const usePoint = (point: SitePoint) => {
    setEditor(current => current ? {
      ...current,
      site: { ...current.site, latitude: point.latitude.toFixed(6), longitude: point.longitude.toFixed(6) },
    } : current);
    setSaved(false);
    setError("");
    setLocationStatus(message("تم اختيار النقطة للمسودة. أكمل بيانات الموقع ثم أضفه.", "Point selected for the draft. Complete the site details, then add it."));
  };

  const stageEditor = () => {
    if (!editor || !settings) return;
    const site = { ...editor.site, name: editor.site.name.trim() };
    const point = sitePoint(site);
    const radius = Number(site.radiusMeters);
    if (!site.name || !point || !Number.isInteger(radius) || radius < 20 || radius > 5000) {
      setError(message("أدخل اسم الموقع، واختر نقطة على الخريطة، وحدد نطاقًا بين 20 و5000 متر.", "Enter a site name, choose a map point, and set a radius between 20 and 5,000 meters."));
      return;
    }
    const target = editor.target;
    const nextSites = target.kind === "new"
      ? [...settings.sites, site]
      : settings.sites.map((row, index) => index === target.index ? { ...site, id: row.id } : row);
    applyFieldEdit({ ...settings, sites: nextSites });
    cancelLocationRequest();
    setEditor(null);
    setLocationStatus(message("أُضيف الموقع إلى المسودة فقط. احفظ الإعدادات لاعتماده.", "Site added to the draft only. Save settings to apply it."));
  };

  const requestRemove = (index: number) => {
    if (!settings || saving || editor) return;
    setConfirmRemove(index);
  };

  const removeSite = () => {
    if (!settings || confirmRemove === null || editor) return;
    const removed = settings.sites[confirmRemove];
    if (removed) removedSites.current = [...removedSites.current, removed];
    applyFieldEdit({ ...settings, sites: settings.sites.filter((_, index) => index !== confirmRemove) });
    setConfirmRemove(null);
  };

  const updateSettings = (patch: Partial<Settings>) => {
    if (!settings) return;
    applyFieldEdit({ ...settings, ...patch });
  };

  const editorSite = editor?.site;
  const center = settings?.sites.map(sitePoint).find((point): point is SitePoint => Boolean(point));

  const isSiteApproved = (site: Site) => {
    const approved = site.id
      ? approvedSites.find(candidate => candidate.id === site.id)
      : approvedSites.find(candidate => candidate.clientKey === site.clientKey);
    return Boolean(approved
      && approved.name === site.name.trim()
      && Number(approved.latitude) === Number(site.latitude)
      && Number(approved.longitude) === Number(site.longitude)
      && Number(approved.radiusMeters) === Number(site.radiusMeters));
  };

  const useCurrentLocation = () => {
    if (locating || saving || !activeEditor.current) return;
    setError("");
    setSaved(false);
    if (!navigator.geolocation) {
      setError(message("المتصفح لا يتيح موقع الجهاز. اختر النقطة من الخريطة.", "Device location is unavailable. Choose a point on the map."));
      return;
    }
    const request = ++locationRequest.current;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (request !== locationRequest.current) return;
      setLocating(false);
      usePoint(coords);
    }, failure => {
      if (request !== locationRequest.current) return;
      setLocating(false);
      const embedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
      setError(failure.code === 1
        ? (embedded
          ? message("تعذر الوصول لموقع الجهاز في نافذة المعاينة. اختر النقطة من الخريطة أو افتح التطبيق في تبويب مستقل.", "The preview blocks device location. Choose a point on the map or open the app in a separate tab.")
          : message("لم يسمح المتصفح بالوصول إلى موقع الجهاز. اختر النقطة من الخريطة.", "Location permission was denied. Choose a point on the map."))
        : message("تعذر تحديد موقع الجهاز. اختر النقطة من الخريطة.", "Could not find the device location. Choose a point on the map."));
    }, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 });
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || loading || saving || saveGuard.current || editor !== null) return;
    if (settings.sites.some(site => !site.name.trim() || !sitePoint(site))) {
      setError(message("أكمل اسم وموقع كل موقع مصنع قبل الحفظ.", "Complete the name and map point for each factory site before saving."));
      return;
    }
    saveGuard.current = true;
    setSaving(true);
    setError("");
    setSaved(false);
    setLocationStatus("");
    const versionAtSave = editVersion.current;
    const snapshot = settings;
    try {
      const payload: Record<string, unknown> = {
        scheduledAttendance: snapshot.scheduledAttendance,
        sites: snapshot.sites.map(site => ({
          ...(site.id ? { id: site.id } : {}),
          name: site.name.trim(),
          latitude: Number(site.latitude),
          longitude: Number(site.longitude),
          radiusMeters: Number(site.radiusMeters),
        })),
        gpsAccuracyEnforced: snapshot.gpsAccuracyEnforced,
        gpsAccuracyThresholdMeters: Number(snapshot.gpsAccuracyThresholdMeters),
        weeklyRestDay: snapshot.weeklyRestDay,
        dailyBasicHours: Number(snapshot.dailyBasicHours),
        overtimeMultiplier: Number(snapshot.overtimeMultiplier),
        restDayOvertimeEnabled: snapshot.restDayOvertimeEnabled,
        maxDailyOvertimeHours: Number(snapshot.maxDailyOvertimeHours),
        shiftOverridePriority: snapshot.shiftOverridePriority,
      };
      if (revision) payload.revision = revision;
      const response = await api("/factory-attendance", { method: "PUT", body: JSON.stringify(payload) });
      const loaded = fromResponse(response);
      if (loaded.revision) setRevision(loaded.revision);
      if (typeof response?.configured === "boolean") setConfigured(response.configured);
      const approved = Array.isArray(response?.sites) ? loaded.settings.sites : snapshot.sites;
      setApprovedSites(approved.map(site => ({ ...site })));
      if (versionAtSave === editVersion.current) {
        if (Array.isArray(response?.sites) || typeof response?.scheduledAttendance === "boolean") setSettings(loaded.settings);
        dirty.current = false;
        setSaved(true);
      }
      removedSites.current = [];
      window.dispatchEvent(new Event("attendance:updated"));
    } catch (cause) {
      const failure = cause as Error & { code?: string; status?: number };
      if (failure.code === "SITE_IN_USE" && removedSites.current.length) {
        const removed = removedSites.current;
        setSettings(current => current ? { ...current, sites: [...current.sites, ...removed] } : current);
        editVersion.current++;
        dirty.current = true;
        removedSites.current = [];
        setError(message(
          "لا يمكن حذف موقع مرتبط بورديات مسموحة. أُعيد الموقع إلى المسودة؛ اتركه محفوظًا أو حدّث إعدادات الورديات أولًا.",
          "This site is referenced by allowed shift locations and cannot be removed. It has been restored to your draft; keep it or update the shift settings first.",
        ));
      } else if (failure.code === "SETTINGS_CONFLICT" || failure.status === 409) {
        setError(message("تغيرت الإعدادات منذ آخر تحميل. مسودتك محفوظة؛ أعد التحميل لمراجعة النسخة الحالية ثم احفظ مجددًا.", "Settings changed since your last load. Your draft is preserved; reload to review the latest version before saving again."));
      } else setError(settingsRequestError(cause));
    } finally {
      saveGuard.current = false;
      setSaving(false);
    }
  }

  return <section className="panel settings-section">
    <div className="panel-head">
      <div>
        <div className="eyebrow">{label("مواقع الحضور والسياسات", "Attendance sites & policy")}</div>
        <h3>{label("إعدادات الحضور والورديات", "Attendance & shift settings")}</h3>
        <p className="cell-sub">{label("مواقع موثوقة وإعدادات واضحة للفريق، دون حقول تقنية.", "Trusted locations and clear settings for staff — without technical forms.")}</p>
      </div>
    </div>
    {error && <div className="error" role="alert">{renderSettingsMessage(error, isEn)}</div>}
    {error && settings && <button type="button" className="btn" disabled={saving || loading} onClick={() => void load(true)}>
      <RotateCw size={15} /> {label("إعادة تحميل الإعدادات", "Reload settings")}
    </button>}
    {loading && !settings && <div role="status" className="wide">{label("جارٍ تحميل الإعدادات…", "Loading settings…")}</div>}
    {!settings && !loading && <div className="wide">
      <p>{label("تعذر تحميل إعدادات الحضور. لم تتغير أي بيانات.", "Attendance settings could not be loaded. No data has been changed.")}</p>
      <button type="button" className="btn" onClick={() => void load(true)}><RotateCw size={15} /> {label("إعادة المحاولة", "Retry")}</button>
    </div>}
    {settings && <form className="form-grid" onSubmit={save} aria-busy={loading || saving}>
      <section className="wide" aria-labelledby="attendance-sites-heading">
        <div className="panel-head">
          <div>
            <div className="eyebrow">{label("المواقع", "Sites")}</div>
            <h4 id="attendance-sites-heading">{label("مواقع تسجيل الحضور", "Attendance locations")}</h4>
            <p className="cell-sub">{label("اختيار النقطة لا يعتمد الموقع مباشرة؛ تصبح التعديلات نافذة بعد الحفظ.", "Selecting a point does not approve it; changes take effect only after saving.")}</p>
          </div>
            <button type="button" className="btn btn-primary" disabled={loading || saving || editor !== null || settings.sites.length >= 30}
            onClick={() => openEditor("new")}><Plus size={16} /> {label("إضافة موقع", "Add site")}</button>
        </div>
        {!configured && settings.sites.length === 0 && <div className="empty-state">
          <MapPin size={22} aria-hidden="true" />
          <p>{label("لم تُضف مواقع بعد. أضف نقطة دخول موثوقة لبدء إعداد الحضور.", "No sites yet. Add a trusted entrance point to set up attendance.")}</p>
        </div>}
        <div className="settings-site-list">
          {settings.sites.map((site, index) => <article className="settings-site-row" key={site.id || site.clientKey || `site-${index}`}>
            <div className="settings-site-mark"><MapPin size={17} aria-hidden="true" /></div>
            <div className="settings-site-summary">
              <strong>{site.name || label("موقع بلا اسم", "Unnamed site")}</strong>
              <span className={`settings-site-status ${isSiteApproved(site) ? "is-approved" : "is-draft"}`}>
                {isSiteApproved(site) ? label("محفوظ ومعتمد", "Saved & approved") : label("مسودة غير محفوظة", "Unsaved draft")}
              </span>
            </div>
            <div className="settings-site-actions">
              <button type="button" className="btn" disabled={saving || loading || editor !== null} onClick={() => openEditor(index)} aria-label={`${label("تعديل", "Edit")} ${site.name}`}>
                <Pencil size={15} /><span>{label("تعديل", "Edit")}</span>
              </button>
              <button type="button" className="btn" disabled={saving || loading || editor !== null} onClick={() => requestRemove(index)} aria-label={`${label("إزالة", "Remove")} ${site.name}`}>
                <Trash2 size={15} /><span>{label("إزالة", "Remove")}</span>
              </button>
            </div>
          </article>)}
        </div>
        {confirmRemove !== null && <div className="settings-confirm" role="group" aria-labelledby="remove-site-title">
          <div>
            <strong id="remove-site-title">{label("إزالة هذا الموقع؟", "Remove this site?")}</strong>
            <p>{label("إذا كانت وردية تسمح بهذا الموقع، لن يسمح النظام بحذفه. يمكنك إبقاؤه ضمن المسودة.", "If a shift allows this site, the system will reject deletion. You can keep it in the draft.")}</p>
          </div>
          <div className="settings-site-actions">
            <button type="button" className="btn" onClick={() => setConfirmRemove(null)}>{label("إلغاء", "Cancel")}</button>
            <button type="button" className="btn" onClick={removeSite}>{label("إزالة من المسودة", "Remove from draft")}</button>
          </div>
        </div>}
      </section>

        {editor && editorSite && <fieldset className="wide settings-site-editor">
        <legend>{editor.target.kind === "new" ? label("موقع جديد", "New site") : label("تعديل الموقع", "Edit site")}</legend>
        <p className="cell-sub">{label("حدد النقطة على الخريطة ثم أدخل اسمًا واضحًا. لن يُحفظ شيء حتى تضيف الموقع وتحفظ الإعدادات.", "Choose a map point and enter a clear name. Nothing is saved until you add the site and save settings.")}</p>
        <Suspense fallback={<p role="status">{label("جارٍ تحميل الخريطة…", "Loading map…")}</p>}>
            <AttendanceSiteMap
              key={`site-map-${editor.target.kind}-${editor.target.kind === "edit" ? editor.target.index : "new"}`}
              initial={sitePoint(editorSite)}
              center={center}
              english={isEn}
              onChoose={usePoint}
              onCancel={closeEditor}
            />
        </Suspense>
        <div className="form-grid settings-site-fields">
          <div className="wide settings-site-actions">
            <button type="button" className="btn" disabled={locating || saving || loading} onClick={useCurrentLocation}>
              <LocateFixed size={16} /> {locating ? label("جارٍ تحديد الموقع…", "Finding location…") : label("استخدام موقع الجهاز", "Use device location")}
            </button>
          </div>
          <label className="field">
            {label("اسم الموقع", "Site name")}
            <input required maxLength={120} disabled={loading || saving} value={editorSite.name} onChange={event => updateSite("name", event.target.value)}
              placeholder={label("مثال: البوابة الرئيسية", "e.g. Main gate")} />
          </label>
          <details className="wide settings-advanced">
            <summary>{label("خيارات الموقع المتقدمة", "Advanced site options")}</summary>
            <label className="field">
              {label("نطاق التحقق حول الموقع (متر)", "Verification radius around site (m)")}
              <input required type="number" min={20} max={5000} step={1} disabled={loading || saving} value={editorSite.radiusMeters} onChange={event => updateSite("radiusMeters", event.target.value)} />
              <small className="cell-sub">{label("القيمة الافتراضية 300 متر.", "Default is 300 meters.")}</small>
            </label>
          </details>
          <div className="wide settings-site-actions">
            <button type="button" className="btn btn-primary" disabled={saving || loading || locating || !editorSite.name.trim() || !sitePoint(editorSite) || Number(editorSite.radiusMeters) < 20 || Number(editorSite.radiusMeters) > 5000}
              onClick={stageEditor}>{editor.target.kind === "new" ? label("إضافة الموقع للمسودة", "Add site to draft") : label("استخدام الموقع", "Use site")}</button>
            <button type="button" className="btn" disabled={saving || loading} onClick={closeEditor}>{label("إلغاء", "Cancel")}</button>
          </div>
          {locationStatus && <p className="wide" role="status">{renderSettingsMessage(locationStatus, isEn)}</p>}
        </div>
      </fieldset>}

      <section className="wide settings-policy" aria-labelledby="attendance-policy-heading">
        <div className="eyebrow">{label("السياسات", "Policy")}</div>
        <h4 id="attendance-policy-heading">{label("قواعد الحضور والإضافي", "Attendance & overtime rules")}</h4>
        <p className="settings-policy-note">{label("إعدادات تشغيلية فقط؛ لا تمثل كشف رواتب أو ضمانًا لمبلغ مستحق.", "Operational settings only — not a payroll calculation or a promise of amounts owed.")}</p>
        <label className="settings-toggle">
          <input type="checkbox" checked={settings.scheduledAttendance} disabled={loading || saving}
            onChange={event => updateSettings({ scheduledAttendance: event.target.checked })} />
          <span><strong>{label("استخدام الورديات المجدولة", "Use scheduled shifts")}</strong>
            <small>{label("عند إيقافه، يعتمد النظام جلسات اليوم المفتوحة بدل الوردية.", "When off, attendance uses open daily sessions instead of a scheduled shift.")}</small></span>
        </label>
        <label className="settings-toggle">
          <input type="checkbox" checked={settings.gpsAccuracyEnforced} disabled={loading || saving}
            onChange={event => updateSettings({ gpsAccuracyEnforced: event.target.checked })} />
          <span><strong>{label("تفعيل شرط دقة قراءة GPS", "Enforce GPS reading accuracy")}</strong>
            <small>{label("عند إيقافه، يُقبل التسجيل من الكمبيوتر أو الأجهزة ذات الدقة المنخفضة مع بقاء التحقق من نطاق الموقع إذا كان مفعّلًا. تحتفظ الجلسات المفتوحة بقاعدتها عند البدء.", "When off, check-ins from desktop browsers or low-accuracy readings are allowed while site-radius checks stay active if enabled. Open sessions keep the rule frozen at check-in.")}</small></span>
        </label>
        {!settings.scheduledAttendance && <p className="settings-policy-note">{label("الجلسة اليومية المفتوحة تعتمد أساسًا ثابتًا قدره 8 ساعات؛ إعداد ساعات الورديات لا يغيّره.", "Open daily sessions use a fixed eight-hour basis; scheduled-shift hours do not change it.")}</p>}
        <details open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)} className="settings-advanced">
          <summary>{label("إعدادات السياسة المتقدمة", "Advanced policy settings")}</summary>
          <p className="settings-policy-note">{label("ساعات الأساس ويوم الراحة ونطاق دقة GPS تطبق على مسار الورديات المجدولة فقط، ولا تغيّر أساس الجلسة اليومية الثابت (8 ساعات).", "Basic hours, rest day, and GPS accuracy apply only to the scheduled-shift path; they do not change the fixed eight-hour daily-session basis.")}</p>
          <div className="form-grid">
            <label className="field">
              {label("يوم الراحة الأسبوعي", "Weekly rest day")}
              <select disabled={loading || saving} value={settings.weeklyRestDay} onChange={event => updateSettings({ weeklyRestDay: event.target.value as WeeklyRestDay })}>
                {WEEKDAY_OPTIONS.map(day => <option key={day.value} value={day.value}>{isEn ? day.en : day.ar}</option>)}
              </select>
            </label>
            <label className="field">
              {label("الساعات الأساسية اليومية", "Daily basic hours")}
              <input required type="number" min={4} max={12} step={1} disabled={loading || saving} value={settings.dailyBasicHours}
                onChange={event => updateSettings({ dailyBasicHours: event.target.value })} />
              <small className="cell-sub">{label("للوِرديات المجدولة فقط؛ لا يغيّر أساس الجلسة اليومية الثابت.", "Scheduled shifts only; does not change the fixed daily-session basis.")}</small>
            </label>
            <label className="field">
              {label("معامل علاوة الأساسي للمادة 107", "Basic wage premium factor for Article 107")}
              <select disabled={loading || saving} value={settings.overtimeMultiplier}
                onChange={event => updateSettings({ overtimeMultiplier: event.target.value })}>
                {[...new Set(["1.25", "1.5", "1.75", "2", settings.overtimeMultiplier])].map(factor =>
                  <option key={factor} value={factor}>{factor}×</option>)}
              </select>
              <small className="cell-sub">{label("أجر الإضافي = أجر الساعة الإجمالي + (المعامل − 1) × أجر الأساسي للساعة. الحد النظامي لعلاوة الأساسي 50%؛ المعامل الأقل من 1.50 يمنع اعتماد المسير. الحفظ لا يعيد احتساب مسير محفوظ.", "Overtime = total hourly wage + (factor − 1) × basic hourly wage. The basic premium must be at least 50%; a factor below 1.50 blocks approval. Saving does not recalculate saved payroll.")}</small>
            </label>
            <label className="field">
              {label("الحد الأقصى للإضافي اليومي (ساعات)", "Maximum daily overtime (hours)")}
              <input required type="number" min={0} max={8} step={1} disabled={loading || saving} value={settings.maxDailyOvertimeHours}
                onChange={event => updateSettings({ maxDailyOvertimeHours: event.target.value })} />
              <small className="cell-sub">{label("للوِرديات المجدولة فقط.", "Scheduled shifts only.")}</small>
            </label>
            <label className="field">
              {label("أولوية إعدادات الوردية والمصنع", "Shift and factory defaults priority")}
              <select disabled={loading || saving} value={settings.shiftOverridePriority}
                onChange={event => updateSettings({ shiftOverridePriority: event.target.value as ShiftOverridePriority })}>
                <option value="shift_overrides_factory">{label("تخصيصات الوردية تتجاوز إعدادات المصنع", "Shift overrides take precedence over factory defaults")}</option>
                <option value="factory_only">{label("إعدادات المصنع تتجاوز تخصيصات الوردية", "Factory defaults take precedence over shift overrides")}</option>
              </select>
              <small className="cell-sub">{label("يشمل الساعات والاستراحات والإضافي والمواقع.", "Applies to hours, breaks, overtime, and sites.")}</small>
            </label>
            <label className="field">
              {label("دقة قراءة GPS المطلوبة (متر)", "Required GPS reading accuracy (m)")}
              <input required type="number" min={20} max={1000} step={1} disabled={loading || saving || !settings.gpsAccuracyEnforced} value={settings.gpsAccuracyThresholdMeters}
                onChange={event => updateSettings({ gpsAccuracyThresholdMeters: event.target.value })} />
              <small className="cell-sub">{settings.gpsAccuracyEnforced
                ? label("يُطبّق على الورديات المجدولة والجلسات اليومية الجديدة عند تفعيل الموقع، وتحتفظ الجلسة المفتوحة بقاعدتها وحدها عند البدء. مستقل عن نطاق كل موقع.", "Applies to scheduled shifts and new geofenced daily sessions; open sessions keep the rule and threshold frozen at check-in. Independent from each site's radius.")
                : label("شرط دقة GPS متوقف حاليًا؛ فعّل «تفعيل شرط دقة قراءة GPS» أعلاه لتطبيق هذا الحد.", "GPS accuracy enforcement is currently off; enable \"Enforce GPS reading accuracy\" above to apply this limit.")}</small>
            </label>
            <div className="wide settings-legacy-setting">
              <strong>{label("إعداد قديم: احتساب إضافي في يوم الراحة", "Legacy setting: rest-day overtime")}</strong>
              <span>{settings.restDayOvertimeEnabled ? label("مفعّل", "Enabled") : label("غير مفعّل", "Disabled")}</span>
              <small>{label("لا يستهلكه مسار الحساب الحالي؛ يُحفظ كما هو للتوافق فقط ولا يغيّر أي نتيجة.", "Not consumed by the current calculation path; preserved for compatibility and does not change results.")}</small>
            </div>
          </div>
        </details>
      </section>

      {locationStatus && !editor && <p className="wide" role="status">{renderSettingsMessage(locationStatus, isEn)}</p>}
      {saved && <p className="success wide" role="status"><Check size={16} /> {label("تم حفظ إعدادات الحضور", "Attendance settings saved")}</p>}
      <div className="wide settings-save-row">
        <button type="submit" className="btn btn-primary" disabled={loading || saving || editor !== null || (settings.scheduledAttendance && !settings.sites.length)}>
          {saving ? label("جارٍ الحفظ…", "Saving…") : label("حفظ إعدادات الحضور", "Save attendance settings")}
        </button>
        {settings && <button type="button" className="btn" disabled={saving || loading} onClick={() => void load(true)}><RotateCw size={15} /> {label("إعادة تحميل", "Reload")}</button>}
      </div>
    </form>}
  </section>;
}
