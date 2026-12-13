import i18n, { intlLocale, localizedName, translate } from "../i18n";
import { hrApi as api } from "../lib/hr-api";
import { Check, ClipboardList, Clock3, Edit3, Eye, FileDown, FileSpreadsheet, MapPin, Plus, Power, Printer, Search, ShieldAlert, Trash2, UserRoundCheck, UsersRound, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "wouter";
import { useAccessibleDialog } from "../lib/use-accessible-dialog";

import HumanResourcesOperations, { type HrAttendanceDeepLink } from "./HumanResourcesOperations";
import SelfServiceAdmin from "./SelfServiceAdmin";
import PageHero from "../components/PageHero";
import "./human-resources.css";

const MonthlyPayroll = lazy(() => import("./MonthlyPayroll"));

type BreakMode = "paid_within_limit" | "unpaid_deducted" | "fixed_deducted";

type FactorySite = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
};

type FactoryPolicySummary = {
  scheduledAttendance: boolean;
  gpsAccuracyEnforced?: boolean;
  gpsAccuracyThresholdMeters: number;
  weeklyRestDay: string;
  dailyBasicHours: number;
  overtimeMultiplier: number;
  restDayOvertimeEnabled: boolean;
  maxDailyOvertimeHours: number;
  shiftOverridePriority: "shift_overrides_factory" | "factory_only";
};

type Shift = {
  id: string;
  name_ar: string;
  name_en: string | null;
  start_time: string;
  end_time: string;
  next_day_checkin_time: string;
  break_window_start?: string | null;
  break_window_end?: string | null;
  allowed_site_ids?: string[] | null;
  cutoff_time?: string | null;
  expected_checkout_time?: string | null;
  break_mode?: BreakMode;
  overtime_enabled?: boolean;
  overtime_max_minutes?: number | null;
  overtime_multiplier?: number | null;
  early_checkin_minutes: number;
  late_checkin_minutes?: number;
  late_checkout_minutes: number;
  break_minutes: number;
  geofence_enabled: boolean;
  geofence_center_lat: number | null;
  geofence_center_lng: number | null;
  geofence_radius_meters: number;
  is_active: boolean;
  assigned_users: number;
  created_at?: string;
  updated_at?: string;
};

type Employee = {
  id: number;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  section_id: string | null;
  section_name?: string | null;
  section_name_ar?: string | null;
  section_name_en?: string | null;
  assignment_id: number | null;
  shift_id: string | null;
  effective_date?: string | null;
  assigned_at: string | null;
};

type History = {
  id: number;
  user_id: number;
  shift_id: string;
  effective_date?: string | null;
  assigned_at: string;
  unassigned_at: string | null;
  assigned_by: number | null;
};

type HrData = {
  shifts: Shift[];
  users: Employee[];
  history: History[];
  factorySites: FactorySite[];
  factoryPolicy?: FactoryPolicySummary;
};

const normalizeHrData = (raw: Partial<HrData> | null | undefined): HrData => ({
  shifts: Array.isArray(raw?.shifts) ? raw.shifts : [],
  users: Array.isArray(raw?.users) ? raw.users : [],
  history: Array.isArray(raw?.history) ? raw.history : [],
  factorySites: Array.isArray(raw?.factorySites) ? raw.factorySites : [],
  factoryPolicy: raw?.factoryPolicy,
});

const riyadhToday = () => new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);

const emptyShift: Shift = {
  id: "",
  name_ar: "",
  name_en: "",
  start_time: "07:00",
  end_time: "15:00",
  next_day_checkin_time: "06:00",
  early_checkin_minutes: 60,
  late_checkin_minutes: 120,
  late_checkout_minutes: 240,
  break_minutes: 60,
  break_window_start: "09:00",
  break_window_end: "14:00",
  allowed_site_ids: null,
  cutoff_time: "19:00",
  expected_checkout_time: "15:00",
  break_mode: "paid_within_limit",
  overtime_enabled: true,
  overtime_max_minutes: 240,
  overtime_multiplier: null,
  geofence_enabled: false,
  geofence_center_lat: null,
  geofence_center_lng: null,
  geofence_radius_meters: 300,
  is_active: true,
  assigned_users: 0,
};

const employeeName = (employee: Employee) => localizedName(employee.display_name_ar, employee.display_name,
  employee.username || `${translate("مستخدم")} ${employee.id}`);
