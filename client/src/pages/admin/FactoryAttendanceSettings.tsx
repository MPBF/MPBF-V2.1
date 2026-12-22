import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarDays, Check, Clock3, LocateFixed, MapPin, Pencil, Plus, RotateCw, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/app-api";
import type { SitePoint } from "./AttendanceSiteMap";
import { settingsMessage as message, renderSettingsMessage, settingsRequestError, type SettingsMessage } from "./settings-messages";
import "./attendance-settings.css";

const AttendanceSiteMap = lazy(() => import("./AttendanceSiteMap"));
export type WeeklyRestDay = "sunday" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday";
export type FactoryAttendanceSection = "all" | "locations" | "weekly-rest" | "policies" | "hidden";
export type FactoryAttendanceSummary = {
  sitesCount: number;
  geofenceEnabled: boolean;
  weeklyRestDay: WeeklyRestDay;
  overtimeMultiplier: string;
  scheduledAttendance: boolean;
  dirty: boolean;
  configured: boolean;
};
type ShiftOverridePriority = "shift_overrides_factory" | "factory_only";
type Site = { id?: string; clientKey?: string; name: string; latitude: string; longitude: string; radiusMeters: string };
type Settings = {
  scheduledAttendance: boolean;
  geofenceEnabled: boolean;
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
      geofenceEnabled: value?.geofenceEnabled ?? true,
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

export default function FactoryAttendanceSettings({
  refreshToken,
  activeSection = "all",
  onSummaryChange,
}: {
  refreshToken: number;
  activeSection?: FactoryAttendanceSection;
  onSummaryChange?: (summary: FactoryAttendanceSummary) => void;
}) {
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
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);
  const [isDirty, setIsDirty] = useState(false);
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
    setIsDirty(true);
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
      setIsDirty(false);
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
  useEffect(() => {
    if (!settings || !onSummaryChange) return;
    onSummaryChange({
      sitesCount: approvedSites.length,
      geofenceEnabled: settings.geofenceEnabled,
      weeklyRestDay: settings.weeklyRestDay,
      overtimeMultiplier: settings.overtimeMultiplier,
      scheduledAttendance: settings.scheduledAttendance,
      dirty: isDirty || editor !== null,
      configured,
    });
  }, [approvedSites.length, configured, editor, isDirty, onSummaryChange, settings]);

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
        geofenceEnabled: snapshot.geofenceEnabled,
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
        setIsDirty(false);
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

  if (activeSection === "hidden") return null;

  const showLocations = activeSection === "all" || activeSection === "locations";
  const showWeeklyRest = activeSection === "all" || activeSection === "weekly-rest";
  const showPolicies = activeSection === "all" || activeSection === "policies";

  const sectionHeading = showLocations && !showWeeklyRest && !showPolicies
    ? {
      eyebrow: label("المواقع والنطاق الجغرافي", "Locations & Geofence"),
      title: label("مواقع تسجيل الحضور المعتمدة", "Approved Attendance Locations"),
      desc: label("إدارة مواقع المصنع ونطاق التحقق ودقة GPS مركزيًا لجميع الموظفين والورديات.", "Manage factory sites, verification radii, and GPS accuracy centrally for all staff and shifts."),
    }
    : showWeeklyRest && !showLocations && !showPolicies
      ? {
        eyebrow: label("الراحة الأسبوعية", "Weekly Rest"),
        title: label("عطلة الأسبوع المعتمدة", "Weekly Rest Day"),
        desc: label("حدد يوم الراحة الأسبوعي المعتمد في المصنع (مستقل عن تقويم الأعياد والعطل الرسمية أدناه).", "Select the factory's weekly rest day (independent of the official annual holidays calendar below)."),
      }
      : showPolicies && !showLocations && !showWeeklyRest
        ? {
          eyebrow: label("سياسات التشغيل والدوام", "Attendance & Payroll Policies"),
          title: label("سياسات الدوام والغياب والإضافي", "Attendance, Absence & Overtime Policies"),
          desc: label("قواعد الورديات والساعات الأساسية والعمل الإضافي حسب المادة 107، مع ملخص قواعد الغياب المطبقة.", "Shift rules, daily basic hours, Article 107 overtime settings, and active absence & tardiness rules."),
        }
        : {
          eyebrow: label("مواقع الحضور والسياسات", "Attendance sites & policy"),
          title: label("إعدادات الحضور والمواقع والسياسات", "Attendance, Locations & Policy Settings"),
          desc: label("مواقع موثوقة وإعدادات واضحة للفريق من مكان واحد.", "Trusted locations and clear operational policies in one place."),
        };

  return <section className="panel settings-section">
    <div className="panel-head">
      <div>
        <div className="eyebrow">{sectionHeading.eyebrow}</div>
        <h3>{sectionHeading.title}</h3>
        <p className="cell-sub">{sectionHeading.desc}</p>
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
      {showLocations && <>
        <section className="wide settings-policy-card" aria-labelledby="geofence-mode-heading">
          <div className="settings-policy-card-head">
            <div>
              <div className="eyebrow">{label("تقييد الموقع", "Location Restriction")}</div>
              <h4 id="geofence-mode-heading">{label("نطاق تسجيل الحضور والانصراف", "Attendance location restriction")}</h4>
              <p>{label("يمكنك إلغاء التقييد الجغرافي للسماح للموظفين بتسجيل الحضور والانصراف من أي موقع دون اشتراط نطاق المصنع.", "Disable location restriction to allow employees to check in and check out from any location without factory geofence checks.")}</p>
            </div>
          </div>
          <label className="settings-toggle">
            <input type="checkbox" checked={settings.geofenceEnabled} disabled={loading || saving}
              data-testid="factory-geofence-enabled-toggle"
              onChange={event => updateSettings({ geofenceEnabled: event.target.checked })} />
            <span><strong>{label("تقييد الحضور والانصراف بمواقع المصنع المعتمدة", "Restrict check-in & check-out to approved factory sites")}</strong>
              <small>{settings.geofenceEnabled
                ? label("مفعّل — يجب أن يكون الموظف داخل نطاق أحد المواقع المعتمدة أدناه لتسجيل الحضور والانصراف.", "On — employees must be within one of the approved sites below to check in and out.")
                : label("متوقف — يُسمح بتسجيل الحضور والانصراف من أي موقع دون اشتراط نطاق جغرافي أو قراءة GPS. الجلسات المفتوحة تحتفظ بقاعدتها عند البدء.", "Off — check-in and check-out are allowed from any location without geofence or GPS requirements. Open sessions keep the rule frozen at check-in.")}</small></span>
          </label>
        </section>

        <div className="wide settings-central-banner" role="note">
          <ShieldCheck size={18} aria-hidden="true" />
          <span>{label(
            "تحديد المواقع محصور في إدارة المصنع فقط؛ جميع الورديات وجلسات الحضور تعتمد المواقع المحفوظة هنا تلقائيًا.",
            "Location management is restricted to Factory Settings; all shifts and attendance sessions automatically use the approved sites saved here.",
          )}</span>
        </div>

        <section className="wide" aria-labelledby="attendance-sites-heading">
          <div className="panel-head">
            <div>
              <div className="eyebrow">{label("المواقع", "Sites")}</div>
              <h4 id="attendance-sites-heading">{label("مواقع المصنع المعتمدة", "Approved factory sites")}</h4>
              <p className="cell-sub">{label("اختيار النقطة يضيفها للمسودة فقط؛ تصبح التعديلات نافذة بعد الحفظ.", "Selecting a point stages a draft only; changes take effect after saving.")}</p>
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
                <small>{label(`نطاق التحقق: ${site.radiusMeters} متر`, `Verification radius: ${site.radiusMeters} m`)}</small>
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
              <p>{label("سيُزال الموقع من المسودة ويُطبق الحذف عند حفظ الإعدادات. الجلسات المفتوحة حاليًا تحتفظ بلقطتها حتى الإغلاق.", "The site will be removed from the draft and take effect upon saving. Open sessions keep their frozen snapshot until closed.")}</p>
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
            <label className="field">
              {label("نطاق التحقق حول الموقع (متر)", "Verification radius around site (m)")}
              <input required type="number" min={20} max={5000} step={1} disabled={loading || saving} value={editorSite.radiusMeters} onChange={event => updateSite("radiusMeters", event.target.value)} />
              <small className="cell-sub">{label("القيمة الافتراضية 300 متر (بين 20 و5000 متر).", "Default is 300 meters (between 20 and 5,000 m).")}</small>
            </label>
            <div className="wide settings-site-actions">
              <button type="button" className="btn btn-primary" disabled={saving || loading || locating || !editorSite.name.trim() || !sitePoint(editorSite) || Number(editorSite.radiusMeters) < 20 || Number(editorSite.radiusMeters) > 5000}
                onClick={stageEditor}>{editor.target.kind === "new" ? label("إضافة الموقع للمسودة", "Add site to draft") : label("اعتماد التعديل في المسودة", "Update site in draft")}</button>
              <button type="button" className="btn" disabled={saving || loading} onClick={closeEditor}>{label("إلغاء", "Cancel")}</button>
            </div>
            {locationStatus && <p className="wide" role="status">{renderSettingsMessage(locationStatus, isEn)}</p>}
          </div>
        </fieldset>}

        <section className="wide settings-policy-card" aria-labelledby="gps-accuracy-heading">
          <div className="settings-policy-card-head">
            <div>
              <div className="eyebrow">{label("دقة الموقع", "GPS Accuracy")}</div>
              <h4 id="gps-accuracy-heading">{label("ضوابط دقة قراءة GPS", "GPS accuracy controls")}</h4>
              <p>{label("تحكم في قبول أو رفض القراءات منخفضة الدقة (مثل متصفحات الكمبيوتر) مع إبقاء التحقق من نطاق الموقع فعّالًا.", "Control whether low-accuracy readings (such as desktop browsers) are accepted while site-radius checks stay active.")}</p>
            </div>
          </div>
          <label className="settings-toggle">
            <input type="checkbox" checked={settings.gpsAccuracyEnforced} disabled={loading || saving || !settings.geofenceEnabled}
              onChange={event => updateSettings({ gpsAccuracyEnforced: event.target.checked })} />
            <span><strong>{label("تفعيل شرط دقة قراءة GPS", "Enforce GPS reading accuracy")}</strong>
              <small>{!settings.geofenceEnabled
                ? label("لا يُطبّق حاليًا لأن التقييد الجغرافي متوقف (التسجيل مسموح من أي موقع).", "Not applied while location restriction is off (attendance is allowed from any location).")
                : label("عند إيقافه، يُقبل التسجيل من الكمبيوتر أو الأجهزة ذات الدقة المنخفضة مع بقاء التحقق من نطاق الموقع. تحتفظ الجلسات المفتوحة بقاعدتها عند البدء.", "When off, check-ins from desktop browsers or low-accuracy readings are allowed while site-radius checks stay active. Open sessions keep the rule frozen at check-in.")}</small></span>
          </label>
          <div className="form-grid">
            <label className="field">
              {label("الحد الأقصى لدقة قراءة GPS (متر)", "Maximum GPS accuracy threshold (m)")}
              <input required type="number" min={20} max={1000} step={1} disabled={loading || saving || !settings.geofenceEnabled || !settings.gpsAccuracyEnforced} value={settings.gpsAccuracyThresholdMeters}
                onChange={event => updateSettings({ gpsAccuracyThresholdMeters: event.target.value })} />
              <small className="cell-sub">{settings.gpsAccuracyEnforced
                ? label("يُطبّق على الورديات المجدولة والجلسات اليومية الجديدة عند تفعيل الموقع، ومستقل عن نطاق كل موقع.", "Applies to scheduled shifts and new geofenced daily sessions; independent from each site's radius.")
                : label("شرط دقة GPS متوقف حاليًا؛ فعّل الخيار أعلاه لتطبيق هذا الحد.", "GPS accuracy enforcement is currently off; enable the toggle above to apply this limit.")}</small>
            </label>
          </div>
        </section>
      </>}

      {showWeeklyRest && <section className="wide settings-policy-card" aria-labelledby="weekly-rest-heading">
        <div className="settings-policy-card-head">
          <div>
            <div className="eyebrow">{label("عطلة الأسبوع", "Weekly Rest Day")}</div>
            <h4 id="weekly-rest-heading">{label("يوم الراحة الأسبوعي للمصنع", "Factory weekly rest day")}</h4>
            <p>{label("يُستثنى هذا اليوم من الغياب في الحضور المجدول وتقارير الموارد البشرية ومسير الرواتب، ويُحتسب العمل فيه كإضافي.", "Excluded from absence in scheduled attendance, HR summaries, and payroll; work performed on this day counts as overtime.")}</p>
          </div>
          <CalendarDays size={20} color="var(--orange)" aria-hidden="true" />
        </div>
        <div className="form-grid">
          <label className="field">
            {label("يوم الراحة الأسبوعي", "Weekly rest day")}
            <select disabled={loading || saving} value={settings.weeklyRestDay} onChange={event => updateSettings({ weeklyRestDay: event.target.value as WeeklyRestDay })}>
              {WEEKDAY_OPTIONS.map(day => <option key={day.value} value={day.value}>{isEn ? day.en : day.ar}</option>)}
            </select>
            <small className="cell-sub">{label("يوم واحد أسبوعيًا (الافتراضي: الجمعة). التعديل يسري مستقبليًا دون تغيير الجلسات أو المسيرات المحفوظة.", "One day per week (default: Friday). Changes apply prospectively without altering saved sessions or payroll.")}</small>
          </label>
        </div>
      </section>}

      {showPolicies && <>
        <section className="wide settings-policy-card" aria-labelledby="attendance-mode-heading">
          <div className="settings-policy-card-head">
            <div>
              <div className="eyebrow">{label("نظام الدوام", "Attendance Mode")}</div>
              <h4 id="attendance-mode-heading">{label("الورديات والساعات الأساسية", "Shifts & daily basic hours")}</h4>
              <p>{label("إعدادات تشغيلية فقط؛ الحفظ لا يعيد احتساب مسير محفوظ أو جلسات منتهية.", "Operational settings only; saving does not recalculate saved payroll or past sessions.")}</p>
            </div>
            <Clock3 size={20} color="var(--orange)" aria-hidden="true" />
          </div>
          <label className="settings-toggle">
            <input type="checkbox" checked={settings.scheduledAttendance} disabled={loading || saving}
              onChange={event => updateSettings({ scheduledAttendance: event.target.checked })} />
            <span><strong>{label("استخدام الورديات المجدولة", "Use scheduled shifts")}</strong>
              <small>{label("عند إيقافه، يعتمد النظام جلسات اليوم المفتوحة بدل الوردية بأساس ثابت قدره 8 ساعات.", "When off, attendance uses open daily sessions with a fixed 8-hour basis instead of scheduled shifts.")}</small></span>
          </label>
          <div className="form-grid">
            <label className="field">
              {label("الساعات الأساسية اليومية", "Daily basic hours")}
              <input required type="number" min={4} max={12} step={1} disabled={loading || saving} value={settings.dailyBasicHours}
                onChange={event => updateSettings({ dailyBasicHours: event.target.value })} />
              <small className="cell-sub">{label("للوِرديات المجدولة ومسير الرواتب؛ لا يغيّر أساس الجلسة اليومية الثابت (8 ساعات).", "For scheduled shifts and payroll; does not change the fixed 8-hour daily-session basis.")}</small>
            </label>
            <label className="field">
              {label("أولوية إعدادات الوردية والمصنع", "Shift and factory defaults priority")}
              <select disabled={loading || saving} value={settings.shiftOverridePriority}
                onChange={event => updateSettings({ shiftOverridePriority: event.target.value as ShiftOverridePriority })}>
                <option value="shift_overrides_factory">{label("تخصيصات الوردية تتجاوز إعدادات المصنع", "Shift overrides take precedence over factory defaults")}</option>
                <option value="factory_only">{label("إعدادات المصنع تتجاوز تخصيصات الوردية", "Factory defaults take precedence over shift overrides")}</option>
              </select>
              <small className="cell-sub">{label("يشمل الساعات والاستراحات والإضافي فقط؛ أما مواقع الحضور فتُدار دائمًا من إعدادات المصنع.", "Applies to hours, breaks, and overtime only; attendance locations are always managed in Factory Settings.")}</small>
            </label>
          </div>
        </section>

        <section className="wide settings-policy-card" aria-labelledby="overtime-policy-heading">
          <div className="settings-policy-card-head">
            <div>
              <div className="eyebrow">{label("العمل الإضافي", "Overtime Policy")}</div>
              <h4 id="overtime-policy-heading">{label("قواعد الإضافي (المادة 107)", "Overtime rules (Article 107)")}</h4>
              <p>{label("تُجمَّد هذه القيم في لقطة كل جلسة جديدة وكل مسودة مسير رواتب جديد.", "These values are frozen inside each new session snapshot and each new payroll draft.")}</p>
            </div>
          </div>
          <div className="form-grid">
            <label className="field">
              {label("معامل علاوة الأساسي للمادة 107", "Basic wage premium factor for Article 107")}
              <select disabled={loading || saving} value={settings.overtimeMultiplier}
                onChange={event => updateSettings({ overtimeMultiplier: event.target.value })}>
                {[...new Set(["1.25", "1.5", "1.75", "2", settings.overtimeMultiplier])].map(factor =>
                  <option key={factor} value={factor}>{factor}×</option>)}
              </select>
              <small className="cell-sub">{label("أجر الإضافي = (الراتب الأساسي ÷ 30 ÷ ساعات العمل اليومية) × معامل الإضافي × ساعات الإضافي. الحد الأدنى 1.5× لاعتماد المسير.", "Overtime = (basic salary ÷ 30 ÷ daily basic hours) × overtime factor × overtime hours. Minimum 1.5× is required to approve payroll.")}</small>
            </label>
            <label className="field">
              {label("الحد الأقصى للإضافي اليومي (ساعات)", "Maximum daily overtime (hours)")}
              <input required type="number" min={0} max={8} step={1} disabled={loading || saving} value={settings.maxDailyOvertimeHours}
                onChange={event => updateSettings({ maxDailyOvertimeHours: event.target.value })} />
              <small className="cell-sub">{label("الحد الافتراضي للورديات المجدولة. كامل ساعات العمل في الأعياد والعطل الرسمية المعتمدة تُحتسب إضافيًا قياسيًا.", "Default cap for scheduled shifts. All worked hours on approved official holidays count as standard Article 107 overtime.")}</small>
            </label>
          </div>
          <div className="settings-legacy-setting">
            <strong>{label("إعداد توافق قديم: احتساب إضافي في يوم الراحة", "Legacy compatibility setting: rest-day overtime")}</strong>
            <span>{settings.restDayOvertimeEnabled ? label("مفعّل", "Enabled") : label("غير مفعّل", "Disabled")}</span>
            <small>{label("لا يستهلكه مسار الحساب الحالي؛ يُحفظ كما هو للتوافق فقط ولا يغيّر أي نتيجة.", "Not consumed by the current calculation path; preserved for compatibility and does not change results.")}</small>
          </div>
        </section>

        <section className="wide settings-policy-card" aria-labelledby="absence-policy-heading">
          <div className="settings-policy-card-head">
            <div>
              <div className="eyebrow">{label("سياسات الغياب والتأخير", "Absence & Tardiness Policy")}</div>
              <h4 id="absence-policy-heading">{label("القواعد المطبقة حاليًا للغياب والتأخير", "Active absence & tardiness rules")}</h4>
              <p>{label("ملخص القواعد المعتمدة حاليًا في الحضور اليومي ومسير الرواتب.", "Summary of the currently active rules in daily attendance and payroll.")}</p>
            </div>
            <ShieldAlert size={20} color="var(--orange)" aria-hidden="true" />
          </div>
          <ul className="settings-rules-list">
            <li>
              <strong>{label("الغياب غير المبرر", "Unexcused absence")}</strong>
              <span>{label("عدم تسجيل الحضور في يوم عمل مجدول بعد انتهاء نافذة الوردية يُحتسب يوم غياب كامل، وتُستثنى منه عطلة الأسبوع والعطل الرسمية المعتمدة والإجازات المعتمدة.", "Missing check-in on a scheduled workday after the shift window closes counts as a full absent day. Weekly rest days, approved official holidays, and approved leaves are excluded.")}</span>
            </li>
            <li>
              <strong>{label("التأخير والانصراف المبكر", "Late arrival & early departure")}</strong>
              <span>{label("يُحتسب التأخير أو الانصراف المبكر كعجز دقائق واحد عن ساعات الأساس اليومية دون ازدواج خصم.", "Late arrival or early departure is recorded as a single shortfall in minutes against daily basic hours without double deduction.")}</span>
            </li>
            <li>
              <strong>{label("الجلسات غير المكتملة (دون انصراف)", "Incomplete sessions (missing checkout)")}</strong>
              <span>{label("لا تُحتسب ساعات مدفوعة تلقائيًا عند غياب بصمة الانصراف، وتبقى معلّقة حتى التصحيح الإداري من الموارد البشرية.", "No payable hours are synthesized when checkout is missing; the day stays pending until HR reviews and corrects it.")}</span>
            </li>
          </ul>
        </section>
      </>}

      {locationStatus && !editor && <p className="wide" role="status">{renderSettingsMessage(locationStatus, isEn)}</p>}
      {saved && <p className="success wide" role="status"><Check size={16} /> {label("تم حفظ إعدادات المصنع", "Factory settings saved")}</p>}
      <div className="wide settings-save-row">
        <button type="submit" className="btn btn-primary" disabled={loading || saving || editor !== null || (settings.geofenceEnabled && settings.scheduledAttendance && !settings.sites.length)}>
          {saving ? label("جارٍ الحفظ…", "Saving…") : label("حفظ إعدادات الحضور والمواقع", "Save attendance & location settings")}
        </button>
        {settings && <button type="button" className="btn" disabled={saving || loading} onClick={() => void load(true)}><RotateCw size={15} /> {label("إعادة تحميل", "Reload")}</button>}
      </div>
    </form>}
  </section>;
}
