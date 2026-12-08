import { AlertTriangle, CalendarDays, Check, Download, FileDown, LocateFixed, MapPin, Printer, Search, ShieldAlert, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SitePoint } from "./admin/AttendanceSiteMap";

const AttendanceSiteMap = lazy(() => import("./admin/AttendanceSiteMap"));

import i18n, { intlLocale, translate } from "../i18n";
import { analyticsFailure, trackEvent } from "../lib/analytics";
import { hrApi } from "../lib/hr-api";
import { buildAuditCalendar, calendarCorrectionGroup, isDatedAuditLeave, type AuditApprovedLeave } from "../lib/hr-audit-calendar";
import { groupAttendanceEvents, type AttendanceAction, type AttendanceAuditGroup } from "../lib/hr-audit-grouping";
import { auditConflictingDays, auditSessionState, auditWorkMinutes } from "../lib/hr-audit-hours";
import { buildBulkCorrections } from "../lib/hr-bulk-correction";
import { resolveCorrectionTimes, type CorrectionAction } from "../lib/hr-correction-time";
import { riyadhDateTimeInput, riyadhDateTimeToIso } from "../lib/riyadh-time";

import AttendanceWorkbook from "./AttendanceWorkbook";

import type { MonthlyReport } from "../lib/hr-monthly-report";
import "./hr-audit.css";

export type HrEmployee = {
  id: number;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  section_id: string | null;
  section_name?: string | null;
};
type AttendancePolicy = {
  scheduledAttendance?: boolean;
  maxSessionMinutes: number;
  basicWindowMinutes: number;
  basicBreakMinutes: number;
  geofenceEnabled: boolean;
  centerLat: number | null;
  centerLng: number | null;
  radiusMeters: number | null;
  configured: boolean;
};
type AttendanceException = {
  id: number;
  user_id: number;
  accounting_date: string;
  reason: string;
  created_by: number;
  created_at: string;
};

type OperationsTab = "audit" | "report" | "violations";
type AttendanceEvent = HrEmployee & {
  id: number;
  user_id: number;
  session_id: number | null;
  shift_date: string | null;
  shift_id?: string | null;
  shift_name_ar?: string | null;
  shift_name_en?: string | null;
  expected_minutes?: number | null;
  action: AttendanceAction;
  occurred_at: string;
  source: "employee" | "manual";
  created_by: number | null;
  updated_by: number | null;
  updated_at: string;
  policy_snapshot?: { maxSessionMinutes: number; basicWindowMinutes: number; basicBreakMinutes: number; checkoutStartAt?: string } | null;
  session_status?: "open" | "completed" | "missing_checkout" | "invalid" | null;
};
type AuditGroup = AttendanceAuditGroup<AttendanceEvent, HrEmployee & Partial<Pick<AttendanceEvent, "shift_id" | "shift_name_ar" | "shift_name_en">>>;
type SummaryRow = HrEmployee & {
  workedMinutes: number;
  daysWorked: number;
  absentDays: number;
  overtimeMinutes: number;
  incompleteDays: number;
};
type Violation = HrEmployee & {
  id: number;
  user_id: number;
  title: string;
  details: string;
  created_at: string;
  acknowledged_at: string | null;
};
type Filters = { section: string; user: string };
type EventDraft = { id?: number; user_id: string; action: AttendanceAction; occurred_at: string };
type ViolationDraft = { user_id: string; title: string; details: string };
type CorrectionEventDraft = { id?: number; action: AttendanceAction; occurred_at: string };
type AttendanceCorrection = {
  group: AuditGroup;
  bulkGroups?: AuditGroup[];
  checkIn: CorrectionEventDraft;
  breakStart: CorrectionEventDraft;
  breakEnd: CorrectionEventDraft;
  checkOut: CorrectionEventDraft;
  duplicateActions: AttendanceAction[];
};

const rawActionLabels: Record<AttendanceAction, string> = {
  check_in: "تسجيل حضور",
  break_start: "بدء استراحة",
  break_end: "إنهاء استراحة",
  check_out: "تسجيل انصراف",
};
const actionLabels: Record<AttendanceAction, string> = new Proxy(rawActionLabels, {
  get(target, property) {
    if (typeof property !== "string") return undefined;
    const value = target[property as AttendanceAction];
    return value ? translate(value) : value;
  },
});

const employeeName = (employee: HrEmployee) => (i18n.language === "en" ? employee.display_name || employee.display_name_ar : employee.display_name_ar || employee.display_name) || employee.username || `${translate("مستخدم")} ${employee.id}`;
const reportArabicName = (employee: HrEmployee) => employee.display_name_ar || "—";
const reportEnglishName = (employee: HrEmployee) => employee.display_name || "—";
const sectionName = (employee: HrEmployee) => employee.section_name || "—";
const riyadhToday = () => new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
const riyadhMonth = () => riyadhToday().slice(0, 7);
const riyadhDate = (value: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
const riyadhTime = (value: string) => new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Riyadh" }).format(new Date(value));
const auditTime = (value: string | undefined, accountingDate: string) => {
  if (!value) return "—";
  const time = riyadhTime(value);
  const actualDate = riyadhDate(value);
  return actualDate === accountingDate ? time : `${time} · ${actualDate}`;
};
const formatDateTime = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
}).format(new Date(value));
const formatMinutes = (minutes: number) => i18n.language === "en"
  ? `${Math.floor(minutes / 60).toLocaleString(intlLocale())} h ${String(minutes % 60).padStart(2, "0")} min`
  : `${Math.floor(minutes / 60).toLocaleString(intlLocale())} س ${String(minutes % 60).padStart(2, "0")} د`;
const formatAuditMinutes = (minutes: number | null) => minutes === null
  ? "—" : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const query = (values: Record<string, string>) => new URLSearchParams(Object.entries(values).filter(([, value]) => value)).toString();
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]!);
const auditTranslate = (source: string, english: string, values?: Record<string, unknown>) => translate(i18n.language === "en" ? english : source, values);
const correctionEvent = (entry: AttendanceEvent | undefined, action: AttendanceAction): CorrectionEventDraft => ({
  ...(entry ? { id: entry.id } : {}),
  action,
  occurred_at: entry ? riyadhDateTimeInput(new Date(entry.occurred_at)).slice(11, 16) : "",
});
const correctionFromGroup = (group: AuditGroup): AttendanceCorrection => {
  const byAction = (action: AttendanceAction) => group.events.filter((entry) => entry.action === action);
  const checkIns = byAction("check_in");
  const starts = byAction("break_start");
  const ends = byAction("break_end");
  const checkOuts = byAction("check_out");
  return {
    group,
    checkIn: correctionEvent(checkIns[0], "check_in"),
    breakStart: correctionEvent(starts[0], "break_start"),
    breakEnd: correctionEvent(ends[0], "break_end"),
    checkOut: correctionEvent(checkOuts[0], "check_out"),
    duplicateActions: (["check_in", "break_start", "break_end", "check_out"] as AttendanceAction[]).filter((action) => byAction(action).length > 1),
  };
};

const correctionHourOptions = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
const correctionMinuteOptions = Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, "0"));
const isCompleteCorrectionTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const correctionTimeParts = (value: string) => ({
  hour: value.match(/^(\d{2}):/)?.[1] ?? "",
  minute: value.match(/:(\d{2})$/)?.[1] ?? (value ? "" : "00"),
});

function printDocument(title: string, body: string) {
  const popup = window.open("", "_blank", "width=1100,height=800");
  if (!popup) throw new Error(translate("اسمح بالنوافذ المنبثقة لإتمام الطباعة"));
  popup.document.write(`<!doctype html><html dir="${document.documentElement.dir}" lang="${document.documentElement.lang}"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:Tahoma,Arial,sans-serif;color:#183033;padding:28px}h1{font-size:22px;border-bottom:3px solid #08756e;padding-bottom:12px}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{border:1px solid #cfded9;padding:9px;text-align:center}th{background:#e7f3ef}small{color:#647774}.signature{margin-top:60px;display:flex;justify-content:space-between}</style></head><body><h1>${title}</h1>${body}</body></html>`);
  popup.document.close();
  popup.focus();
  window.setTimeout(() => popup.print(), 250);
}

