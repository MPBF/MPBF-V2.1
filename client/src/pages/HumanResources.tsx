import i18n, { intlLocale, localizedName, translate } from "../i18n";
import { hrApi as api } from "../lib/hr-api";
import { Check, ClipboardList, Clock3, Edit3, FileSpreadsheet, LocateFixed, MapPin, Plus, Search, ShieldAlert, Trash2, UserRoundCheck, UsersRound, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useAccessibleDialog } from "../lib/use-accessible-dialog";

import type { SitePoint } from "./admin/AttendanceSiteMap";
import HumanResourcesOperations from "./HumanResourcesOperations";
import SelfServiceAdmin from "./SelfServiceAdmin";
import PageHero from "../components/PageHero";
import "./human-resources.css";
const AttendanceSiteMap = lazy(() => import("./admin/AttendanceSiteMap"));
const MonthlyPayroll = lazy(() => import("./MonthlyPayroll"));

type Shift = {
  id: string; name_ar: string; name_en: string | null; start_time: string; end_time: string;
  next_day_checkin_time: string;
  break_window_start?: string | null; break_window_end?: string | null;
  early_checkin_minutes: number; late_checkout_minutes: number; break_minutes: number;
  geofence_enabled: boolean; geofence_center_lat: number | null; geofence_center_lng: number | null;
  geofence_radius_meters: number; is_active: boolean; assigned_users: number;
  created_at?: string; updated_at?: string;
};
type Employee = {
  id: number; username: string | null; display_name: string | null; display_name_ar: string | null;
  section_id: string | null; section_name?: string | null; section_name_ar?: string | null; section_name_en?: string | null; assignment_id: number | null; shift_id: string | null; assigned_at: string | null;
};
type History = { id: number; user_id: number; shift_id: string; assigned_at: string; unassigned_at: string | null; assigned_by: number | null };
type HrData = { shifts: Shift[]; users: Employee[]; history: History[] };

const normalizeHrData = (raw: Partial<HrData> | null | undefined): HrData => ({
  shifts: Array.isArray(raw?.shifts) ? raw.shifts : [],
  users: Array.isArray(raw?.users) ? raw.users : [],
  history: Array.isArray(raw?.history) ? raw.history : [],
});

const emptyShift: Shift = {
  id: "", name_ar: "", name_en: "", start_time: "08:00", end_time: "16:00",
  next_day_checkin_time: "06:00",
  early_checkin_minutes: 15, late_checkout_minutes: 15, break_minutes: 30,
  geofence_enabled: false, geofence_center_lat: null, geofence_center_lng: null,
  geofence_radius_meters: 300, is_active: true, assigned_users: 0,
};

const employeeName = (employee: Employee) => localizedName(employee.display_name_ar, employee.display_name,
  employee.username || `${translate("مستخدم")} ${employee.id}`);
const shiftName = (shift: Shift) => localizedName(shift.name_ar, shift.name_en, shift.id);
const sectionName = (employee: Employee) => localizedName(employee.section_name_ar || employee.section_name, employee.section_name_en);
const timeStamp = (value: string | null) => value ? new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(value)) : translate("مستمرة");