const shiftName = (shift: Shift) => localizedName(shift.name_ar, shift.name_en, shift.id);
const sectionName = (employee: Employee) => localizedName(employee.section_name_ar || employee.section_name, employee.section_name_en);
const timeStamp = (value: string | null) => value ? new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(value)) : translate("مستمرة");

export default function HumanResources({ canReviewRequests, canManageHr = true, canViewPayroll = false, canManagePayroll = false, canCorrectAttendance = false }: {
  canReviewRequests: boolean; canManageHr?: boolean; canViewPayroll?: boolean; canManagePayroll?: boolean; canCorrectAttendance?: boolean;
}) {
  const isEn = i18n.language === "en";
  const tx = (ar: string, en: string) => isEn ? en : ar;

  const [data, setData] = useState<HrData>({ shifts: [], users: [], history: [], factorySites: [] });
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkShift, setBulkShift] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(riyadhToday);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Shift | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<"shifts" | "audit" | "report" | "violations" | "requests" | "payroll">(() => {
    const requested = searchParams.get("tab");
    if (requested === "audit" && canManageHr) return "audit";
    if (requested === "requests" && canReviewRequests && canManageHr) return "requests";
    return canManageHr ? "shifts" : "payroll";
  });
  const [deepLinkTarget, setDeepLinkTarget] = useState<HrAttendanceDeepLink | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [payrollDirty, setPayrollDirty] = useState(false);

  const urlTab = searchParams.get("tab");
  const urlDate = searchParams.get("date");
  const urlUserId = searchParams.get("user_id");
  const urlCorrect = searchParams.get("correct");
  const urlRequestId = searchParams.get("request_id");

  useEffect(() => {
    if (!canManageHr) return;
    if (urlTab === "audit" && urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate) && urlUserId && /^[1-9]\d*$/.test(urlUserId)) {
      setTab("audit");
      setDeepLinkTarget({
        date: urlDate,
        userId: Number(urlUserId),
        autoCorrect: urlCorrect === "1",
        requestId: urlRequestId && /^[1-9]\d*$/.test(urlRequestId) ? Number(urlRequestId) : undefined,
        token: `${urlDate}:${urlUserId}:${urlCorrect || ""}:${urlRequestId || ""}`,
      });
    } else if (urlTab === "requests" && canReviewRequests) {
      setTab("requests");
    }
  }, [canManageHr, canReviewRequests, urlTab, urlDate, urlUserId, urlCorrect, urlRequestId]);

  const clearAttendanceDeepLink = useCallback(() => {
    setDeepLinkTarget(null);
    if (searchParams.has("correct") || searchParams.has("request_id")) {
      const next = new URLSearchParams(searchParams);
      next.delete("correct");
      next.delete("request_id");
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const openAttendanceDay = useCallback((date: string, userId: number, requestId?: number) => {
    if (!canManageHr) return;
    setTab("audit");
    setDeepLinkTarget({
      date,
      userId,
      autoCorrect: true,
      requestId,
      token: `${date}:${userId}:1:${requestId ?? ""}:${Date.now()}`,
    });
  }, [canManageHr]);

  const closeShift = () => {
    if (busy === "shift") return;
    setDraft(null);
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
    const update = () => { void load(); setRefreshToken(token => token + 1); };
    window.addEventListener("attendance:updated", update);
    return () => window.removeEventListener("attendance:updated", update);
  }, [load]);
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

  const openShiftEditor = (shift: Shift | null) => {
    setError("");
    if (shift) {
      setEditingId(shift.id);
      setDraft({ ...shift, break_mode: shift.break_mode ?? "paid_within_limit", overtime_enabled: shift.overtime_enabled ?? true });
    } else {
      setEditingId(null);
      setDraft({ ...emptyShift, id: `shift-${Date.now()}` });
    }
  };

  const saveShift = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    if (draft.start_time === draft.end_time) {
      setError(translate("وقت بداية الوردية ونهايتها لا يمكن أن يتساويا."));
      return;
    }
    setBusy("shift"); setError(""); setNotice("");
    try {
      const { assigned_users: _assignedUsers, created_at: _createdAt, updated_at: _updatedAt, next_day_checkin_time: _legacyBoundary, ...editable } = draft;
      const payload = {
        ...editable,
        name_en: draft.name_en || null,
        allowed_site_ids: null,
        cutoff_time: draft.cutoff_time || null,
        expected_checkout_time: draft.expected_checkout_time || null,
        break_mode: draft.break_mode ?? "paid_within_limit",
        overtime_enabled: draft.overtime_enabled ?? true,
        overtime_max_minutes: draft.overtime_max_minutes === null || draft.overtime_max_minutes === undefined || String(draft.overtime_max_minutes) === ""
          ? null : Number(draft.overtime_max_minutes),
        overtime_multiplier: draft.overtime_multiplier === null || draft.overtime_multiplier === undefined || String(draft.overtime_multiplier) === ""
          ? null : Number(draft.overtime_multiplier),
        geofence_enabled: false,
        geofence_center_lat: null,
        geofence_center_lng: null,
        geofence_radius_meters: 300,
        early_checkin_minutes: Number(draft.early_checkin_minutes),
        late_checkin_minutes: Number(draft.late_checkin_minutes ?? 120),
        late_checkout_minutes: Number(draft.late_checkout_minutes),
        break_minutes: Number(draft.break_minutes),
        break_window_start: draft.break_window_start || null,
        break_window_end: draft.break_window_end || null,
        is_active: draft.is_active,
      };
      await api(editingId ? `/shifts/${encodeURIComponent(editingId)}` : "/shifts", {
        method: editingId ? "PUT" : "POST",
        body: JSON.stringify(editingId ? (({ id: _id, ...rest }) => rest)(payload) : payload),
      });
      setDraft(null); setEditingId(null);
      setNotice(translate(editingId ? "تم تحديث الوردية." : "تم إنشاء الوردية."));
      await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const toggleShiftActive = async (shift: Shift) => {
    setBusy(`toggle-${shift.id}`); setError(""); setNotice("");
    try {
      await api(`/shifts/${encodeURIComponent(shift.id)}/active`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !shift.is_active }),
      });
      setNotice(shift.is_active
        ? tx("تم إيقاف الوردية.", "Shift deactivated.")
        : tx("تم تفعيل الوردية.", "Shift activated."));
      await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const removeShift = async (shift: Shift) => {
    if (!confirm(translate("حذف وردية {{name}}؟", { name: isEn ? shift.name_en || shift.name_ar : shift.name_ar }))) return;
    setBusy(`delete-${shift.id}`); setError(""); setNotice("");
    try { await api(`/shifts/${encodeURIComponent(shift.id)}`, { method: "DELETE" }); setNotice(translate("تم حذف الوردية.")); await load(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const assign = async (userIds: number[], shiftId: string | null) => {
    if (!userIds.length) return;
    setBusy("assign"); setError(""); setNotice("");
    try {
      const result = await api<{ changed: number; effective_date?: string }>("/assignments", {
        method: "POST",
        body: JSON.stringify({
          user_ids: userIds,
          shift_id: shiftId,
          ...(effectiveDate ? { effective_date: effectiveDate } : {}),
        }),
      });
      setNotice(tx(
        `تم تحديث ورديات ${result.changed} مستخدم اعتبارًا من ${result.effective_date || effectiveDate}.`,
        `Updated shifts for ${result.changed} user(s) effective ${result.effective_date || effectiveDate}.`,
      ));
      setSelected([]);
      await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const shiftSitesSummary = () => tx("مواقع المصنع المعتمدة (من إعدادات المصنع)", "Approved factory sites (from Factory Settings)");

  const breakModeLabel = (mode?: BreakMode) => {
    if (mode === "unpaid_deducted") return tx("استراحة غير مدفوعة (تُخصم فعليًا)", "Unpaid break (actual deducted)");
    if (mode === "fixed_deducted") return tx("خصم استراحة ثابتة عند اكتمال الدوام", "Fixed break deducted at full shift");
    return tx("استراحة مدفوعة ضمن الحد", "Paid within break limit");
  };
  const exportShifts = async (action: "preview" | "print" | "pdf") => {
    setBusy("shift-report"); setError("");
    const previewWindow = (action === "preview" ? window.open("about:blank", "_blank") : undefined) || undefined;
    if (action === "preview" && !previewWindow) { setBusy(""); setError(tx("اسمح بالنوافذ المنبثقة لفتح المعاينة.", "Allow pop-ups to open the preview.")); return; }
    try {
      const report = {
        language: isEn ? "en" as const : "ar" as const,
        title: tx("دليل الورديات", "Shift register"),
        month: riyadhToday(),
        filters: [tx("النطاق: جميع الورديات المعروضة، النشطة والمتوقفة", "Scope: all displayed shifts, active and inactive")],
        headers: [tx("الوردية", "Shift"), tx("الجدول", "Schedule"), tx("التكليف والمواقع", "Assignments & sites"), tx("الاستراحات والإضافي", "Breaks & overtime")],
        columnWidths: [24, 19, 25, 32],
        rows: data.shifts.map(shift => ({
          nameAr: shift.name_ar || shift.id, nameEn: shift.name_en || shift.id,
          section: shift.id, worked: "", days: 0, absent: 0, incomplete: 0, overtime: "",
          cells: [
            `${shift.id}\n${shift.is_active ? tx("نشطة", "Active") : tx("متوقفة", "Inactive")}\n${tx("المكلفون", "Assigned")}: ${shift.assigned_users}`,
            `${shift.start_time}–${shift.end_time}\n${tx("إغلاق الدورة", "Cutoff")}: ${shift.cutoff_time || "—"}\n${tx("الانصراف المتوقع", "Expected out")}: ${shift.expected_checkout_time || "—"}\n${tx("الحضور المبكر", "Early in")}: ${shift.early_checkin_minutes} ${tx("د", "m")} · ${tx("مهلة التأخير", "Late in")}: ${shift.late_checkin_minutes ?? 120} ${tx("د", "m")} · ${tx("الانصراف المتأخر", "Late out")}: ${shift.late_checkout_minutes} ${tx("د", "m")}`,
            `${shiftSitesSummary()}`,
            `${breakModeLabel(shift.break_mode)}\n${tx("الاستراحة", "Break")}: ${shift.break_minutes} ${tx("د", "m")} (${shift.break_window_start || "—"}–${shift.break_window_end || "—"})\n${shift.overtime_enabled === false ? tx("الإضافي: معطل", "Overtime: off") : `${tx("الإضافي حتى", "Overtime up to")} ${shift.overtime_max_minutes ?? 240} ${tx("د", "m")} · ${shift.overtime_multiplier ?? data.factoryPolicy?.overtimeMultiplier ?? 1.5}×`}`,
          ],
        })),
      };
      const module = await import("../lib/hr-monthly-report");
      if (action === "pdf") await module.downloadMonthlyPdf(report);
      else await module.printMonthlyReport(report, previewWindow, action === "print");
    } catch (cause) { previewWindow?.close(); setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  return <div className={`hr-page${tab === "payroll" ? " hr-page-payroll" : ""}`} dir={document.documentElement.dir}>
    <PageHero kicker={translate("الموارد البشرية · التشغيل")} title={translate("الموارد البشرية")} description="إدارة الورديات والحضور والتقارير والمخالفات من مركز واحد." onRefresh={() => { void load(); setRefreshToken((token) => token + 1); }} refreshing={loading || !!busy} />
    <div className="hr-tabs" role="tablist" aria-label={translate("الموارد البشرية")} onClickCapture={event => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (payrollDirty && button?.id !== `hr-tab-${tab}` &&
        !window.confirm(isEn ? "Discard unsaved payroll or salary changes?" : "تجاهل تغييرات الرواتب غير المحفوظة؟")) {
        event.preventDefault(); event.stopPropagation();
      }
    }}>
      {canManageHr && <>
      <button id="hr-tab-shifts" aria-controls="hr-panel-shifts" className={tab === "shifts" ? "active" : ""} role="tab" aria-selected={tab === "shifts"} onClick={() => setTab("shifts")}><Clock3 size={17} />{" "}{translate("إدارة الورديات")}</button>
      <button id="hr-tab-audit" aria-controls="hr-panel-audit" className={tab === "audit" ? "active" : ""} role="tab" aria-selected={tab === "audit"} onClick={() => setTab("audit")}><ClipboardList size={17} />{" "}{isEn ? "Daily attendance" : "سجل الحضور اليومي"}</button>
      <button id="hr-tab-report" aria-controls="hr-panel-report" className={tab === "report" ? "active" : ""} role="tab" aria-selected={tab === "report"} onClick={() => setTab("report")}><FileSpreadsheet size={17} />{" "}{isEn ? "Period summary" : "ملخص الفترة"}</button>
      <button id="hr-tab-violations" aria-controls="hr-panel-violations" className={tab === "violations" ? "active" : ""} role="tab" aria-selected={tab === "violations"} onClick={() => setTab("violations")}><ShieldAlert size={17} />{" "}{translate("مخالفات الموظفين")}</button>
      {canReviewRequests && <button id="hr-tab-requests" aria-controls="hr-panel-requests" className={tab === "requests" ? "active" : ""} role="tab" aria-selected={tab === "requests"} onClick={() => setTab("requests")}><ClipboardList size={17} />{" "}{translate("الطلبات الإدارية")}</button>}
      </>}
      {canViewPayroll && <button id="hr-tab-payroll" aria-controls="hr-panel-payroll" className={tab === "payroll" ? "active" : ""} role="tab" aria-selected={tab === "payroll"} onClick={() => setTab("payroll")}><FileSpreadsheet size={17} />{" "}{isEn ? "Monthly payroll" : "مسير الرواتب"}</button>}
    </div>
    {error && <div className="hr-alert error" role="alert">{error}</div>}{notice && <div className="hr-alert success" role="status"><Check size={16} />{notice}</div>}

    <div id={`hr-panel-${tab}`} role="tabpanel" aria-labelledby={`hr-tab-${tab}`}>
    {tab === "shifts" && <>
    <section className="hr-shift-section">
      <div className="hr-section-head">
        <div>
          <span>{translate("تعريفات التشغيل")}</span>
          <h3>{translate("الورديات الحالية")}</h3>
        </div>
        <div className="hr-export-actions">
          <button type="button" disabled={loading || !!busy} onClick={() => void exportShifts("preview")}><Eye size={16} /> {tx("معاينة", "Preview")}</button>
          <button type="button" disabled={loading || !!busy} onClick={() => void exportShifts("print")}><Printer size={16} /> {tx("طباعة", "Print")}</button>
          <button type="button" disabled={loading || !!busy} onClick={() => void exportShifts("pdf")}><FileDown size={16} /> PDF</button>
          <button className="hr-primary" type="button" onClick={() => openShiftEditor(null)}>
            <Plus size={17} />{" "}{translate("إضافة وردية")}
          </button>
        </div>
      </div>
      {data.factoryPolicy && <p className="muted-text" style={{ marginBottom: 12 }}>
        {tx(
          `المرجع المركزي من إدارة المصنع: ${data.factorySites.length} موقع معتمد · ${data.factoryPolicy.gpsAccuracyEnforced === false ? "دقة GPS غير مشروطة" : `دقة GPS ≤ ${data.factoryPolicy.gpsAccuracyThresholdMeters} م`} · معامل الإضافي ${data.factoryPolicy.overtimeMultiplier}x · الوضع: ${data.factoryPolicy.scheduledAttendance ? "ورديات مجدولة" : "جلسات يومية مفتوحة"}.`,
          `Factory Administration defaults: ${data.factorySites.length} approved site(s) · ${data.factoryPolicy.gpsAccuracyEnforced === false ? "GPS accuracy not enforced" : `GPS accuracy ≤ ${data.factoryPolicy.gpsAccuracyThresholdMeters} m`} · Overtime ${data.factoryPolicy.overtimeMultiplier}x · Mode: ${data.factoryPolicy.scheduledAttendance ? "Scheduled shifts" : "Open daily sessions"}.`,
        )}
      </p>}
      <div className="hr-shift-grid">{data.shifts.map((shift) => <article className={`hr-shift-card ${shift.is_active ? "" : "inactive"}`} key={shift.id}>
        <div className="hr-shift-top">
          <div className="hr-shift-clock"><Clock3 size={19} /></div>
          <div>
            <strong>{shiftName(shift)}</strong>
            <small>{isEn ? shift.id : shift.name_en || shift.id}{!shift.is_active ? ` · ${tx("متوقفة", "Inactive")}` : ""}</small>
          </div>
          <span>{shift.assigned_users}{" "}{translate("موظف")}</span>
        </div>
        <div className="hr-shift-time"><b>{shift.start_time}</b><i /><b>{shift.end_time}</b></div>
        <div className="hr-shift-meta">
          <span><MapPin size={13} />{shiftSitesSummary()}</span>
          {shift.cutoff_time && <span>{tx(`إغلاق الدورة: ${shift.cutoff_time}`, `Cutoff: ${shift.cutoff_time}`)}</span>}
          <span>{breakModeLabel(shift.break_mode)}</span>
          <span>{shift.overtime_enabled === false
            ? tx("الإضافي معطّل", "Overtime off")
            : tx(
              `إضافي حتى ${shift.overtime_max_minutes ?? (data.factoryPolicy?.maxDailyOvertimeHours ?? 4) * 60} د (${shift.overtime_multiplier ?? data.factoryPolicy?.overtimeMultiplier ?? 1.5}x)`,
              `OT up to ${shift.overtime_max_minutes ?? (data.factoryPolicy?.maxDailyOvertimeHours ?? 4) * 60}m (${shift.overtime_multiplier ?? data.factoryPolicy?.overtimeMultiplier ?? 1.5}x)`,
            )}</span>
        </div>
        <footer>
          <button type="button" onClick={() => openShiftEditor(shift)}><Edit3 size={15} />{" "}{translate("تعديل")}</button>
          <button type="button" disabled={busy === `toggle-${shift.id}`} onClick={() => void toggleShiftActive(shift)}>
            <Power size={15} />{" "}{shift.is_active ? tx("إيقاف", "Deactivate") : tx("تفعيل", "Activate")}
          </button>
          <button type="button" disabled={busy === `delete-${shift.id}`} onClick={() => void removeShift(shift)}><Trash2 size={15} />{" "}{translate("حذف")}</button>
        </footer>
      </article>)}{!loading && !data.shifts.length && <div className="hr-empty">{translate("لا توجد ورديات. أنشئ الوردية الأولى للبدء.")}</div>}</div>
    </section>

    <section className="hr-assignment-section">
      <div className="hr-section-head">
        <div><span>{translate("توزيع الفريق")}</span><h3>{translate("تكليف المستخدمين")}</h3></div>
        <div className="hr-search"><Search size={16} /><input aria-label={translate("بحث بالاسم أو المستخدم…")} placeholder={translate("بحث بالاسم أو المستخدم…")} value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      </div>
      <div className="hr-bulk">
        <div><UsersRound size={18} /><strong>{selected.length}</strong><span>{translate("محدد")}</span></div>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <span>{tx("تاريخ السريان", "Effective date")}</span>
          <input type="date" value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} />
        </label>
        <select aria-label={translate("اختر الوردية")} value={bulkShift} onChange={(event) => setBulkShift(event.target.value)}>
          <option value="">{translate("اختر الوردية")}</option>
          {data.shifts.filter((shift) => shift.is_active).map((shift) => <option key={shift.id} value={shift.id}>{shiftName(shift)}</option>)}
        </select>
        <button type="button" disabled={!selected.length || !bulkShift || busy === "assign"} onClick={() => void assign(selected, bulkShift)}><UserRoundCheck size={16} />{" "}{translate("تكليف المحددين")}</button>
        <button className="muted" type="button" disabled={!selected.length || busy === "assign"} onClick={() => void assign(selected, null)}><X size={16} />{" "}{translate("إلغاء التكليف")}</button>
      </div>
      <div className="hr-table-wrap"><table><thead><tr><th><input type="checkbox" aria-label={translate("تحديد الجميع")} checked={visibleUsers.length > 0 && visibleUsers.every((employee) => selected.includes(employee.id))} onChange={(event) => setSelected(event.target.checked ? Array.from(new Set([...selected, ...visibleUsers.map((employee) => employee.id)])) : selected.filter((id) => !visibleUsers.some((employee) => employee.id === id)))} /></th><th>{translate("المستخدم")}</th><th>{translate("القسم")}</th><th>{translate("الوردية الحالية")}</th><th>{tx("تاريخ السريان", "Effective date")}</th><th>{translate("تغيير فردي")}</th></tr></thead><tbody>{visibleUsers.map((employee) => <tr key={employee.id}><td><input type="checkbox" aria-label={employeeName(employee)} checked={selected.includes(employee.id)} onChange={(event) => setSelected(event.target.checked ? [...selected, employee.id] : selected.filter((id) => id !== employee.id))} /></td><td><strong>{employeeName(employee)}</strong><small>{employee.username || "—"}</small></td><td>{sectionName(employee)}</td><td><span className={`hr-shift-pill ${employee.shift_id ? "assigned" : "unassigned"}`}>{employee.shift_id ? (shiftById.has(employee.shift_id) ? shiftName(shiftById.get(employee.shift_id)!) : employee.shift_id) : translate("غير مكلف")}</span></td><td>{employee.effective_date || timeStamp(employee.assigned_at)}</td><td><select aria-label={`${translate("الوردية الحالية")}: ${employeeName(employee)}`} value={employee.shift_id || ""} disabled={busy === "assign"} onChange={(event) => void assign([employee.id], event.target.value || null)}><option value="">{translate("بدون وردية")}</option>{data.shifts.filter((shift) => shift.is_active).map((shift) => <option key={shift.id} value={shift.id}>{shiftName(shift)}</option>)}</select></td></tr>)}</tbody></table></div>
    </section>

    <section className="hr-history">
      <div className="hr-section-head"><div><span>{translate("سجل التكليفات")}</span><h3>{translate("آخر تغييرات الورديات")}</h3></div></div>
      <div className="hr-history-list">{data.history.slice(0, 20).map((entry) => {
        const employee = data.users.find((item) => item.id === entry.user_id);
        return <div key={entry.id}>
          <span className={entry.unassigned_at ? "closed" : "open"} />
          <strong>{employee ? employeeName(employee) : `مستخدم ${entry.user_id}`}</strong>
          <b>{shiftById.get(entry.shift_id)?.name_ar || entry.shift_id}</b>
          <small>{entry.effective_date ? `${tx("يسري من", "Effective")} ${entry.effective_date} · ` : ""}{timeStamp(entry.assigned_at)} ← {timeStamp(entry.unassigned_at)}</small>
        </div>;
      })}</div>
    </section>
    </>}

    {tab === "requests" && canReviewRequests && <SelfServiceAdmin mode="requests" refreshToken={refreshToken} onOpenAttendanceDay={openAttendanceDay} />}
    {tab === "payroll" && canViewPayroll && <Suspense fallback={<p role="status">{isEn ? "Loading payroll…" : "جارٍ تحميل المسير…"}</p>}><MonthlyPayroll canManage={canManagePayroll} refreshToken={refreshToken} onDirtyChange={setPayrollDirty} /></Suspense>}
    {canManageHr && tab !== "shifts" && tab !== "requests" && tab !== "payroll" && (
      <HumanResourcesOperations
        tab={tab}
        employees={data.users}
        shifts={data.shifts}
        factorySites={data.factorySites}
        refreshToken={refreshToken}
        canCorrectAttendance={canCorrectAttendance}
        deepLinkTarget={deepLinkTarget}
        onDeepLinkConsumed={clearAttendanceDeepLink}
      />
    )}
    </div>

    {draft && <div className="hr-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && closeShift()}>
      <form ref={shiftDialog} className="hr-modal" role="dialog" aria-modal="true" aria-labelledby="shift-dialog-title" tabIndex={-1} onSubmit={saveShift}>
        <header>
          <div><span>SHIFT DEFINITION</span><h3 id="shift-dialog-title">{editingId ? translate("تعديل الوردية") : translate("إضافة وردية")}</h3></div>
          <button type="button" disabled={busy === "shift"} onClick={closeShift} aria-label={translate("إغلاق")}><X /></button>
        </header>
        <div className="hr-form-grid">
          {error && <div className="hr-alert error" role="alert">{error}</div>}
          {!editingId && <label><span>{translate("رمز الوردية")}</span><input required value={draft.id} onChange={(event) => setDraft({ ...draft, id: event.target.value })} /></label>}
          <label><span>{translate("اسم الوردية بالعربية")}</span><input id="shift-name-ar" required value={draft.name_ar} onChange={(event) => setDraft({ ...draft, name_ar: event.target.value })} /></label>
          <label><span>{translate("الاسم بالإنجليزية")}</span><input id="shift-name-en" value={draft.name_en || ""} onChange={(event) => setDraft({ ...draft, name_en: event.target.value })} /></label>
          <label><span>{translate("وقت البداية")}</span><input type="time" required value={draft.start_time} onChange={(event) => setDraft({ ...draft, start_time: event.target.value })} /></label>
          <label><span>{translate("وقت النهاية")}</span><input type="time" required value={draft.end_time} onChange={(event) => setDraft({ ...draft, end_time: event.target.value })} /></label>
          <label><span>{tx("وقت الانصراف المتوقع", "Expected checkout")}</span><input type="time" value={draft.expected_checkout_time ?? ""} onChange={(event) => setDraft({ ...draft, expected_checkout_time: event.target.value || null })} /></label>
          <label><span>{tx("وقت إغلاق الدورة (Cutoff)", "Attendance cutoff time")}</span><input type="time" value={draft.cutoff_time ?? ""} onChange={(event) => setDraft({ ...draft, cutoff_time: event.target.value || null })} /></label>
          <p className="muted-text">{translate("الوردية الليلية تُحسب كاملة في تاريخ بدايتها، ويُحفظ تاريخ الخروج الحقيقي.")}</p>

          <label><span>{translate("السماح المبكر (دقيقة)")}</span><input type="number" min="0" max="240" value={draft.early_checkin_minutes} onChange={(event) => setDraft({ ...draft, early_checkin_minutes: Number(event.target.value) })} /></label>
          <label><span>{tx("مهلة تأخير الحضور (دقيقة)", "Late check-in allowance (minutes)")}</span><input type="number" min="0" max="720" value={draft.late_checkin_minutes ?? 120} onChange={(event) => setDraft({ ...draft, late_checkin_minutes: Number(event.target.value) })} /></label>
          <label><span>{tx("السماح المتأخر للانصراف (دقيقة)", "Late checkout allowance (minutes)")}</span><input type="number" min="0" max="720" value={draft.late_checkout_minutes} onChange={(event) => setDraft({ ...draft, late_checkout_minutes: Number(event.target.value) })} /></label>
          <label><span>{translate("مدة الاستراحة (دقيقة)")}</span><input type="number" min="0" max="240" value={draft.break_minutes} onChange={(event) => setDraft({ ...draft, break_minutes: Number(event.target.value) })} /></label>
          <label><span>{tx("طريقة احتساب الاستراحة", "Break calculation mode")}</span>
            <select value={draft.break_mode ?? "paid_within_limit"} onChange={(event) => setDraft({ ...draft, break_mode: event.target.value as BreakMode })}>
              <option value="paid_within_limit">{tx("مدفوعة ضمن الحد المسموح", "Paid within break limit")}</option>
              <option value="unpaid_deducted">{tx("غير مدفوعة (تُخصم المدة الفعلية)", "Unpaid (deduct actual break)")}</option>
              <option value="fixed_deducted">{tx("خصم استراحة ثابتة عند اكتمال الدوام", "Fixed break deducted at full shift")}</option>
            </select>
          </label>
          <label><span>{tx("بداية نافذة الاستراحة", "Break window starts")}</span><input type="time" value={draft.break_window_start ?? ""} onChange={event => setDraft({ ...draft, break_window_start: event.target.value || null })} /></label>
          <label><span>{tx("نهاية نافذة الاستراحة", "Break window ends")}</span><input type="time" value={draft.break_window_end ?? ""} onChange={event => setDraft({ ...draft, break_window_end: event.target.value || null })} /></label>

          <label><span>{tx("احتساب الإضافي للوردية", "Overtime enabled")}</span>
            <select value={String(draft.overtime_enabled ?? true)} onChange={(event) => setDraft({ ...draft, overtime_enabled: event.target.value === "true" })}>
              <option value="true">{tx("مفعّل عند تجاوز الدوام الفعلي", "Enabled for actual extra hours")}</option>
              <option value="false">{tx("معطّل لهذه الوردية", "Disabled for this shift")}</option>
            </select>
          </label>
          <label><span>{tx("الحد الأقصى للإضافي (دقيقة)", "Max overtime (minutes)")}</span>
            <input type="number" min="0" max="720" disabled={draft.overtime_enabled === false} value={draft.overtime_max_minutes ?? ""} onChange={(event) => setDraft({ ...draft, overtime_max_minutes: event.target.value === "" ? null : Number(event.target.value) })} />
          </label>
          <label><span>{tx("معامل الإضافي (اتركه فارغًا لافتراضي المصنع)", "Overtime multiplier (blank = factory default)")}</span>
            <input type="number" step="0.25" min="1" max="3" disabled={draft.overtime_enabled === false} placeholder={String(data.factoryPolicy?.overtimeMultiplier ?? 1.5)} value={draft.overtime_multiplier ?? ""} onChange={(event) => setDraft({ ...draft, overtime_multiplier: event.target.value === "" ? null : Number(event.target.value) })} />
          </label>
          <label><span>{tx("حالة الوردية", "Shift status")}</span>
            <select value={String(draft.is_active)} onChange={(event) => setDraft({ ...draft, is_active: event.target.value === "true" })}>
              <option value="true">{tx("نشطة", "Active")}</option>
              <option value="false">{tx("متوقفة", "Inactive")}</option>
            </select>
          </label>

          <div className="hr-site-picker" style={{ gridColumn: "1 / -1" }}>
            <p className="muted-text" style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <MapPin size={15} aria-hidden="true" />
              <span>{tx(
                "مواقع الحضور تُحدد مركزيًا من إدارة المصنع (إعدادات المصنع) وتنطبق على جميع الورديات.",
                "Attendance locations are managed centrally in Factory Settings and apply to all shifts.",
              )}</span>
            </p>
          </div>
        </div>
        <footer>
          <button className="hr-primary" disabled={busy === "shift"}>{busy === "shift" ? translate("جارٍ الحفظ…") : translate("حفظ الوردية")}</button>
          <button type="button" disabled={busy === "shift"} onClick={closeShift}>{translate("إلغاء")}</button>
        </footer>
      </form>
    </div>}
  </div>;
}