export default function HumanResourcesOperations({ tab, employees, refreshToken = 0 }: { tab: OperationsTab; employees: HrEmployee[]; refreshToken?: number }) {
  const [filters, setFilters] = useState<Filters>({ section: "", user: "" });
  const [month, setMonth] = useState(riyadhMonth);
  const [auditDate, setAuditDate] = useState(() => new Date(Date.now() + 10_800_000).toISOString().slice(0, 10));
  const [wholeMonth, setWholeMonth] = useState(false);
  const [dailyAbsences, setDailyAbsences] = useState<number[]>([]);
  const [historyRange, setHistoryRange] = useState({ from: "", to: "" });
  const [events, setEvents] = useState<AttendanceEvent[]>([]);
  const [calendarLeaves, setCalendarLeaves] = useState<AuditApprovedLeave[] | null>(null);
  const [correction, setCorrection] = useState<AttendanceCorrection | null>(null);
  const correctionWasOpen = useRef(false);
  useEffect(() => {
    if (correction && !correctionWasOpen.current) {
      trackEvent("attendance_correction", { stage: "opened", mode: correction.bulkGroups ? "bulk" : "single", record_count: correction.bulkGroups?.length ?? 1 });
    }
    correctionWasOpen.current = Boolean(correction);
  }, [correction]);
  const [selectedAuditKeys, setSelectedAuditKeys] = useState<string[]>([]);
  const [bulkConfirmed, setBulkConfirmed] = useState(false);
  const [summary, setSummary] = useState<SummaryRow[]>([]);
  const [violations, setViolations] = useState<Violation[]>([]);
  const [attendancePolicy, setAttendancePolicy] = useState<AttendancePolicy | null>(null);
  const [policyChoosingMap, setPolicyChoosingMap] = useState(false);
  const [policyLocating, setPolicyLocating] = useState(false);
  const policyGeoRequest = useRef(0);
  useEffect(() => () => { policyGeoRequest.current++; }, []);

  const setPolicyLocation = (point: SitePoint) => {
    setAttendancePolicy((current) => current ? {
      ...current,
      geofenceEnabled: true,
      centerLat: Number(point.latitude.toFixed(6)),
      centerLng: Number(point.longitude.toFixed(6)),
    } : null);
    setPolicyChoosingMap(false);
    setError("");
  };

  const usePolicyCurrentLocation = () => {
    if (!attendancePolicy || policyLocating) return;
    if (!navigator.geolocation) {
      setError(auditTranslate("المتصفح لا يدعم تحديد موقع الجهاز. اختر موقع المصنع من الخريطة.", "This browser does not provide device location. Choose the site on the map."));
      setPolicyChoosingMap(true);
      return;
    }
    setPolicyLocating(true); setError("");
    const request = ++policyGeoRequest.current;
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (policyGeoRequest.current !== request) return;
        setPolicyLocation(coords);
        setPolicyLocating(false);
      },
      (failure) => {
        if (policyGeoRequest.current !== request) return;
        const inEmbeddedFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();
        setError(failure.code === 1
          ? (inEmbeddedFrame
            ? auditTranslate("نافذة المعاينة تمنع الوصول إلى موقع الجهاز. افتح التطبيق في تبويب مستقل لاستخدام موقعك الحالي، أو اختر الموقع من الخريطة أدناه.", "The embedded preview blocks device location. Open the app in a separate tab to use your current location, or choose the site on the map below.")
            : auditTranslate("لم يسمح المتصفح بالوصول إلى موقع الجهاز. اختر الموقع من الخريطة.", "Location permission was denied. Choose the site on the map."))
          : auditTranslate("تعذّر تحديد موقعك الحالي. اختر الموقع من الخريطة.", "Could not determine your location. Choose the site on the map."));
        setPolicyChoosingMap(true);
        setPolicyLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);
  const [policyLoadError, setPolicyLoadError] = useState("");
  const [attendanceExceptions, setAttendanceExceptions] = useState<AttendanceException[]>([]);
  const [exceptionsLoading, setExceptionsLoading] = useState(false);
  const [exceptionError, setExceptionError] = useState("");
  const [exceptionDraft, setExceptionDraft] = useState({ user_id: "", accounting_date: `${month}-01`, reason: "" });
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
  const [violationDraft, setViolationDraft] = useState<ViolationDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadSequence = useRef(0);

  const sections = useMemo(() => Array.from(new Map(employees.filter((employee) => employee.section_id).map((employee) => [employee.section_id!, sectionName(employee)])).entries()), [employees]);
  const filteredEmployees = useMemo(() => employees.filter((employee) => !filters.section || employee.section_id === filters.section), [employees, filters.section]);
  const auditGroups = useMemo(() => groupAttendanceEvents(events), [events]);
  const conflictingDays = useMemo(() => auditConflictingDays(auditGroups), [auditGroups]);
  const calendarEmployees = useMemo(() => filteredEmployees.filter((employee) => !filters.user || String(employee.id) === filters.user), [filteredEmployees, filters.user]);
  const auditCalendarRows = useMemo(() => calendarLeaves == null ? [] : buildAuditCalendar(
    month, calendarEmployees, auditGroups, calendarLeaves,
  ).filter(row => wholeMonth || row.shift_date === auditDate),
  [month, calendarEmployees, auditGroups, calendarLeaves, wholeMonth, auditDate]);
  const hasUndatedLeave = calendarLeaves?.some((leave) => !isDatedAuditLeave(leave)
    && auditCalendarRows.some((row) => row.user_id === leave.user_id));
  const correctionGroups = useMemo(() => auditCalendarRows.map(calendarCorrectionGroup), [auditCalendarRows]);
  const selectedAuditGroups = correctionGroups.filter((group) => selectedAuditKeys.includes(group.key));
  const selectableAuditGroups = correctionGroups.filter((group) => !correctionFromGroup(group).duplicateActions.length);
  const allSelected = selectableAuditGroups.length > 0 && selectableAuditGroups.slice(0, 100).every((group) => selectedAuditKeys.includes(group.key));
  const correctionRows = correction ? [correction.checkIn, correction.breakStart, correction.breakEnd, correction.checkOut] : [];
  const monthFirstDate = `${month}-01`;
  const monthLastDate = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const visibleExceptions = attendanceExceptions.filter((entry) =>
    (!filters.section || employees.find((employee) => employee.id === entry.user_id)?.section_id === filters.section) &&
    (!filters.user || String(entry.user_id) === filters.user)
  );

  const loadExceptions = useCallback(async () => {
    if (tab !== "audit" && tab !== "report") return;
    setExceptionsLoading(true);
    setExceptionError("");
    try {
      const data = await hrApi<AttendanceException[]>(`/attendance-exceptions?${query({ month })}`);
      setAttendanceExceptions(data);
    } catch (cause) {
      setExceptionError((cause as Error).message);
    } finally {
      setExceptionsLoading(false);
    }
  }, [month, tab]);

  useEffect(() => { void loadExceptions(); }, [loadExceptions, refreshToken]);
  useEffect(() => {
    setExceptionDraft((current) => current.accounting_date.startsWith(`${month}-`)
      ? current
      : { ...current, accounting_date: `${month}-01` });
  }, [month]);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true); setError("");
    setSelectedAuditKeys([]);
    setCalendarLeaves(null);
    setDailyAbsences([]);
    try {
      const common = { section_id: filters.section, user_id: filters.user };
      if (tab === "audit") {
        setPolicyLoading(true);
        const [audit, calendar, policyResult, daily] = await Promise.all([
          hrApi<AttendanceEvent[]>(`/attendance-events?${query({ ...common, month })}`),
          hrApi<{ leaves: AuditApprovedLeave[] }>(`/attendance-calendar?${query({ ...common, month })}`),
          hrApi<AttendancePolicy | { policy: AttendancePolicy }>("/attendance-policy").then(
            (policy) => ({ policy, error: "" }),
            (cause) => ({ policy: null, error: (cause as Error).message }),
          ),
          !wholeMonth && auditDate.startsWith(month)
            ? hrApi<{ rows: SummaryRow[] }>(`/attendance-summary?${query({ ...common, month, from: auditDate, to: auditDate })}`)
            : null,
        ]);
        if (sequence !== loadSequence.current) return;
        setEvents(audit);
        setCalendarLeaves(calendar.leaves);
        setDailyAbsences(daily?.rows?.filter(row => row.absentDays > 0).map(row => row.id) ?? []);
        const policy = policyResult.policy && "policy" in policyResult.policy ? policyResult.policy.policy : policyResult.policy;
        setAttendancePolicy(policy);
        setPolicyLoadError(policyResult.error);
      }
      if (tab === "report") {
        const data = await hrApi<{ rows: SummaryRow[] }>(`/attendance-summary?${query({ ...common, month, ...(historyRange.from && historyRange.to ? historyRange : {}) })}`);
        if (sequence === loadSequence.current) setSummary(data.rows);
      }
      if (tab === "violations") {
        const data = await hrApi<Violation[]>(`/violations?${query(common)}`);
        if (sequence === loadSequence.current) setViolations(data);
      }
    } catch (cause) { if (sequence === loadSequence.current) setError((cause as Error).message); }
    finally { if (sequence === loadSequence.current) { setLoading(false); setPolicyLoading(false); } }
  }, [filters.section, filters.user, month, tab, historyRange, auditDate, wholeMonth]);

  useEffect(() => { void load(); }, [load, refreshToken]);
  useEffect(() => {
    if (filters.user && !filteredEmployees.some((employee) => String(employee.id) === filters.user)) setFilters((current) => ({ ...current, user: "" }));
  }, [filteredEmployees, filters.user]);

  const saveEvent = async (event: FormEvent) => {
    event.preventDefault();
    if (!eventDraft) return;
    setBusy("event"); setError(""); setNotice("");
    try {
      await hrApi(eventDraft.id ? `/attendance-events/${eventDraft.id}` : "/attendance-events", {
        method: eventDraft.id ? "PUT" : "POST",
        body: JSON.stringify({ user_id: Number(eventDraft.user_id), action: eventDraft.action, occurred_at: riyadhDateTimeToIso(eventDraft.occurred_at) }),
      });
      setEventDraft(null); setNotice(eventDraft.id ? "تم تعديل سجل الحضور." : "تمت إضافة سجل الحضور اليدوي."); await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const saveAttendancePolicy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!attendancePolicy) return;
    if (attendancePolicy.geofenceEnabled && (
      attendancePolicy.centerLat === null || attendancePolicy.centerLng === null ||
      attendancePolicy.radiusMeters === null || !Number.isFinite(attendancePolicy.centerLat) ||
      !Number.isFinite(attendancePolicy.centerLng) || !Number.isFinite(attendancePolicy.radiusMeters) ||
      attendancePolicy.centerLat < -90 || attendancePolicy.centerLat > 90 ||
      attendancePolicy.centerLng < -180 || attendancePolicy.centerLng > 180 ||
      attendancePolicy.radiusMeters <= 0
    )) {
      setError(auditTranslate("أدخل إحداثيات صحيحة ونطاقًا أكبر من صفر لتفعيل التحقق الجغرافي.", "Enter valid coordinates and a radius greater than zero to enable geofencing."));
      return;
    }
    const payload = {
      maxSessionMinutes: Number(attendancePolicy.maxSessionMinutes),
      basicWindowMinutes: Number(attendancePolicy.basicWindowMinutes),
      basicBreakMinutes: Number(attendancePolicy.basicBreakMinutes),
      geofenceEnabled: Boolean(attendancePolicy.geofenceEnabled),
      centerLat: attendancePolicy.centerLat,
      centerLng: attendancePolicy.centerLng,
      radiusMeters: attendancePolicy.radiusMeters,
    };
    setPolicySaving(true); setError(""); setNotice("");
    try {
      const saved = await hrApi<AttendancePolicy | { policy: AttendancePolicy }>("/attendance-policy", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      const normalized = "policy" in saved ? saved.policy : saved;
      setAttendancePolicy(normalized);
      setNotice(auditTranslate("تم حفظ سياسة جلسات الحضور والموقع.", "Attendance session and location policy saved."));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setPolicySaving(false);
    }
  };

  const saveAttendanceException = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!exceptionDraft.user_id || !exceptionDraft.reason.trim()) return;
    setBusy("attendance-exception"); setError(""); setNotice("");
    try {
      await hrApi("/attendance-exceptions", {
        method: "POST",
        body: JSON.stringify({
          user_id: Number(exceptionDraft.user_id),
          accounting_date: exceptionDraft.accounting_date,
          reason: exceptionDraft.reason.trim(),
        }),
      });
      setExceptionDraft((current) => ({ ...current, reason: "" }));
      await Promise.all([loadExceptions(), load()]);
      setNotice(auditTranslate("تم استثناء اليوم من تقييم الغياب دون إنشاء ساعات عمل.", "The date is exempt from absence assessment; no work hours were created."));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  };

  const deleteAttendanceException = async (entry: AttendanceException) => {
    const confirmed = window.confirm(auditTranslate(
      "هل تريد حذف استثناء الغياب لهذا الموظف وهذا التاريخ؟",
      "Remove this employee’s absence exception for this date?",
    ));
    if (!confirmed) return;
    setBusy(`attendance-exception-${entry.id}`); setError(""); setNotice("");
    try {
      await hrApi(`/attendance-exceptions/${entry.id}`, { method: "DELETE" });
      await Promise.all([loadExceptions(), load()]);
      setNotice(auditTranslate("تم حذف الاستثناء وإعادة تحميل بيانات الحضور.", "Exception removed and attendance data reloaded."));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  };

  const correctAttendance = async (event: FormEvent) => {
    event.preventDefault();
    if (!correction) return;
    const started = performance.now();
    const context = { mode: correction.bulkGroups ? "bulk" as const : "single" as const, record_count: correction.bulkGroups?.length ?? 1 };
    trackEvent("attendance_correction", { stage: "started", ...context });
    const invalid = () => trackEvent("attendance_correction", { stage: "result", ...context, outcome: "rejected", error_category: "validation", duration_ms: performance.now() - started });
    if (correction.duplicateActions.length) { invalid(); return; }
    if (correction.bulkGroups && (!bulkConfirmed || correctionRows.some((entry) => !isCompleteCorrectionTime(entry.occurred_at)))) { invalid(); return; }
    if (correctionRows.some((entry) => entry.occurred_at && !isCompleteCorrectionTime(entry.occurred_at))) {
      invalid();
      setError(auditTranslate("أكمل اختيار الساعة والدقيقة لكل وقت تم تغييره.", "Choose both an hour and minute for every time you edit."));
      return;
    }
    if (Boolean(correction.breakStart.occurred_at) !== Boolean(correction.breakEnd.occurred_at)) {
      invalid();
      setError(auditTranslate("يجب إدخال وقتي بدء الاستراحة وانتهائها معًا، أو تركهما فارغين.", "Enter both break times, or leave both blank."));
      return;
    }
    if (!correction.checkIn.occurred_at || !correction.checkOut.occurred_at) {
      invalid();
      setError(auditTranslate("وقت الحضور ووقت الانصراف مطلوبان.", "Check-in and check-out times are required."));
      return;
    }
    setBusy("correction"); setError(""); setNotice("");
    try {
      if (correction.bulkGroups) {
        const times = Object.fromEntries(correctionRows.map((entry) => [entry.action, entry.occurred_at])) as Record<CorrectionAction, string>;
        const corrections = buildBulkCorrections(correction.bulkGroups, times);
        await hrApi("/attendance-corrections/bulk", { method: "POST", body: JSON.stringify({ corrections }) });
        trackEvent("attendance_correction", { stage: "result", ...context, outcome: "succeeded", duration_ms: performance.now() - started });
        setCorrection(null); setSelectedAuditKeys([]);
        await load();
        setNotice(auditTranslate("تم تصحيح {{count}} سجلًا.", "Corrected {{count}} records.", { count: corrections.length }));
        return;
      }
      const group = correction.group;
      const resolved = resolveCorrectionTimes(
        correctionRows.map((entry) => ({ id: entry.id, action: entry.action as CorrectionAction, time: entry.occurred_at })),
        group.shift_date,
        group.events,
      );
      const eventsPayload = correctionRows.filter((entry) => entry.occurred_at).map((entry) => ({
        ...(entry.id ? { id: entry.id } : {}),
        action: entry.action,
        occurred_at: resolved[entry.action as CorrectionAction]!,
      }));
      await hrApi("/attendance-corrections", {
        method: "POST",
        body: JSON.stringify({
          session_id: group.events[0]?.session_id ?? null,
          user_id: group.user_id,
          shift_date: group.shift_date,
          expected_events: group.events.map(({ id, updated_at }) => ({ id, updated_at })),
          events: eventsPayload,
        }),
      });
      trackEvent("attendance_correction", { stage: "result", ...context, outcome: "succeeded", duration_ms: performance.now() - started });
      setCorrection(null);
      setNotice(translate("تم حفظ تصحيح الحضور."));
      await load();
    } catch (cause) {
      trackEvent("attendance_correction", { stage: "result", ...context, ...analyticsFailure(cause), duration_ms: performance.now() - started });
      setError((cause as Error).message);
    }
    finally { setBusy(""); }
  };

  const openBulkCorrection = () => {
    if (!selectedAuditGroups.length || selectedAuditGroups.length > 100 || loading) return;
    const draft = correctionFromGroup(selectedAuditGroups[0]);
    setBulkConfirmed(false); setError(""); setNotice("");
    setCorrection({
      ...draft, bulkGroups: selectedAuditGroups, duplicateActions: [],
      checkIn: { action: "check_in", occurred_at: "" },
      checkOut: { action: "check_out", occurred_at: "" },
      breakStart: { action: "break_start", occurred_at: "" },
      breakEnd: { action: "break_end", occurred_at: "" },
    });
  };

  const updateCorrectionEvent = (action: AttendanceAction, part: "hour" | "minute", value: string) => {
    const field = action === "check_in" ? "checkIn"
      : action === "break_start" ? "breakStart"
        : action === "break_end" ? "breakEnd" : "checkOut";
    setCorrection((current) => {
      if (!current) return current;
      const parts = correctionTimeParts(current[field].occurred_at);
      const next = { ...parts, [part]: value };
      const occurred_at = next.hour && next.minute ? `${next.hour}:${next.minute}` : next.hour ? `${next.hour}:` : next.minute && next.minute !== "00" ? `:${next.minute}` : "";
      return { ...current, [field]: { ...current[field], occurred_at } };
    });
  };

  const saveViolation = async (event: FormEvent) => {
    event.preventDefault();
    if (!violationDraft) return;
    setBusy("violation"); setError(""); setNotice("");
    try {
      await hrApi("/violations", { method: "POST", body: JSON.stringify({ ...violationDraft, user_id: Number(violationDraft.user_id) }) });
      setViolationDraft(null); setNotice(translate("تم تسجيل المخالفة وإتاحتها للموظف.")); await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const monthlyReport = (rows: SummaryRow[]): MonthlyReport => ({
    language: i18n.language === "en" ? "en" : "ar",
    title: auditTranslate("كشف الحضور التاريخي", "Attendance history"),
    month: historyRange.from && historyRange.to ? historyRange.from + " – " + historyRange.to : month,
    filters: [
      `${translate("القسم")}: ${sections.find(([id]) => id === filters.section)?.[1] || translate("كل الأقسام")}`,
      `${translate("الموظف")}: ${rows.length === 1 ? employeeName(rows[0]) : employees.find(employee => String(employee.id) === filters.user) ? employeeName(employees.find(employee => String(employee.id) === filters.user)!) : translate("كل الموظفين")}`,
    ],
    headers: ["اسم المستخدم", "القسم", "م ساعات العمل", "م أيام العمل", "م الغياب", "وردية ناقصة", "م الاضافي"].map(header => translate(header)),
    rows: rows.map(row => ({
      nameAr: reportArabicName(row), nameEn: reportEnglishName(row), section: sectionName(row),
      worked: formatMinutes(row.workedMinutes), days: row.daysWorked, absent: row.absentDays,
      incomplete: row.incompleteDays, overtime: formatMinutes(row.overtimeMinutes),
    })),
  });
  const runReport = async (kind: "print" | "pdf" | "excel", rows = summary) => {
    const started = performance.now();
    const context = { format: kind, record_count: rows.length };
    trackEvent("monthly_report", { stage: "started", ...context });
    setBusy(kind); setError("");
    try {
      const report = monthlyReport(rows);
      const module = await import("../lib/hr-monthly-report");
      if (kind === "print") await module.printMonthlyReport(report);
      else if (kind === "pdf") await module.downloadMonthlyPdf(report);
      else await module.downloadMonthlyExcel(report);
      trackEvent("monthly_report", { stage: "result", ...context, outcome: "ready", duration_ms: performance.now() - started });
    } catch (cause) {
      trackEvent("monthly_report", { stage: "result", ...context, ...analyticsFailure(cause), duration_ms: performance.now() - started });
      setError((cause as Error).message);
    } finally { setBusy(""); }
  };

  const printViolation = (violation: Violation) => printDocument(translate("مخالفة موظف"), `<p><strong>${escapeHtml(translate("الموظف:"))}</strong> ${escapeHtml(employeeName(violation))}</p><p><strong>${escapeHtml(translate("القسم:"))}</strong> ${escapeHtml(sectionName(violation))}</p><p><strong>${escapeHtml(translate("التاريخ:"))}</strong> ${escapeHtml(formatDateTime(violation.created_at))}</p><h2>${escapeHtml(violation.title)}</h2><p>${escapeHtml(violation.details)}</p><div class="signature"><span>${escapeHtml(translate("توقيع الموظف:"))} ________________</span><span>${escapeHtml(translate("اعتماد الإدارة:"))} ________________</span></div>`);

  return <>
    {error && <div className="hr-alert error"><AlertTriangle size={16} />{error}</div>}
    {notice && <div className="hr-alert success"><Check size={16} />{notice}</div>}

    <section className={`hr-ops-section${tab === "audit" ? " hr-audit-section" : ""}`}>
      <div className="hr-filters">
        <div className="hr-filter-title"><Search size={17} /><div><strong>{translate("تصفية النتائج")}</strong><small>{translate("تتحدث النتائج تلقائياً")}</small></div></div>
        {tab === "audit" && <>
          <label><span>{auditTranslate("عرض الشهر", "Show whole month")}</span><input type="checkbox" checked={wholeMonth}
            onChange={event => { setWholeMonth(event.target.checked); setSelectedAuditKeys([]);
              if (!event.target.checked) setMonth(auditDate.slice(0, 7)); }} /></label>
          {wholeMonth ? <label><span>{translate("الشهر")}</span><input type="month" value={month}
            onChange={event => setMonth(event.target.value)} /></label> :
            <label><span>{auditTranslate("تاريخ الحضور", "Attendance date")}</span><input type="date" value={auditDate}
              onChange={event => { if (!event.target.value) return; setAuditDate(event.target.value);
                setMonth(event.target.value.slice(0, 7)); setSelectedAuditKeys([]); }} /></label>}
        </>}
        {tab === "report" && <>
          <label><span>{auditTranslate("من تاريخ", "From date")}</span><input type="date" value={historyRange.from || monthFirstDate}
            onChange={event => setHistoryRange({ from: event.target.value, to: historyRange.to || monthLastDate })} /></label>
          <label><span>{auditTranslate("إلى تاريخ", "To date")}</span><input type="date" value={historyRange.to || monthLastDate}
            onChange={event => setHistoryRange({ from: historyRange.from || monthFirstDate, to: event.target.value })} /></label>
        </>}
        <label><span>{translate("القسم")}</span><select value={filters.section} onChange={(event) => setFilters({ section: event.target.value, user: "" })}><option value="">{translate("كل الأقسام")}</option>{sections.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label><span>{translate("الموظف")}</span><select value={filters.user} onChange={(event) => setFilters((current) => ({ ...current, user: event.target.value }))}><option value="">{translate("كل الموظفين")}</option>{filteredEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)}</option>)}</select></label>
        <button type="button" className="hr-filter-refresh" disabled={loading} onClick={() => void load()}>{loading ? translate("جارٍ التحميل…") : translate("تحديث")}</button>
      </div>

      {(tab === "audit" || tab === "report") && <section className="hr-attendance-exceptions" aria-labelledby="hr-attendance-exceptions-title">
        <header><div><span>{auditTranslate("استثناء إداري", "ADMINISTRATIVE EXCEPTION")}</span><h3 id="hr-attendance-exceptions-title">{auditTranslate("إعفاء يوم من تقييم الغياب", "Exempt a date from absence assessment")}</h3></div>
          <span className="hr-exception-month">{month}</span>
        </header>
        <p className="hr-exception-explainer">{auditTranslate(
          "يستثني هذا الإجراء التاريخ من احتساب الغياب فقط. لا ينشئ حضورًا أو ساعات عمل أساسية أو إضافية؛ استخدم التصحيح الإداري لتسجيل ساعات عمل فعلية.",
          "This exception only excludes the date from absence assessment. It does not create attendance, basic hours, or overtime. Use administrative correction to record actual worked time.",
        )}</p>
        {exceptionError && <div className="hr-policy-error" role="alert"><AlertTriangle size={16} /><span>{exceptionError}</span><button type="button" disabled={exceptionsLoading} onClick={() => void loadExceptions()}>{auditTranslate("إعادة المحاولة", "Retry")}</button></div>}
        <form className="hr-exception-form" onSubmit={(event) => void saveAttendanceException(event)}>
          <label><span>{auditTranslate("الموظف", "Employee")}</span><select required value={exceptionDraft.user_id} onChange={(event) => setExceptionDraft({ ...exceptionDraft, user_id: event.target.value })}>
            <option value="">{auditTranslate("اختر الموظف", "Select an employee")}</option>
            {filteredEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)} — {sectionName(employee)}</option>)}
          </select></label>
          <label><span>{auditTranslate("التاريخ المحاسبي", "Accounting date")}</span><input required type="date" min={monthFirstDate} max={monthLastDate} value={exceptionDraft.accounting_date} onChange={(event) => setExceptionDraft({ ...exceptionDraft, accounting_date: event.target.value })} /></label>
          <label className="hr-exception-reason"><span>{auditTranslate("سبب الاستثناء", "Reason")}</span><input required maxLength={500} value={exceptionDraft.reason} onChange={(event) => setExceptionDraft({ ...exceptionDraft, reason: event.target.value })} /></label>
          <button type="submit" className="hr-primary" disabled={busy === "attendance-exception" || exceptionsLoading || !filteredEmployees.length}>
            {busy === "attendance-exception" ? auditTranslate("جارٍ الحفظ…", "Saving…") : auditTranslate("حفظ الاستثناء", "Save exception")}
          </button>
        </form>
        <div className="hr-exception-list" aria-live="polite">
          {exceptionsLoading && !attendanceExceptions.length ? <div className="hr-policy-skeleton">{auditTranslate("جارٍ تحميل الاستثناءات…", "Loading exceptions…")}</div>
            : !visibleExceptions.length ? <p className="hr-exception-empty">{auditTranslate("لا توجد استثناءات لهذا الشهر والفلاتر الحالية.", "No exceptions for this month and current filters.")}</p>
              : visibleExceptions.map((entry) => <article className="hr-exception-row" key={entry.id}>
                <div><strong>{employees.find((employee) => employee.id === entry.user_id)
                  ? employeeName(employees.find((employee) => employee.id === entry.user_id)!)
                  : `${auditTranslate("موظف", "Employee")} ${entry.user_id}`}</strong><time dateTime={entry.accounting_date}>{entry.accounting_date}</time></div>
                <p><span>{entry.reason}</span><small>{auditTranslate("أضيف بواسطة", "Created by")} #{entry.created_by} · {formatDateTime(entry.created_at)}</small></p>
                <button type="button" disabled={busy === `attendance-exception-${entry.id}`} aria-label={auditTranslate("حذف استثناء {{employee}} بتاريخ {{date}}", "Remove exception for {{employee}} on {{date}}", {
                  employee: employees.find((employee) => employee.id === entry.user_id) ? employeeName(employees.find((employee) => employee.id === entry.user_id)!) : `${auditTranslate("موظف", "Employee")} ${entry.user_id}`,
                  date: entry.accounting_date,
                })} onClick={() => void deleteAttendanceException(entry)}>
                  {busy === `attendance-exception-${entry.id}` ? auditTranslate("جارٍ الحذف…", "Removing…") : auditTranslate("حذف", "Remove")}
                </button>
              </article>)}
        </div>
      </section>}

      {tab === "audit" && <>
        <div className="hr-ops-head"><div><span>{translate("تدقيق الحضور")}</span><h3>{translate("سجل التدقيق")}</h3><p>{auditTranslate("يعرض السجل الحركات بحسب تاريخ بداية الوردية، بما فيها الورديات التي تمتد إلى اليوم التالي.", "Records are grouped by shift start date, including shifts that continue into the following day.")}</p></div></div>
        <section className="hr-attendance-policy" aria-labelledby="hr-attendance-policy-title">
          <header className="hr-attendance-policy-head">
            <span className="hr-policy-icon" aria-hidden="true"><MapPin size={18} /></span>
            <div><span>{auditTranslate("إعدادات مركزية", "CENTRAL SETTINGS")}</span><h4 id="hr-attendance-policy-title">{auditTranslate("سياسة جلسة الحضور والموقع", "Attendance session & location policy")}</h4></div>
            {attendancePolicy && <span className={`hr-policy-state ${attendancePolicy.configured ? "is-ready" : "is-pending"}`}>
              {attendancePolicy.configured ? auditTranslate("مهيأ", "Configured") : auditTranslate("الإعداد مطلوب", "Setup required")}
            </span>}
          </header>
          <p className="hr-policy-intro">{attendancePolicy?.scheduledAttendance
            ? auditTranslate("تُحدَّد أوقات التسجيل من تعريف الوردية، وتُدار مواقع التسجيل من إعدادات المصنع.",
                "Shift definitions set registration windows. Manage approved sites in Factory settings.")
            : auditTranslate(
            "تبدأ الجلسة عند بصمة الحضور ولا تعتمد على تعيين وردية أو وقت ثابت. السبت إلى الخميس أيام عمل، والجمعة راحة أسبوعية؛ كل عمل فعلي يوم الجمعة إضافي.",
            "Sessions begin at check-in and are not tied to shift assignments or fixed hours. Saturday–Thursday are workdays; Friday is the weekly rest day and all actual Friday work is overtime.",
          )}</p>
          {policyLoadError ? <div className="hr-policy-error" role="alert">
            <AlertTriangle size={16} /><span>{policyLoadError}</span><button type="button" disabled={loading} onClick={() => void load()}>{auditTranslate("إعادة المحاولة", "Retry")}</button>
          </div> : policyLoading && !attendancePolicy ? <div className="hr-policy-skeleton" role="status">{auditTranslate("جارٍ تحميل إعدادات الحضور…", "Loading attendance settings…")}</div>
            : attendancePolicy && !attendancePolicy.scheduledAttendance && <form className="hr-policy-form" onSubmit={(event) => void saveAttendancePolicy(event)}>
              <div className="hr-policy-fields">
                <label><span>{auditTranslate("أقصى مدة للجلسة (دقيقة)", "Maximum session (minutes)")}</span><input required type="number" min={1} max={1440} step={1} value={attendancePolicy.maxSessionMinutes} onChange={(event) => setAttendancePolicy({ ...attendancePolicy, maxSessionMinutes: Number(event.target.value) })} /></label>
                <label><span>{auditTranslate("نافذة العمل الأساسي (دقيقة)", "Basic work window (minutes)")}</span><input required type="number" min={1} max={1439} step={1} value={attendancePolicy.basicWindowMinutes} onChange={(event) => setAttendancePolicy({ ...attendancePolicy, basicWindowMinutes: Number(event.target.value) })} /></label>
                <label><span>{auditTranslate("الاستراحة الأساسية (دقيقة)", "Basic break (minutes)")}</span><input required type="number" min={0} max={1438} step={1} value={attendancePolicy.basicBreakMinutes} onChange={(event) => setAttendancePolicy({ ...attendancePolicy, basicBreakMinutes: Number(event.target.value) })} /></label>
                <label className="hr-policy-toggle"><input type="checkbox" checked={attendancePolicy.geofenceEnabled} onChange={(event) => { setPolicyChoosingMap(false); setAttendancePolicy({ ...attendancePolicy, geofenceEnabled: event.target.checked }); }} /><span>{auditTranslate("اشتراط الموقع الجغرافي", "Require geofenced location")}</span></label>
                <label><span>{auditTranslate("نصف القطر (متر)", "Radius (meters)")}</span><input type="number" min={1} step={1} value={attendancePolicy.radiusMeters ?? ""} required={attendancePolicy.geofenceEnabled} disabled={!attendancePolicy.geofenceEnabled} onChange={(event) => setAttendancePolicy({ ...attendancePolicy, radiusMeters: event.target.value === "" ? null : Number(event.target.value) })} /></label>
                <div className="hr-site-picker">
                  <div className="hr-site-summary">
                    <MapPin size={16} aria-hidden="true" />
                    <div>
                      <strong>{attendancePolicy.geofenceEnabled
                        ? (attendancePolicy.centerLat !== null && attendancePolicy.centerLng !== null
                          ? auditTranslate("الموقع المعتمد", "Approved site location")
                          : auditTranslate("لم يتم تحديد موقع بعد", "No site selected yet"))
                        : auditTranslate("التحقق من الموقع الجغرافي معطّل", "Geofence check disabled")}</strong>
                      {attendancePolicy.centerLat !== null && attendancePolicy.centerLng !== null ? (
                        <span dir="ltr">{Number(attendancePolicy.centerLat).toFixed(6)}, {Number(attendancePolicy.centerLng).toFixed(6)}</span>
                      ) : (
                        <small>{auditTranslate("اختر الموقع من الخريطة أو استخدم موقعك الحالي.", "Pick a point on the map or use your current location.")}</small>
                      )}
                    </div>
                  </div>
                  <div className="hr-site-actions">
                    <button className="hr-location" type="button" disabled={policyChoosingMap || policyLocating || policySaving} onClick={usePolicyCurrentLocation}>
                      <LocateFixed size={16} />{policyLocating ? auditTranslate("جارٍ تحديد الموقع…", "Finding location…") : auditTranslate("استخدام موقعي", "Use my location")}
                    </button>
                    <button className="hr-location" type="button" disabled={policyChoosingMap || policyLocating || policySaving} onClick={() => { setError(""); setPolicyChoosingMap(true); }}>
                      <MapPin size={16} />{auditTranslate("اختيار من الخريطة", "Choose on map")}
                    </button>
                  </div>
                </div>
                {policyChoosingMap && <Suspense fallback={<p className="hr-site-picker" role="status">{auditTranslate("جارٍ تحميل الخريطة…", "Loading map…")}</p>}>
                  <div style={{ gridColumn: "1 / -1" }}>
                    <AttendanceSiteMap
                      initial={attendancePolicy.centerLat !== null && attendancePolicy.centerLng !== null
                        ? { latitude: attendancePolicy.centerLat, longitude: attendancePolicy.centerLng }
                        : undefined}
                      english={i18n.language === "en"}
                      onChoose={setPolicyLocation}
                      onCancel={() => setPolicyChoosingMap(false)}
                    />
                  </div>
                </Suspense>}
              </div>
              {!attendancePolicy.configured && <p className="hr-policy-setup-note" role="note">{auditTranslate(
                "لا يُسمح ببصمات الموظفين قبل استكمال إعداد الموقع المعتمد. أدخل مركز الموقع ونطاقه ثم احفظ الإعداد.",
                "Employee attendance stays blocked until an approved site is configured. Enter the site center and radius, then save the settings.",
              )}</p>}
              <footer><button type="submit" className="hr-primary" disabled={policySaving || policyLoading}>
                {policySaving ? auditTranslate("جارٍ الحفظ…", "Saving…") : auditTranslate("حفظ سياسة الحضور", "Save attendance policy")}
              </button></footer>
            </form>}
        </section>
        <AttendanceWorkbook month={month} userId={filters.user} sectionId={filters.section} disabled={loading || !!busy} onSaved={() => void load()} />
        {hasUndatedLeave && <p className="hr-audit-calendar-note" role="status">{auditTranslate("توجد إجازة معتمدة دون فترة صالحة ومكتملة؛ لا يمكن تحديد أيامها حتى استكمال تاريخ البداية والنهاية في طلب الإجازة.", "An approved leave has no valid complete date range. Its days cannot be identified until the leave request dates are completed.")}</p>}
        <div className="hr-audit-selection-toolbar">
          <span aria-live="polite">{auditTranslate("المحدد: {{count}} · الحد الأقصى 100 سجل", "Selected: {{count}} · Maximum 100 records", { count: selectedAuditGroups.length })}</span>
          <button type="button" className="hr-primary" disabled={loading || busy !== "" || !selectedAuditGroups.length} onClick={openBulkCorrection}>{auditTranslate("تصحيح", "Correct")}</button>
          <button type="button" disabled={!selectedAuditKeys.length || busy !== ""} onClick={() => setSelectedAuditKeys([])}>{auditTranslate("إلغاء التحديد", "Clear selection")}</button>
        </div>
        <div className="hr-table-wrap" role="region" aria-label={auditTranslate("سجل تدقيق الحضور", "Attendance audit log")} tabIndex={0}><table className="hr-data-table hr-audit-table"><thead><tr>
          <th className="hr-audit-select-cell"><label className="hr-audit-select-label"><input className="hr-audit-select-checkbox" type="checkbox" checked={allSelected} ref={(node) => { if (node) node.indeterminate = selectedAuditGroups.length > 0 && !allSelected; }} disabled={loading || busy !== "" || !selectableAuditGroups.length} aria-label={auditTranslate("تحديد الكل حتى 100 سجل", "Select all up to 100 records")} onChange={(event) => setSelectedAuditKeys(event.target.checked ? selectableAuditGroups.slice(0, 100).map((group) => group.key) : [])} /></label></th>
          <th>{i18n.language === "en" ? "Serial" : "م"}</th><th>{auditTranslate("التاريخ المحاسبي", "Accounting date")}</th><th>{translate("الموظف")}</th><th>{auditTranslate("الحضور", "Check-in")}</th><th>{auditTranslate("استراحة", "Break")}</th><th>{auditTranslate("عودة", "Return")}</th><th>{auditTranslate("مغادرة", "Check-out")}</th><th>{auditTranslate("مرجع الوردية التاريخي", "Historical shift reference")}</th><th>{auditTranslate("ساعات العمل", "Work hours")}</th><th>{auditTranslate("الإضافي", "Overtime")}</th><th>{auditTranslate("الإجراءات", "Actions")}</th></tr></thead><tbody>{auditCalendarRows.map((calendarRow, index) => {
          const group = calendarRow.group;
          const leaveBadge = calendarRow.approvedLeave ? <span className="hr-audit-calendar-status approved-leave">{auditTranslate("إجازة معتمدة", "Approved leave")}</span> : null;
          if (!group) return <tr key={calendarRow.key} className="hr-audit-calendar-row">
            <td className="hr-audit-select-cell"><label className="hr-audit-select-label"><input className="hr-audit-select-checkbox" type="checkbox" checked={selectedAuditKeys.includes(calendarRow.key)} disabled={loading || busy !== "" || (selectedAuditKeys.length >= 100 && !selectedAuditKeys.includes(calendarRow.key))} aria-label={auditTranslate("تحديد {{employee}} بتاريخ {{date}}", "Select {{employee}} on {{date}}", { employee: employeeName(calendarRow.employee), date: calendarRow.shift_date })} onChange={(event) => setSelectedAuditKeys((current) => event.target.checked ? [...current, calendarRow.key] : current.filter((key) => key !== calendarRow.key))} /></label></td>
            <td>{(index + 1).toLocaleString(intlLocale())}</td><td>{calendarRow.shift_date}</td>
            <td className="hr-employee-cell"><strong>{reportArabicName(calendarRow.employee)}</strong><small>{reportEnglishName(calendarRow.employee)}</small></td>
            {Array.from({ length: 7 }, (_, cell) => <td key={cell}>—</td>)}
            <td>{leaveBadge || <span className="hr-audit-calendar-status no-events">{
              attendanceExceptions.some(exception => exception.user_id === calendarRow.user_id && exception.accounting_date === calendarRow.shift_date)
                ? auditTranslate("مستأذن", "Excused")
                : dailyAbsences.includes(calendarRow.user_id) ? auditTranslate("غائب", "Absent")
                : auditTranslate("لا توجد حركات", "No events")
            }</span>}<button type="button" className="hr-audit-status incomplete" disabled={loading || busy !== ""} aria-label={auditTranslate("تصحيح حالة حضور {{employee}} بتاريخ {{date}}", "Correct attendance status for {{employee}} on {{date}}", { employee: employeeName(calendarRow.employee), date: calendarRow.shift_date })} onClick={() => { setError(""); setCorrection(correctionFromGroup(calendarCorrectionGroup(calendarRow))); }}>{auditTranslate("تصحيح", "Correct")}</button></td>
          </tr>;
          const person = group.employee;
          const shiftName = i18n.language === "en"
            ? (person.shift_name_en && !/[\u0600-\u06ff]/.test(person.shift_name_en)
              ? person.shift_name_en
              : person.shift_id && !/[\u0600-\u06ff]/.test(person.shift_id) ? person.shift_id : "—")
            : (person.shift_name_ar || person.shift_name_en || person.shift_id || "—");
          const timeCell = (items: AttendanceEvent[]) => items.length
            ? <div className="hr-audit-times">{items.map((entry) => <span key={entry.id}>{auditTime(entry.occurred_at, group.shift_date)}</span>)}</div>
            : "—";
          const ordered = group.events;
          let breakDepth = 0;
          let breaksWellFormed = true;
          for (const entry of ordered) {
            if (entry.action === "break_start") {
              if (breakDepth > 0) breaksWellFormed = false;
              breakDepth += 1;
            }
            if (entry.action === "break_end") {
              if (breakDepth <= 0) breaksWellFormed = false;
              else breakDepth -= 1;
            }
          }
          const hasCheckIn = group.checkIns.length > 0;
          const hasCheckOut = group.checkOuts.length > 0;
          const firstCheckIn = group.checkIns[0];
          const lastCheckOut = group.checkOuts[group.checkOuts.length - 1];
          const checkInTime = firstCheckIn ? Date.parse(firstCheckIn.occurred_at) : Number.NaN;
          const checkOutTime = lastCheckOut ? Date.parse(lastCheckOut.occurred_at) : Number.NaN;
          const leftEarly = checkOutTime < Date.parse(firstCheckIn?.policy_snapshot?.checkoutStartAt ?? "");
          const breaksOutsideShift = Boolean(firstCheckIn && lastCheckOut) && group.events.some((entry) =>
            (entry.action === "break_start" || entry.action === "break_end") &&
            (Date.parse(entry.occurred_at) <= checkInTime || Date.parse(entry.occurred_at) >= checkOutTime)
          );
          const malformedClosed = hasCheckOut && (
            group.checkIns.length !== 1 ||
            group.checkOuts.length !== 1 ||
            breakDepth !== 0 ||
            !breaksWellFormed ||
            checkInTime >= checkOutTime ||
            breaksOutsideShift
          );
          const sessionState = auditSessionState(group);
          const conflicting = conflictingDays.has(group.user_id + ":" + group.shift_date);
          const incomplete = conflicting || !hasCheckIn || !hasCheckOut || malformedClosed || sessionState !== "completed";
          const { workedMinutes, overtimeMinutes } = auditWorkMinutes(group, incomplete);
          const overdueOpen = sessionState === "missing_checkout";
          const redRow = overdueOpen || malformedClosed || conflicting;
          return <tr key={group.key} className={redRow ? "hr-audit-overdue" : undefined}>
            <td className="hr-audit-select-cell"><label className="hr-audit-select-label" title={correctionFromGroup(group).duplicateActions.length ? auditTranslate("راجع الحركات المكررة قبل التصحيح الجماعي.", "Review duplicate events before bulk correction.") : undefined}><input type="checkbox" className="hr-audit-select-checkbox" checked={selectedAuditKeys.includes(group.key)} disabled={loading || busy !== "" || correctionFromGroup(group).duplicateActions.length > 0 || (selectedAuditKeys.length >= 100 && !selectedAuditKeys.includes(group.key))} aria-label={auditTranslate("تحديد {{employee}} بتاريخ {{date}}", "Select {{employee}} on {{date}}", { employee: employeeName(person), date: group.shift_date })} onChange={(event) => setSelectedAuditKeys((current) => event.target.checked ? [...current, group.key] : current.filter((key) => key !== group.key))} /></label></td>
            <td>{(index + 1).toLocaleString(intlLocale())}</td><td>{group.shift_date}{leaveBadge}</td><td className="hr-employee-cell"><strong>{reportArabicName(person)}</strong><small>{reportEnglishName(person)}</small></td><td>{timeCell(group.checkIns)}</td><td>{timeCell(group.breakStarts)}</td><td>{timeCell(group.breakEnds)}</td><td>{timeCell(group.checkOuts)}</td><td>{shiftName}</td>
            <td className="hr-audit-minutes" dir="ltr">{formatAuditMinutes(workedMinutes)}</td>
            <td className="hr-audit-minutes" dir="ltr">{formatAuditMinutes(overtimeMinutes)}</td>
            <td><button className={`hr-audit-status ${incomplete ? "incomplete" : "complete"}`} type="button" aria-label={auditTranslate("تصحيح حالة حضور {{employee}} بتاريخ {{date}}", "Correct attendance status for {{employee}} on {{date}}", { employee: employeeName(person), date: group.shift_date })} onClick={() => setCorrection(correctionFromGroup(group))}>{conflicting ? auditTranslate("جلسات متعارضة", "Conflicting sessions") : overdueOpen ? auditTranslate("انصراف مفقود", "Missing checkout") : incomplete
              ? hasCheckIn && !hasCheckOut ? breakDepth ? auditTranslate("استراحة", "On break") : auditTranslate("حاضر", "Present")
                : auditTranslate("غير مكتمل", "Incomplete")
              : leftEarly ? auditTranslate("منسحب", "Left early") : auditTranslate("مغادر", "Checked out")}</button></td>
          </tr>;
        })}</tbody></table>{loading && <div className="hr-empty" aria-live="polite">{translate("جارٍ التحميل…")}</div>}{!loading && !error && !auditCalendarRows.length && <div className="hr-empty">{auditTranslate("لا يوجد موظفون مطابقون للفلاتر.", "No employees match the filters.")}</div>}</div>
      </>}

      {tab === "report" && <>
        <div className="hr-ops-head"><div><span>{translate("الحضور الشهري")}</span><h3>{translate("كشف الحضور الشهري")}</h3><p>{auditTranslate("أيام العمل والغياب والإضافي حسب سجلات الحضور للفترة المحددة.", "Workdays, absences and overtime from attendance records for the selected period.")}</p></div><div className="hr-export-actions"><button type="button" disabled={loading || !!busy} onClick={() => void runReport("print")}><Printer size={16} />{" "}{translate("طباعة الكل")}</button><button type="button" disabled={loading || !!busy} onClick={() => void runReport("excel")}><Download size={16} /> Excel</button><button type="button" disabled={loading || !!busy} onClick={() => void runReport("pdf")}><FileDown size={16} /> PDF</button></div></div>
        <AttendanceWorkbook month={month} userId={filters.user} sectionId={filters.section} disabled={loading || !!busy} onSaved={() => void load()} />
        <div className="hr-report-sheet"><div className="hr-report-caption"><CalendarDays size={19} /><div><strong>{translate("كشف الحضور")}</strong><small>{translate("الشهر")}{" "}{month}</small></div></div><div className="hr-table-wrap"><table className="hr-data-table"><thead><tr><th>{translate("اسم المستخدم")}</th><th>{translate("القسم")}</th><th>{translate("م ساعات العمل")}</th><th>{translate("م أيام العمل")}</th><th>{translate("م الغياب")}</th><th>{translate("وردية ناقصة")}</th><th>{translate("م الاضافي")}</th><th className="hr-no-export">{translate("طباعة")}</th></tr></thead><tbody>{summary.map((row) => <tr key={row.id}><td className="hr-employee-cell"><strong>{reportArabicName(row)}</strong><small>{reportEnglishName(row)}</small></td><td>{sectionName(row)}</td><td>{formatMinutes(row.workedMinutes)}</td><td><b>{row.daysWorked}</b></td><td><b className={row.absentDays ? "hr-negative" : ""}>{row.absentDays}</b></td><td><b className={row.incompleteDays ? "hr-negative" : ""}>{row.incompleteDays}</b></td><td><b className="hr-positive">{formatMinutes(row.overtimeMinutes)}</b></td><td className="hr-no-export"><button className="hr-icon-action" type="button" disabled={loading || !!busy} onClick={() => void runReport("print", [row])}><Printer size={15} />{" "}{translate("طباعة")}</button></td></tr>)}</tbody></table>{!loading && !summary.length && <div className="hr-empty">{translate("لا توجد بيانات مطابقة للفلاتر.")}</div>}</div></div>
      </>}

      {tab === "violations" && <>
        <div className="hr-ops-head"><div><span>{translate("امتثال الموظفين")}</span><h3>{translate("مخالفات الموظفين")}</h3><p>{translate("سجل المخالفات وحالة اطلاع الموظف عليها.")}</p></div><button className="hr-primary" type="button" onClick={() => setViolationDraft({ user_id: filters.user, title: "", details: "" })}><ShieldAlert size={17} />{" "}{translate("إعطاء مخالفة")}</button></div>
        <div className="hr-violations-grid">{violations.map((violation) => <article className="hr-violation-card" key={violation.id}><div className="hr-violation-mark"><ShieldAlert size={20} /></div><div><div className="hr-violation-meta"><strong>{employeeName(violation)}</strong><time>{formatDateTime(violation.created_at)}</time></div><h4>{violation.title}</h4><p>{violation.details}</p><footer><span className={violation.acknowledged_at ? "seen" : "pending"}>{violation.acknowledged_at ? `تم الاطلاع ${formatDateTime(violation.acknowledged_at)}` : translate("بانتظار اطلاع الموظف")}</span><button type="button" onClick={() => printViolation(violation)}><Printer size={15} />{" "}{translate("طباعة المخالفة")}</button></footer></div></article>)}{!loading && !violations.length && <div className="hr-empty">{translate("لا توجد مخالفات مطابقة للفلاتر.")}</div>}</div>
      </>}
    </section>

    {correction && <div className="hr-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && busy !== "correction" && setCorrection(null)}><form className="hr-modal hr-compact-modal hr-correction-modal" onSubmit={correctAttendance}><header><div><span>{correction.bulkGroups ? auditTranslate("تصحيح جماعي", "BULK CORRECTION") : auditTranslate("تصحيح جلسة الحضور", "ATTENDANCE SESSION CORRECTION")}</span><h3>{correction.bulkGroups ? auditTranslate("{{count}} سجلًا محددًا", "{{count}} selected records", { count: correction.bulkGroups.length }) : employeeName(correction.group.employee)}</h3></div><button type="button" disabled={busy === "correction"} onClick={() => setCorrection(null)} aria-label={translate("إغلاق")}><X /></button></header>
      {correction.bulkGroups ? <div className="hr-bulk-correction-warning">
        <p>{auditTranslate("ستُستبدل الأوقات الأربعة لجميع السجلات المحددة، بما فيها الأوقات السابقة. أدخل الأوقات الأربعة مع الحفاظ على تاريخ الحضور المحاسبي لكل جلسة. إذا تعذر تصحيح أي سجل فلن يُحفظ أي تغيير.", "All four times replace existing times for every selected record, preserving each session’s accounting date. If any record fails, no changes are saved.")}</p>
        <ul className="hr-bulk-correction-targets">{correction.bulkGroups.map((group) => <li key={group.key}>{employeeName(group.employee)} · {group.shift_date} · {i18n.language === "en" ? group.employee.shift_name_en || group.employee.shift_id || "—" : group.employee.shift_name_ar || group.employee.shift_name_en || group.employee.shift_id || "—"}</li>)}</ul>
      </div> : <div className="hr-correction-employee" aria-label={auditTranslate("بيانات الموظف ومرجع الوردية التاريخي", "Employee and historical shift reference")}><div><span>{auditTranslate("التاريخ المحاسبي", "Accounting date")}</span><strong>{correction.group.shift_date}</strong></div><div><span>{auditTranslate("مرجع الوردية (للعرض فقط)", "Shift reference (display only)")}</span><strong>{i18n.language === "en"
        ? (correction.group.employee.shift_name_en && !/[\u0600-\u06ff]/.test(correction.group.employee.shift_name_en) ? correction.group.employee.shift_name_en : correction.group.employee.shift_id || "—")
        : correction.group.employee.shift_name_ar || correction.group.employee.shift_name_en || correction.group.employee.shift_id || "—"}</strong></div></div>}
      {error && <div className="hr-alert error" role="alert"><AlertTriangle size={16} />{error}</div>}
      {correction.duplicateActions.length > 0 && <div className="hr-correction-blocking" role="alert"><AlertTriangle size={18} /><div><strong>{auditTranslate("لا يمكن تصحيح هذه الوردية من هذه الشاشة.", "This shift cannot be corrected here.")}</strong><p>{auditTranslate("تحتوي السجلات التاريخية على حركات مكررة. تم الاحتفاظ بكل الحركات، ويجب مراجعة السجل كاملًا قبل أي تصحيح.", "Historical records contain duplicate actions. Every event is preserved; review the complete audit history before making a correction.")}</p><ul>{correction.group.events.map((entry) => <li key={entry.id}><span>{actionLabels[entry.action]}</span><time>{auditTime(entry.occurred_at, correction.group.shift_date)}</time></li>)}</ul></div></div>}
      <div className="hr-correction-fields">
        {[correction.checkIn, correction.checkOut, correction.breakStart, correction.breakEnd].map((entry, fieldIndex) => {
          const labels = [
            auditTranslate("حضور", "Check-in"),
            auditTranslate("انصراف", "Check-out"),
            auditTranslate("استراحة", "Break start"),
            auditTranslate("انتهاء استراحة", "Break end"),
          ];
          const required = Boolean(correction.bulkGroups) || entry.action === "check_in" || entry.action === "check_out";
          const parts = correctionTimeParts(entry.occurred_at);
          const partial = Boolean(entry.occurred_at) && !isCompleteCorrectionTime(entry.occurred_at);
          const requiredPart = required || partial;
          const breakPairIncomplete = (entry.action === "break_start" || entry.action === "break_end")
            && (!isCompleteCorrectionTime(correction.breakStart.occurred_at) || !isCompleteCorrectionTime(correction.breakEnd.occurred_at));
          const needsCorrection = !isCompleteCorrectionTime(entry.occurred_at) || breakPairIncomplete || correction.duplicateActions.includes(entry.action);
          return <div className={`hr-correction-time-field field-${fieldIndex + 1} ${needsCorrection ? "needs-correction" : "is-complete"}`} key={entry.action} role="group" aria-label={`${labels[fieldIndex]} — ${needsCorrection ? auditTranslate("يحتاج إدخالًا أو تصحيحًا", "Needs entry or correction") : auditTranslate("مكتمل", "Complete")}`}>
            <span>{labels[fieldIndex]}{required ? <b aria-hidden="true"> *</b> : null}</span>
            <div className="hr-correction-time-controls">
              <label htmlFor={`correction-${entry.action}-hour`}><span>{auditTranslate("س", "Hr")}</span><select id={`correction-${entry.action}-hour`} dir="ltr" required={requiredPart} value={parts.hour} aria-label={`${labels[fieldIndex]} — ${auditTranslate("الساعة", "hour")}`} aria-invalid={partial || (entry.action === "break_start" && Boolean(entry.occurred_at) !== Boolean(correction.breakEnd.occurred_at)) || (entry.action === "break_end" && Boolean(entry.occurred_at) !== Boolean(correction.breakStart.occurred_at))} disabled={correction.duplicateActions.length > 0 || busy === "correction"} onChange={(event) => updateCorrectionEvent(entry.action, "hour", event.target.value)}>
                <option value="">{auditTranslate("س", "Hr")}</option>{correctionHourOptions.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
              </select></label>
              <label htmlFor={`correction-${entry.action}-minute`}><span>{auditTranslate("د", "Min")}</span><select id={`correction-${entry.action}-minute`} dir="ltr" required={requiredPart} value={parts.minute} aria-label={`${labels[fieldIndex]} — ${auditTranslate("الدقيقة", "minute")}`} aria-invalid={partial || (entry.action === "break_start" && Boolean(entry.occurred_at) !== Boolean(correction.breakEnd.occurred_at)) || (entry.action === "break_end" && Boolean(entry.occurred_at) !== Boolean(correction.breakStart.occurred_at))} disabled={correction.duplicateActions.length > 0 || busy === "correction"} onChange={(event) => updateCorrectionEvent(entry.action, "minute", event.target.value)}>
                <option value="">{auditTranslate("د", "Min")}</option>{correctionMinuteOptions.map((minute) => <option key={minute} value={minute}>{minute}</option>)}
              </select></label>
            </div>
          </div>;
        })}
      </div>
      {correctionRows.some((entry) => entry.occurred_at && !isCompleteCorrectionTime(entry.occurred_at)) && <p className="hr-correction-pair-error" role="alert">{auditTranslate("أكمل اختيار الساعة والدقيقة لكل وقت تم تغييره.", "Choose both an hour and minute for every time you edit.")}</p>}
      {Boolean(correction.breakStart.occurred_at) !== Boolean(correction.breakEnd.occurred_at) && <p className="hr-correction-pair-error" role="alert">{auditTranslate("يجب إدخال وقتي بدء الاستراحة وانتهائها معًا، أو تركهما فارغين.", "Enter both break times, or leave both blank.")}</p>}
      {correction.bulkGroups && <label className="hr-bulk-correction-confirm"><input type="checkbox" checked={bulkConfirmed} disabled={busy === "correction"} onChange={(event) => setBulkConfirmed(event.target.checked)} />{auditTranslate("أؤكد استبدال أوقات {{count}} سجلًا بالأوقات المدخلة.", "I confirm replacing times for {{count}} records with the entered times.", { count: correction.bulkGroups.length })}</label>}
      <footer><button className="hr-primary" disabled={busy === "correction" || correction.duplicateActions.length > 0 || !isCompleteCorrectionTime(correction.checkIn.occurred_at) || !isCompleteCorrectionTime(correction.checkOut.occurred_at) || correctionRows.some((entry) => entry.occurred_at && !isCompleteCorrectionTime(entry.occurred_at)) || (Boolean(correction.breakStart.occurred_at) !== Boolean(correction.breakEnd.occurred_at)) || Boolean(correction.bulkGroups && (!bulkConfirmed || correctionRows.some((entry) => !isCompleteCorrectionTime(entry.occurred_at))))}>{busy === "correction" ? translate("جارٍ الحفظ…") : correction.bulkGroups ? auditTranslate("حفظ التصحيح الجماعي", "Save bulk correction") : translate("حفظ التصحيح")}</button><button type="button" disabled={busy === "correction"} onClick={() => setCorrection(null)}>{translate("إلغاء")}</button></footer></form></div>}
    {eventDraft && <div className="hr-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setEventDraft(null)}><form className="hr-modal hr-compact-modal" onSubmit={saveEvent}><header><div><span>{translate("سجل الحضور")}</span><h3>{eventDraft.id ? translate("تعديل سجل الحضور") : translate("إضافة سجل يدوي")}</h3></div><button type="button" onClick={() => setEventDraft(null)} aria-label={translate("إغلاق")}><X /></button></header><div className="hr-form-grid">
      <label><span>{translate("الموظف")}</span><select required value={eventDraft.user_id} onChange={(event) => setEventDraft({ ...eventDraft, user_id: event.target.value })}><option value="">{translate("اختر الموظف")}</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)} — {sectionName(employee)}</option>)}</select></label>
      <label><span>{translate("الحركة")}</span><select disabled={!eventDraft.id} value={eventDraft.action} onChange={(event) => setEventDraft({ ...eventDraft, action: event.target.value as AttendanceAction })}>{Object.entries(actionLabels).map(([value, label]) => <option key={value} value={value}>{translate(label)}</option>)}</select></label>
      <label><span>{translate("التاريخ والوقت (بتوقيت الرياض)")}</span><input required type="datetime-local" value={eventDraft.occurred_at} onChange={(event) => setEventDraft({ ...eventDraft, occurred_at: event.target.value })} /></label>
    </div><footer><button className="hr-primary" disabled={busy === "event"}>{busy === "event" ? translate("جارٍ الحفظ…") : translate("حفظ السجل")}</button><button type="button" onClick={() => setEventDraft(null)}>{translate("إلغاء")}</button></footer></form></div>}

    {violationDraft && <div className="hr-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setViolationDraft(null)}><form className="hr-modal hr-compact-modal" onSubmit={saveViolation}><header><div><span>EMPLOYEE VIOLATION</span><h3>{translate("إعطاء مخالفة")}</h3></div><button type="button" onClick={() => setViolationDraft(null)} aria-label={translate("إغلاق")}><X /></button></header><div className="hr-form-grid hr-violation-form">
      <label><span>{translate("الموظف")}</span><select required value={violationDraft.user_id} onChange={(event) => setViolationDraft({ ...violationDraft, user_id: event.target.value })}><option value="">{translate("اختر الموظف")}</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)} — {sectionName(employee)}</option>)}</select></label>
      <label><span>{translate("عنوان المخالفة")}</span><input required maxLength={200} value={violationDraft.title} onChange={(event) => setViolationDraft({ ...violationDraft, title: event.target.value })} /></label>
      <label className="full"><span>{translate("تفاصيل المخالفة")}</span><textarea required rows={5} maxLength={5000} value={violationDraft.details} onChange={(event) => setViolationDraft({ ...violationDraft, details: event.target.value })} /></label>
    </div><footer><button className="hr-primary" disabled={busy === "violation"}>{busy === "violation" ? translate("جارٍ الحفظ…") : translate("تسجيل المخالفة")}</button><button type="button" onClick={() => setViolationDraft(null)}>{translate("إلغاء")}</button></footer></form></div>}
  </>;
}