export default function HumanResources({ canReviewRequests, canManageHr = true, canViewPayroll = false, canManagePayroll = false }: {
  canReviewRequests: boolean; canManageHr?: boolean; canViewPayroll?: boolean; canManagePayroll?: boolean;
}) {
  const [data, setData] = useState<HrData>({ shifts: [], users: [], history: [] });
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkShift, setBulkShift] = useState("");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Shift | null>(null);
  const [choosingLocation, setChoosingLocation] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"shifts" | "audit" | "report" | "violations" | "requests" | "payroll">(canManageHr ? "shifts" : "payroll");
  const [refreshToken, setRefreshToken] = useState(0);
  const [payrollDirty, setPayrollDirty] = useState(false);
  const geoRequest = useRef(0);
  useEffect(() => () => { geoRequest.current++; }, []);
  const closeShift = () => {
    if (busy === "shift") return;
    geoRequest.current++;
    setChoosingLocation(false);
    setDraft(null);
    if (busy === "location") setBusy("");
  };
  const shiftDialog = useAccessibleDialog<HTMLFormElement>(draft !== null, closeShift);

  const load = useCallback(async () => {
    if (!canManageHr) { setLoading(false); return; }
    setLoading(true); setError("");
    try { setData(normalizeHrData(await api<Partial<HrData>>("/data"))); }
    catch (cause) { setError((cause as Error).message); }
    finally { setLoading(false); }
  }, [canManageHr]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!canManageHr && tab !== "payroll") setTab("payroll");
    else if (!canViewPayroll && tab === "payroll") setTab("shifts");
  }, [canManageHr, canViewPayroll, tab]);

  const visibleUsers = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return data.users;
    return data.users.filter((employee) => `${employeeName(employee)} ${employee.username || ""} ${sectionName(employee)} ${employee.section_id || ""}`.toLowerCase().includes(term));
  }, [data.users, search]);
  const shiftById = useMemo(() => new Map(data.shifts.map((shift) => [shift.id, shift])), [data.shifts]);

  const saveShift = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || choosingLocation || busy === "location") return;
    if (draft.start_time === draft.end_time) { setError(translate("وقت بداية الوردية ونهايتها لا يمكن أن يتساويا.")); return; }
    const hasValidPoint = draft.geofence_center_lat !== null && draft.geofence_center_lng !== null
      && Number.isFinite(Number(draft.geofence_center_lat)) && Number.isFinite(Number(draft.geofence_center_lng));
    if (draft.geofence_enabled && !hasValidPoint) {
      setError(i18n.language === "en"
        ? "Choose the shift site on the map or use your current location before saving."
        : "اختر موقع الوردية من الخريطة أو استخدم موقعك الحالي قبل حفظ الوردية.");
      return;
    }
    setBusy("shift"); setError(""); setNotice("");
    try {
      const { assigned_users: _assignedUsers, created_at: _createdAt, updated_at: _updatedAt, next_day_checkin_time: _legacyBoundary, ...editable } = draft;
      const payload = {
        ...editable,
        name_en: draft.name_en || null,
        geofence_center_lat: draft.geofence_enabled && hasValidPoint ? Number(draft.geofence_center_lat) : null,
        geofence_center_lng: draft.geofence_enabled && hasValidPoint ? Number(draft.geofence_center_lng) : null,
        geofence_radius_meters: Number(draft.geofence_radius_meters),
        early_checkin_minutes: Number(draft.early_checkin_minutes),
        late_checkout_minutes: Number(draft.late_checkout_minutes),
        break_minutes: Number(draft.break_minutes),
        break_window_start: draft.break_window_start || null, break_window_end: draft.break_window_end || null,
      };
      await api(editingId ? `/shifts/${encodeURIComponent(editingId)}` : "/shifts", {
        method: editingId ? "PUT" : "POST",
        body: JSON.stringify(editingId ? (({ id: _id, ...rest }) => rest)(payload) : payload),
      });
      setDraft(null); setEditingId(null); setNotice(translate(editingId ? "تم تحديث الوردية." : "تم إنشاء الوردية."));
      await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const removeShift = async (shift: Shift) => {
    if (!confirm(translate("حذف وردية {{name}}؟", { name: i18n.language === "en" ? shift.name_en || shift.name_ar : shift.name_ar }))) return;
    setBusy(`delete-${shift.id}`); setError(""); setNotice("");
    try { await api(`/shifts/${encodeURIComponent(shift.id)}`, { method: "DELETE" }); setNotice(translate("تم حذف الوردية.")); await load(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const assign = async (userIds: number[], shiftId: string | null) => {
    if (!userIds.length) return;
    setBusy("assign"); setError(""); setNotice("");
    try {
      const result = await api<{ changed: number }>("/assignments", { method: "POST", body: JSON.stringify({ user_ids: userIds, shift_id: shiftId }) });
      setNotice(`تم تحديث ورديات ${result.changed} مستخدم.`); setSelected([]); await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const setShiftLocation = (point: SitePoint) => {
    setDraft(current => current ? {
      ...current, geofence_enabled: true,
      geofence_center_lat: Number(point.latitude.toFixed(6)),
      geofence_center_lng: Number(point.longitude.toFixed(6)),
    } : null);
    setChoosingLocation(false);
    setError("");
  };

  const useCurrentLocation = () => {
    if (!draft) return;
    if (!navigator.geolocation) {
      setError(i18n.language === "en"
        ? "This browser does not provide device location. Choose the shift site on the map."
        : "المتصفح لا يدعم تحديد موقع الجهاز. اختر موقع الوردية من الخريطة.");
      setChoosingLocation(true);
      return;
    }
    setBusy("location"); setError("");
    const request = ++geoRequest.current;
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (geoRequest.current !== request) return;
        setShiftLocation(coords);
        setBusy("");
      },
      (failure) => {
        if (geoRequest.current !== request) return;
        const inEmbeddedFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();
        setError(failure.code === 1
          ? (inEmbeddedFrame
            ? (i18n.language === "en"
              ? "The embedded preview blocks device location. Open the app in a separate tab to use your current location, or choose the shift site on the map below."
              : "نافذة المعاينة تمنع الوصول إلى موقع الجهاز. افتح التطبيق في تبويب مستقل لاستخدام موقعك الحالي، أو اختر موقع الوردية من الخريطة أدناه.")
            : (i18n.language === "en"
              ? "Location permission was denied. Choose the shift site on the map."
              : "لم يسمح المتصفح بالوصول إلى موقع الجهاز. اختر موقع الوردية من الخريطة."))
          : (i18n.language === "en"
            ? "Could not determine your location. Choose the shift site on the map."
            : "تعذّر تحديد موقعك الحالي. اختر موقع الوردية من الخريطة."));
        setChoosingLocation(true); setBusy("");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

  return <div className={`hr-page${tab === "payroll" ? " hr-page-payroll" : ""}`} dir={document.documentElement.dir}>
    <PageHero kicker={translate("الموارد البشرية · التشغيل")} title={translate("الموارد البشرية")} description="إدارة الورديات والحضور والتقارير والمخالفات من مركز واحد." onRefresh={() => { void load(); setRefreshToken((token) => token + 1); }} refreshing={loading || !!busy} />
    <div className="hr-tabs" role="tablist" aria-label={translate("الموارد البشرية")} onClickCapture={event => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (payrollDirty && button?.id !== `hr-tab-${tab}` &&
        !window.confirm(i18n.language === "en" ? "Discard unsaved payroll or salary changes?" : "تجاهل تغييرات الرواتب غير المحفوظة؟")) {
        event.preventDefault(); event.stopPropagation();
      }
    }}>
      {canManageHr && <>
      <button id="hr-tab-shifts" aria-controls="hr-panel-shifts" className={tab === "shifts" ? "active" : ""} role="tab" aria-selected={tab === "shifts"} onClick={() => setTab("shifts")}><Clock3 size={17} />{" "}{translate("إدارة الورديات")}</button>
      <button id="hr-tab-audit" aria-controls="hr-panel-audit" className={tab === "audit" ? "active" : ""} role="tab" aria-selected={tab === "audit"} onClick={() => setTab("audit")}><ClipboardList size={17} />{" "}{i18n.language === "en" ? "Daily attendance" : "حضور اليوم"}</button>
      <button id="hr-tab-report" aria-controls="hr-panel-report" className={tab === "report" ? "active" : ""} role="tab" aria-selected={tab === "report"} onClick={() => setTab("report")}><FileSpreadsheet size={17} />{" "}{translate("كشف الحضور")}</button>
      <button id="hr-tab-violations" aria-controls="hr-panel-violations" className={tab === "violations" ? "active" : ""} role="tab" aria-selected={tab === "violations"} onClick={() => setTab("violations")}><ShieldAlert size={17} />{" "}{translate("مخالفات الموظفين")}</button>
      {canReviewRequests && <button id="hr-tab-requests" aria-controls="hr-panel-requests" className={tab === "requests" ? "active" : ""} role="tab" aria-selected={tab === "requests"} onClick={() => setTab("requests")}><ClipboardList size={17} />{" "}{translate("الطلبات الإدارية")}</button>}
      </>}
      {canViewPayroll && <button id="hr-tab-payroll" aria-controls="hr-panel-payroll" className={tab === "payroll" ? "active" : ""} role="tab" aria-selected={tab === "payroll"} onClick={() => setTab("payroll")}><FileSpreadsheet size={17} />{" "}{i18n.language === "en" ? "Monthly payroll" : "مسير الرواتب"}</button>}
    </div>
    {error && <div className="hr-alert error" role="alert">{error}</div>}{notice && <div className="hr-alert success" role="status"><Check size={16} />{notice}</div>}

    <div id={`hr-panel-${tab}`} role="tabpanel" aria-labelledby={`hr-tab-${tab}`}>
    {tab === "shifts" && <>
    <section className="hr-shift-section">
      <div className="hr-section-head"><div><span>{translate("تعريفات التشغيل")}</span><h3>{translate("الورديات الحالية")}</h3></div><button className="hr-primary" type="button" onClick={() => { setError(""); setChoosingLocation(false); setEditingId(null); setDraft({ ...emptyShift, id: `shift-${Date.now()}` }); }}><Plus size={17} />{" "}{translate("إضافة وردية")}</button></div>
      <div className="hr-shift-grid">{data.shifts.map((shift) => <article className={`hr-shift-card ${shift.is_active ? "" : "inactive"}`} key={shift.id}>
        <div className="hr-shift-top"><div className="hr-shift-clock"><Clock3 size={19} /></div><div><strong>{shiftName(shift)}</strong><small>{i18n.language === "en" ? shift.id : shift.name_en || shift.id}</small></div><span>{shift.assigned_users}{" "}{translate("موظف")}</span></div>
        <div className="hr-shift-time"><b>{shift.start_time}</b><i /><b>{shift.end_time}</b></div>
         <div className="hr-shift-meta"><span><MapPin size={13} />{shift.geofence_enabled ? `${shift.geofence_radius_meters} متر` : (i18n.language === "en" ? "Factory sites" : "مواقع المصنع")}</span><span>{translate("تُحتسب الوردية في يوم بدايتها")}</span><span>{translate("سماح ±")}{" "}{shift.early_checkin_minutes}/{shift.late_checkout_minutes}{" "}{translate("د")}</span></div>
        <footer><button type="button" onClick={() => { setError(""); setChoosingLocation(false); setEditingId(shift.id); setDraft({ ...shift }); }}><Edit3 size={15} />{" "}{translate("تعديل")}</button><button type="button" disabled={busy === `delete-${shift.id}`} onClick={() => void removeShift(shift)}><Trash2 size={15} />{" "}{translate("حذف")}</button></footer>
      </article>)}{!loading && !data.shifts.length && <div className="hr-empty">{translate("لا توجد ورديات. أنشئ الوردية الأولى للبدء.")}</div>}</div>
    </section>

    <section className="hr-assignment-section">
      <div className="hr-section-head"><div><span>{translate("توزيع الفريق")}</span><h3>{translate("تكليف المستخدمين")}</h3></div><div className="hr-search"><Search size={16} /><input aria-label={translate("بحث بالاسم أو المستخدم…")} placeholder={translate("بحث بالاسم أو المستخدم…")} value={search} onChange={(event) => setSearch(event.target.value)} /></div></div>
      <div className="hr-bulk"><div><UsersRound size={18} /><strong>{selected.length}</strong><span>{translate("محدد")}</span></div><select aria-label={translate("اختر الوردية")} value={bulkShift} onChange={(event) => setBulkShift(event.target.value)}><option value="">{translate("اختر الوردية")}</option>{data.shifts.filter((shift) => shift.is_active).map((shift) => <option key={shift.id} value={shift.id}>{shiftName(shift)}</option>)}</select><button type="button" disabled={!selected.length || !bulkShift || busy === "assign"} onClick={() => void assign(selected, bulkShift)}><UserRoundCheck size={16} />{" "}{translate("تكليف المحددين")}</button><button className="muted" type="button" disabled={!selected.length || busy === "assign"} onClick={() => void assign(selected, null)}><X size={16} />{" "}{translate("إلغاء التكليف")}</button></div>
      <div className="hr-table-wrap"><table><thead><tr><th><input type="checkbox" aria-label={translate("تحديد الجميع")} checked={visibleUsers.length > 0 && visibleUsers.every((employee) => selected.includes(employee.id))} onChange={(event) => setSelected(event.target.checked ? Array.from(new Set([...selected, ...visibleUsers.map((employee) => employee.id)])) : selected.filter((id) => !visibleUsers.some((employee) => employee.id === id)))} /></th><th>{translate("المستخدم")}</th><th>{translate("القسم")}</th><th>{translate("الوردية الحالية")}</th><th>{translate("بداية التكليف")}</th><th>{translate("تغيير فردي")}</th></tr></thead><tbody>{visibleUsers.map((employee) => <tr key={employee.id}><td><input type="checkbox" aria-label={employeeName(employee)} checked={selected.includes(employee.id)} onChange={(event) => setSelected(event.target.checked ? [...selected, employee.id] : selected.filter((id) => id !== employee.id))} /></td><td><strong>{employeeName(employee)}</strong><small>{employee.username || "—"}</small></td><td>{sectionName(employee)}</td><td><span className={`hr-shift-pill ${employee.shift_id ? "assigned" : "unassigned"}`}>{employee.shift_id ? (shiftById.has(employee.shift_id) ? shiftName(shiftById.get(employee.shift_id)!) : employee.shift_id) : translate("غير مكلف")}</span></td><td>{timeStamp(employee.assigned_at)}</td><td><select aria-label={`${translate("الوردية الحالية")}: ${employeeName(employee)}`} value={employee.shift_id || ""} disabled={busy === "assign"} onChange={(event) => void assign([employee.id], event.target.value || null)}><option value="">{translate("بدون وردية")}</option>{data.shifts.filter((shift) => shift.is_active).map((shift) => <option key={shift.id} value={shift.id}>{shiftName(shift)}</option>)}</select></td></tr>)}</tbody></table></div>
    </section>

    <section className="hr-history"><div className="hr-section-head"><div><span>{translate("سجل التكليفات")}</span><h3>{translate("آخر تغييرات الورديات")}</h3></div></div><div className="hr-history-list">{data.history.slice(0, 20).map((entry) => { const employee = data.users.find((item) => item.id === entry.user_id); return <div key={entry.id}><span className={entry.unassigned_at ? "closed" : "open"} /><strong>{employee ? employeeName(employee) : `مستخدم ${entry.user_id}`}</strong><b>{shiftById.get(entry.shift_id)?.name_ar || entry.shift_id}</b><small>{timeStamp(entry.assigned_at)} ← {timeStamp(entry.unassigned_at)}</small></div>; })}</div></section>
    </>}

    {tab === "requests" && canReviewRequests && <SelfServiceAdmin mode="requests" refreshToken={refreshToken} />}
    {tab === "payroll" && canViewPayroll && <Suspense fallback={<p role="status">{i18n.language === "en" ? "Loading payroll…" : "جارٍ تحميل المسير…"}</p>}><MonthlyPayroll canManage={canManagePayroll} refreshToken={refreshToken} onDirtyChange={setPayrollDirty} /></Suspense>}
    {canManageHr && tab !== "shifts" && tab !== "requests" && tab !== "payroll" && <HumanResourcesOperations tab={tab} employees={data.users} refreshToken={refreshToken} />}
    </div>

    {draft && <div className="hr-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && closeShift()}><form ref={shiftDialog} className="hr-modal" role="dialog" aria-modal="true" aria-labelledby="shift-dialog-title" tabIndex={-1} onSubmit={saveShift}><header><div><span>SHIFT DEFINITION</span><h3 id="shift-dialog-title">{editingId ? translate("تعديل الوردية") : translate("إضافة وردية")}</h3></div><button type="button" disabled={busy === "shift"} onClick={closeShift} aria-label={translate("إغلاق")}><X /></button></header><div className="hr-form-grid">
      {error && <div className="hr-alert error" role="alert">{error}</div>}
      {!editingId && <label><span>{translate("رمز الوردية")}</span><input required value={draft.id} onChange={(event) => setDraft({ ...draft, id: event.target.value })} /></label>}
      <label><span>{translate("اسم الوردية بالعربية")}</span><input id="shift-name-ar" required value={draft.name_ar} onChange={(event) => setDraft({ ...draft, name_ar: event.target.value })} /></label><label><span>{translate("الاسم بالإنجليزية")}</span><input id="shift-name-en" value={draft.name_en || ""} onChange={(event) => setDraft({ ...draft, name_en: event.target.value })} /></label>
       <label><span>{translate("وقت البداية")}</span><input type="time" required value={draft.start_time} onChange={(event) => setDraft({ ...draft, start_time: event.target.value })} /></label><label><span>{translate("وقت النهاية")}</span><input type="time" required value={draft.end_time} onChange={(event) => setDraft({ ...draft, end_time: event.target.value })} /></label><p className="muted-text">{translate("الوردية الليلية تُحسب كاملة في تاريخ بدايتها، ويُحفظ تاريخ الخروج الحقيقي.")}</p>
      <label><span>{translate("السماح المبكر (دقيقة)")}</span><input type="number" min="0" max="240" value={draft.early_checkin_minutes} onChange={(event) => setDraft({ ...draft, early_checkin_minutes: Number(event.target.value) })} /></label><label><span>{translate("السماح المتأخر (دقيقة)")}</span><input type="number" min="0" max="360" value={draft.late_checkout_minutes} onChange={(event) => setDraft({ ...draft, late_checkout_minutes: Number(event.target.value) })} /></label><label><span>{translate("مدة الاستراحة (دقيقة)")}</span><input type="number" min="0" max="240" value={draft.break_minutes} onChange={(event) => setDraft({ ...draft, break_minutes: Number(event.target.value) })} /></label>
      <label><span>{i18n.language === "en" ? "Break window starts" : "بداية نافذة الاستراحة"}</span><input type="time"
        value={draft.break_window_start ?? ""} onChange={event => setDraft({ ...draft, break_window_start: event.target.value || null })} /></label>
      <label><span>{i18n.language === "en" ? "Break window ends" : "نهاية نافذة الاستراحة"}</span><input type="time"
        value={draft.break_window_end ?? ""} onChange={event => setDraft({ ...draft, break_window_end: event.target.value || null })} /></label>
      <label><span>{i18n.language === "en" ? "Attendance site" : "موقع تسجيل البصمة"}</span><select value={String(draft.geofence_enabled)} onChange={(event) => { const enabled = event.target.value === "true"; setChoosingLocation(false); setError(""); setDraft({ ...draft, geofence_enabled: enabled }); }}><option value="false">{i18n.language === "en" ? "Approved factory sites" : "مواقع المصنع المعتمدة"}</option><option value="true">{i18n.language === "en" ? "Site for this shift" : "موقع خاص بهذه الوردية"}</option></select></label>
      <label><span>{translate("نصف القطر بالمتر")}</span><input type="number" min="20" max="5000" disabled={!draft.geofence_enabled} value={draft.geofence_radius_meters} onChange={(event) => setDraft({ ...draft, geofence_radius_meters: Number(event.target.value) })} /></label>
      <div className="hr-site-picker">
        <div className="hr-site-summary">
          <MapPin size={16} aria-hidden="true" />
          <div>
            <strong>{draft.geofence_enabled
              ? (draft.geofence_center_lat !== null && draft.geofence_center_lng !== null
                ? (i18n.language === "en" ? "Selected shift site" : "تم تحديد موقع الوردية")
                : (i18n.language === "en" ? "No site selected yet" : "لم يتم تحديد موقع للوردية بعد"))
              : (i18n.language === "en" ? "Using approved factory sites" : "تستخدم الوردية مواقع المصنع المعتمدة")}</strong>
            {draft.geofence_enabled && draft.geofence_center_lat !== null && draft.geofence_center_lng !== null ? (
              <span dir="ltr">{Number(draft.geofence_center_lat).toFixed(6)}, {Number(draft.geofence_center_lng).toFixed(6)}</span>
            ) : (
              <small>{i18n.language === "en"
                ? "Pick a point on the map or use your current location."
                : "اختر الموقع من الخريطة أو استخدم موقعك الحالي."}</small>
            )}
          </div>
        </div>
        <div className="hr-site-actions">
          <button className="hr-location" type="button" disabled={choosingLocation || busy === "location" || busy === "shift"} onClick={useCurrentLocation}><LocateFixed size={16} />{busy === "location" ? translate("جارٍ تحديد الموقع…") : (i18n.language === "en" ? "Use my location" : "استخدام موقعي")}</button>
          <button className="hr-location" type="button" disabled={choosingLocation || busy === "location" || busy === "shift"}
            onClick={() => { setError(""); setChoosingLocation(true); }}><MapPin size={16} />
            {i18n.language === "en" ? "Choose on map" : "اختيار من الخريطة"}
          </button>
        </div>
      </div>
      {choosingLocation && <div style={{ gridColumn: "1 / -1" }}>
        <Suspense fallback={<p role="status">{i18n.language === "en" ? "Loading map…" : "جارٍ تحميل الخريطة…"}</p>}>
          <AttendanceSiteMap
            initial={draft.geofence_center_lat !== null && draft.geofence_center_lng !== null
              ? { latitude: Number(draft.geofence_center_lat), longitude: Number(draft.geofence_center_lng) } : undefined}
            english={i18n.language === "en"} onChoose={setShiftLocation} onCancel={() => setChoosingLocation(false)}
          />
        </Suspense>
      </div>}
    </div><footer><button className="hr-primary" disabled={choosingLocation || busy === "shift" || busy === "location"}>{busy === "shift" ? translate("جارٍ الحفظ…") : translate("حفظ الوردية")}</button><button type="button" disabled={busy === "shift"} onClick={closeShift}>{translate("إلغاء")}</button></footer></form></div>}
  </div>;
}
