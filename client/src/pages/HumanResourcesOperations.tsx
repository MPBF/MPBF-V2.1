import {
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  Clock3,
  Coffee,
  Edit3,
  FileDown,
  FileSpreadsheet,
  History,
  LogOut,
  Moon,
  Play,
  Printer,
  Eye,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import i18n, { intlLocale, translate } from "../i18n";
import { analyticsFailure, trackEvent } from "../lib/analytics";
import { hrApi } from "../lib/hr-api";
import {
  displayEmployeeName,
  displayShiftName,
  formatHM,
  formatMinutesShort,
  formatRiyadhClock,
  formatRiyadhDateTime,
  formatRiyadhTimeOnly,
  STATUS_META,
  statusLabel,
  statusShortLabel,
  type DailyAttendanceResponse,
  type DailyAttendanceRow,
  type DailyAttendanceStatus,
  type PeriodAttendanceSummaryRow,
} from "../lib/hr-daily-types";
import { overtimeSourceLabel } from "../../../shared/official-holidays";
import type { MonthlyReport } from "../lib/hr-monthly-report";

import AttendanceWorkbook from "./AttendanceWorkbook";
import AttendanceCorrectionModal from "./hr/AttendanceCorrectionModal";
import PeriodEmployeeDetailModal from "./hr/PeriodEmployeeDetailModal";
import "./hr-audit.css";

const renderStatusIcon = (status: DailyAttendanceStatus, size = 14) => {
  switch (status) {
    case "present": return <CheckCircle2 size={size} aria-hidden="true" />;
    case "late": return <Clock3 size={size} aria-hidden="true" />;
    case "early_departure": return <LogOut size={size} aria-hidden="true" />;
    case "on_duty": return <Play size={size} aria-hidden="true" />;
    case "absent": return <XCircle size={size} aria-hidden="true" />;
    case "leave": return <CalendarDays size={size} aria-hidden="true" />;
    case "incomplete": return <AlertTriangle size={size} aria-hidden="true" />;
    case "excused": return <ShieldCheck size={size} aria-hidden="true" />;
    case "official_holiday": return <Sparkles size={size} aria-hidden="true" />;
    case "rest_day": return <Moon size={size} aria-hidden="true" />;
    case "scheduled": return <Clock3 size={size} aria-hidden="true" />;
  }
};

export type HrEmployee = {
  id: number;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  section_id: string | null;
  section_name?: string | null;
};

export type HrShiftOption = {
  id: string;
  name_ar: string;
  name_en: string | null;
  start_time: string;
  end_time: string;
};

export type HrSiteOption = {
  id: string;
  name: string;
};

export type HrAttendanceDeepLink = {
  date: string;
  userId: number;
  autoCorrect?: boolean;
  requestId?: number;
  token: string;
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
type Violation = HrEmployee & {
  id: number;
  user_id: number;
  title: string;
  details: string;
  created_at: string;
  acknowledged_at: string | null;
};
type ViolationDraft = { user_id: string; title: string; details: string };

const riyadhToday = () => new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
const riyadhMonth = () => riyadhToday().slice(0, 7);
const shiftDays = (isoDay: string, delta: number) => {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
};
const lastMonthBounds = () => {
  const today = riyadhToday();
  const year = Number(today.slice(0, 4));
  const monthIndex = Number(today.slice(5, 7)) - 1;
  const start = new Date(Date.UTC(year, monthIndex - 1, 1));
  const end = new Date(Date.UTC(year, monthIndex, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
};

const employeeName = (employee: HrEmployee) => displayEmployeeName(employee);
const reportArabicName = (employee: HrEmployee) => employee.display_name_ar || "—";
const reportEnglishName = (employee: HrEmployee) => employee.display_name || "—";
const sectionName = (employee: HrEmployee) => employee.section_name || "—";
const formatMinutesLong = (minutes: number) =>
  i18n.language === "en"
    ? `${Math.floor(minutes / 60).toLocaleString(intlLocale())} h ${String(minutes % 60).padStart(2, "0")} min`
    : `${Math.floor(minutes / 60).toLocaleString(intlLocale())} س ${String(minutes % 60).padStart(2, "0")} د`;
const query = (values: Record<string, string>) =>
  new URLSearchParams(Object.entries(values).filter(([, value]) => value)).toString();
const escapeHtml = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]!);

function printDocument(title: string, body: string) {
  const popup = window.open("", "_blank", "width=1100,height=800");
  if (!popup) throw new Error(translate("اسمح بالنوافذ المنبثقة لإتمام الطباعة"));
  popup.document.write(
    `<!doctype html><html dir="${document.documentElement.dir}" lang="${document.documentElement.lang}"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:Tahoma,Arial,sans-serif;color:#183033;padding:28px}h1{font-size:22px;border-bottom:3px solid #08756e;padding-bottom:12px}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{border:1px solid #cfded9;padding:9px;text-align:center}th{background:#e7f3ef}small{color:#647774}.signature{margin-top:60px;display:flex;justify-content:space-between}</style></head><body><h1>${title}</h1>${body}</body></html>`,
  );
  popup.document.close();
  popup.focus();
  window.setTimeout(() => popup.print(), 250);
}

const KPI_STATUSES: DailyAttendanceStatus[] = [
  "present",
  "on_duty",
  "late",
  "early_departure",
  "absent",
  "leave",
  "incomplete",
];

const ALL_STATUS_FILTERS: DailyAttendanceStatus[] = [
  "present",
  "on_duty",
  "late",
  "early_departure",
  "absent",
  "leave",
  "incomplete",
  "excused",
  "official_holiday",
  "rest_day",
  "scheduled",
];

export default function HumanResourcesOperations({
  tab,
  employees,
  shifts = [],
  factorySites = [],
  refreshToken = 0,
  canCorrectAttendance = false,
  deepLinkTarget = null,
  onDeepLinkConsumed,
}: {
  tab: OperationsTab;
  employees: HrEmployee[];
  shifts?: HrShiftOption[];
  factorySites?: HrSiteOption[];
  refreshToken?: number;
  canCorrectAttendance?: boolean;
  deepLinkTarget?: HrAttendanceDeepLink | null;
  onDeepLinkConsumed?: () => void;
}) {
  const isEn = i18n.language === "en";
  const tx = (ar: string, en: string) => (isEn ? en : ar);

  const today = riyadhToday();
  const [auditDate, setAuditDate] = useState(today);
  const [periodRange, setPeriodRange] = useState(() => ({
    from: `${riyadhMonth()}-01`,
    to: today,
  }));

  const [searchText, setSearchText] = useState("");
  const [sectionFilter, setSectionFilter] = useState("");
  const [userFilter, setUserFilter] = useState("");
  const [shiftFilter, setShiftFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [siteFilter, setSiteFilter] = useState("");

  const [dailyData, setDailyData] = useState<DailyAttendanceResponse | null>(null);
  const [summary, setSummary] = useState<PeriodAttendanceSummaryRow[]>([]);
  const [selectedPeriodIds, setSelectedPeriodIds] = useState<number[]>([]);
  const [violations, setViolations] = useState<Violation[]>([]);

  const [correctionRow, setCorrectionRow] = useState<DailyAttendanceRow | null>(null);
  const [correctionRequestId, setCorrectionRequestId] = useState<number | undefined>(undefined);
  const [drilldownEmployee, setDrilldownEmployee] = useState<PeriodAttendanceSummaryRow | null>(null);
  const [drilldownVersion, setDrilldownVersion] = useState(0);
  const consumedDeepLinkRef = useRef<string | null>(null);

  const [attendanceExceptions, setAttendanceExceptions] = useState<AttendanceException[]>([]);
  const [exceptionsLoading, setExceptionsLoading] = useState(false);
  const [exceptionError, setExceptionError] = useState("");
  const [exceptionDraft, setExceptionDraft] = useState({ user_id: "", accounting_date: today, reason: "" });
  const [showExceptions, setShowExceptions] = useState(false);

  const [violationDraft, setViolationDraft] = useState<ViolationDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadSequence = useRef(0);

  const activeMonth = tab === "audit" ? auditDate.slice(0, 7) : periodRange.from.slice(0, 7);
  const monthFirstDate = `${activeMonth}-01`;
  const monthLastDate = new Date(
    Date.UTC(Number(activeMonth.slice(0, 4)), Number(activeMonth.slice(5, 7)), 0),
  ).toISOString().slice(0, 10);

  const sections = useMemo(
    () =>
      Array.from(
        new Map(
          employees
            .filter((employee) => employee.section_id)
            .map((employee) => [employee.section_id!, sectionName(employee)]),
        ).entries(),
      ),
    [employees],
  );
  const filteredEmployees = useMemo(
    () => employees.filter((employee) => !sectionFilter || employee.section_id === sectionFilter),
    [employees, sectionFilter],
  );

  const siteOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const site of factorySites) map.set(site.id, site.name);
    for (const row of dailyData?.rows ?? []) {
      if (row.siteId && row.siteName && !map.has(row.siteId)) {
        map.set(row.siteId, row.siteName);
      }
    }
    return Array.from(map.entries());
  }, [factorySites, dailyData?.rows]);

  const visibleExceptions = useMemo(
    () =>
      attendanceExceptions.filter(
        (entry) =>
          (!sectionFilter || employees.find((emp) => emp.id === entry.user_id)?.section_id === sectionFilter) &&
          (!userFilter || String(entry.user_id) === userFilter),
      ),
    [attendanceExceptions, employees, sectionFilter, userFilter],
  );

  const loadExceptions = useCallback(async () => {
    if (tab !== "audit" && tab !== "report") return;
    setExceptionsLoading(true);
    setExceptionError("");
    try {
      const data = await hrApi<AttendanceException[]>(`/attendance-exceptions?${query({ month: activeMonth })}`);
      setAttendanceExceptions(data);
    } catch (cause) {
      setExceptionError((cause as Error).message);
    } finally {
      setExceptionsLoading(false);
    }
  }, [activeMonth, tab]);

  useEffect(() => {
    void loadExceptions();
  }, [loadExceptions, refreshToken]);

  useEffect(() => {
    setExceptionDraft((current) =>
      current.accounting_date.startsWith(`${activeMonth}-`)
        ? current
        : { ...current, accounting_date: tab === "audit" ? auditDate : `${activeMonth}-01` },
    );
  }, [activeMonth, auditDate, tab]);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError("");
    try {
      if (tab === "audit") {
        const qs = query({
          date: auditDate,
          section_id: sectionFilter,
          user_id: userFilter,
          shift_id: shiftFilter,
          status: statusFilter,
          site_id: siteFilter,
          search: searchText.trim(),
        });
        const data = await hrApi<DailyAttendanceResponse>(`/daily-attendance?${qs}`);
        if (sequence === loadSequence.current) setDailyData(data);
      } else if (tab === "report") {
        const qs = query({
          from: periodRange.from,
          to: periodRange.to,
          section_id: sectionFilter,
          user_id: userFilter,
          shift_id: shiftFilter,
          search: searchText.trim(),
        });
        const data = await hrApi<{ rows: PeriodAttendanceSummaryRow[] }>(`/attendance-summary?${qs}`);
        if (sequence === loadSequence.current) setSummary(data.rows);
      } else if (tab === "violations") {
        const qs = query({ section_id: sectionFilter, user_id: userFilter });
        const data = await hrApi<Violation[]>(`/violations?${qs}`);
        if (sequence === loadSequence.current) setViolations(data);
      }
    } catch (cause) {
      if (sequence === loadSequence.current) setError((cause as Error).message);
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [
    tab,
    auditDate,
    periodRange.from,
    periodRange.to,
    sectionFilter,
    userFilter,
    shiftFilter,
    statusFilter,
    siteFilter,
    searchText,
  ]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  useEffect(() => {
    if (tab !== "audit" || !deepLinkTarget) return;
    if (consumedDeepLinkRef.current === deepLinkTarget.token) return;
    setAuditDate(deepLinkTarget.date);
    setSectionFilter("");
    setShiftFilter("");
    setStatusFilter("");
    setSiteFilter("");
    setSearchText("");
    setUserFilter(String(deepLinkTarget.userId));
  }, [tab, deepLinkTarget]);

  useEffect(() => {
    if (tab !== "audit" || !deepLinkTarget || !dailyData) return;
    if (consumedDeepLinkRef.current === deepLinkTarget.token) return;
    if (dailyData.date !== deepLinkTarget.date) return;
    const matched = dailyData.rows.find((row) => row.userId === deepLinkTarget.userId);
    if (!matched) return;
    consumedDeepLinkRef.current = deepLinkTarget.token;
    if (deepLinkTarget.autoCorrect && canCorrectAttendance) {
      setCorrectionRow(matched);
      setCorrectionRequestId(deepLinkTarget.requestId);
    }
    onDeepLinkConsumed?.();
  }, [tab, deepLinkTarget, dailyData, canCorrectAttendance, onDeepLinkConsumed]);

  useEffect(() => {
    if (userFilter && employees.length > 0 && !filteredEmployees.some((emp) => String(emp.id) === userFilter)) {
      setUserFilter("");
    }
  }, [employees.length, filteredEmployees, userFilter]);

  const saveAttendanceException = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!exceptionDraft.user_id || !exceptionDraft.reason.trim()) return;
    setBusy("attendance-exception");
    setError("");
    setNotice("");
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
      setNotice(tx("تم استثناء اليوم من تقييم الغياب دون إنشاء ساعات عمل.", "The date is exempt from absence assessment; no work hours were created."));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  };

  const deleteAttendanceException = async (entry: AttendanceException) => {
    if (!window.confirm(tx("هل تريد حذف استثناء الغياب لهذا الموظف وهذا التاريخ؟", "Remove this employee's absence exception for this date?"))) {
      return;
    }
    setBusy(`attendance-exception-${entry.id}`);
    setError("");
    setNotice("");
    try {
      await hrApi(`/attendance-exceptions/${entry.id}`, { method: "DELETE" });
      await Promise.all([loadExceptions(), load()]);
      setNotice(tx("تم حذف الاستثناء وإعادة تحميل بيانات الحضور.", "Exception removed and attendance data reloaded."));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  };

  const saveViolation = async (event: FormEvent) => {
    event.preventDefault();
    if (!violationDraft) return;
    setBusy("violation");
    setError("");
    setNotice("");
    try {
      await hrApi("/violations", {
        method: "POST",
        body: JSON.stringify({ ...violationDraft, user_id: Number(violationDraft.user_id) }),
      });
      setViolationDraft(null);
      setNotice(translate("تم تسجيل المخالفة وإتاحتها للموظف."));
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  };

  const monthlyReport = (rows: PeriodAttendanceSummaryRow[]): MonthlyReport => ({
    language: isEn ? "en" : "ar",
    title: tx("ملخص الحضور للفترة", "Period Attendance Summary"),
    month: `${periodRange.from} – ${periodRange.to}`,
    filters: [
      `${translate("القسم")}: ${sections.find(([id]) => id === sectionFilter)?.[1] || translate("كل الأقسام")}`,
      `${translate("الموظف")}: ${
        rows.length === 1
          ? employeeName(rows[0])
          : employees.find((emp) => String(emp.id) === userFilter)
            ? employeeName(employees.find((emp) => String(emp.id) === userFilter)!)
            : translate("كل الموظفين")
      }`,
    ],
    headers: ["اسم المستخدم", "القسم", "م ساعات العمل", "م أيام العمل", "م الغياب", "وردية ناقصة", "م الاضافي"].map((h) => translate(h)),
    rows: rows.map((row) => ({
      nameAr: reportArabicName(row),
      nameEn: reportEnglishName(row),
      section: sectionName(row),
      worked: formatMinutesLong(row.actualMinutes),
      days: row.attendedDays,
      absent: row.absentDays,
      incomplete: row.incompleteDays,
      overtime: formatMinutesLong(row.overtimeMinutes),
      cells: [
        `${tx("القسم", "Section")}: ${sectionName(row)}\n${tx("الوردية", "Shift")}: ${shifts.find(shift => shift.id === shiftFilter)?.[isEn ? "name_en" : "name_ar"] || tx("كل الورديات", "All shifts")}`,
        `${tx("الحضور", "Attended")}: ${row.attendedDays}\n${tx("المجدول", "Scheduled")}: ${row.scheduledDays}\n${tx("أيام العمل", "Work days")}: ${row.daysWorked}`,
        `${tx("غياب", "Absent")}: ${row.absentDays}\n${tx("إجازة", "Leave")}: ${row.leaveDays}\n${tx("استثناء", "Excused")}: ${row.excusedDays}\n${tx("راحة", "Rest")}: ${row.restDays}\n${tx("ناقص", "Incomplete")}: ${row.incompleteDays}`,
        `${tx("فعلي", "Actual")}: ${formatMinutesLong(row.actualMinutes)}\n${tx("أساسي", "Regular")}: ${formatMinutesLong(row.regularMinutes)}\n${tx("إضافي", "Overtime")}: ${formatMinutesLong(row.overtimeMinutes)}\n${tx("تأخير", "Late")}: ${formatMinutesLong(row.lateMinutes)} (${row.lateCount})\n${tx("انصراف مبكر", "Early out")}: ${formatMinutesLong(row.earlyDepartureMinutes)} (${row.earlyDepartureCount})\n${tx("الالتزام", "Adherence")}: ${row.adherenceRate == null ? "—" : `${row.adherenceRate}%`}`,
      ],
    })),
  });

  const reportFilters = () => [
    `${tx("الفترة", "Period")}: ${tab === "audit" ? auditDate : `${periodRange.from} – ${periodRange.to}`}`,
    `${translate("القسم")}: ${sections.find(([id]) => id === sectionFilter)?.[1] || translate("كل الأقسام")}`,
    `${translate("الموظف")}: ${employees.find(emp => String(emp.id) === userFilter) ? employeeName(employees.find(emp => String(emp.id) === userFilter)!) : translate("كل الموظفين")}`,
    `${tx("الوردية", "Shift")}: ${shifts.find(item => item.id === shiftFilter)?.[isEn ? "name_en" : "name_ar"] || tx("كل الورديات", "All shifts")}`,
    ...(tab === "audit" ? [
      `${tx("الحالة", "Status")}: ${statusFilter ? statusLabel(statusFilter as DailyAttendanceStatus) : tx("كل الحالات", "All statuses")}`,
      `${tx("الموقع", "Site")}: ${siteOptions.find(([id]) => id === siteFilter)?.[1] || tx("كل المواقع", "All sites")}`,
      `${tx("بحث", "Search")}: ${searchText.trim() || tx("بدون", "None")}`,
    ] : [`${tx("بحث", "Search")}: ${searchText.trim() || tx("بدون", "None")}`]),
  ];
  const dailyReport = (): MonthlyReport => ({
    language: isEn ? "en" : "ar",
    title: tx("سجل الحضور اليومي", "Daily Attendance Log"),
    month: auditDate,
    filters: reportFilters(),
    headers: [tx("الموظف", "Employee"), tx("الوردية", "Shift"), tx("البصمات والموقع", "Punches & site"), tx("ساعات العمل", "Work time"), tx("الاستثناءات", "Exceptions"), tx("الحالة", "Status")],
    columnWidths: [24, 14, 19, 13, 14, 16],
    rows: dailyRows.map(row => ({
      nameAr: row.displayNameAr || row.displayName || row.username || `#${row.userId}`,
      nameEn: row.displayName || row.username || `#${row.userId}`,
      section: row.sectionName || "—", worked: "", days: 0, absent: 0, incomplete: 0, overtime: "",
      cells: [
        `${row.sectionName || "—"}\n${tx("المعرف", "ID")}: ${row.userId}`,
        `${displayShiftName(row)}\n${row.shiftStartTime || "—"}–${row.shiftEndTime || "—"}`,
        `${tx("حضور", "In")}: ${formatRiyadhClock(row.checkInAt, row.date)}\n${tx("بداية الاستراحة", "Break start")}: ${formatRiyadhClock(row.breakStartAt, row.date)}\n${tx("نهاية الاستراحة", "Break end")}: ${formatRiyadhClock(row.breakEndAt, row.date)}\n${tx("انصراف", "Out")}: ${formatRiyadhClock(row.checkOutAt, row.date)}\n${row.siteName || "—"}${row.siteDistanceMeters == null ? "" : ` (${row.siteDistanceMeters}m)`}`,
        `${tx("أساسي", "Regular")}: ${formatHM(row.regularMinutes)}\n${tx("إضافي", "Overtime")}: ${formatHM(row.overtimeMinutes)}\n${tx("فعلي", "Actual")}: ${formatHM(row.actualMinutes)}`,
        `${tx("تأخير", "Late")}: ${formatMinutesShort(row.lateMinutes)}\n${tx("انصراف مبكر", "Early")}: ${formatMinutesShort(row.earlyDepartureMinutes)}\n${row.flags.map(flag => flag.replace(/_/g, " ")).join(", ") || "—"}\n${row.correctionCount ? `${tx("تصحيحات", "Corrections")}: ${row.correctionCount}` : ""}`,
        statusLabel(row.status),
      ],
    })),
  });
  useEffect(() => {
    setSelectedPeriodIds((current) => current.filter((id) => summary.some((row) => row.id === id)));
  }, [summary]);

  const activePeriodPreset = useMemo(() => {
    if (periodRange.from === `${riyadhMonth()}-01` && periodRange.to === today) return "this_month";
    const prev = lastMonthBounds();
    if (periodRange.from === prev.from && periodRange.to === prev.to) return "last_month";
    if (periodRange.from === shiftDays(today, -6) && periodRange.to === today) return "last_7";
    return "custom";
  }, [periodRange.from, periodRange.to, today]);

  const selectedPeriodRows = useMemo(
    () => (selectedPeriodIds.length > 0 ? summary.filter((row) => selectedPeriodIds.includes(row.id)) : summary),
    [selectedPeriodIds, summary],
  );

  const periodPrintReport = (rows: PeriodAttendanceSummaryRow[]) => {
    const report = monthlyReport(rows);
    return {
      ...report,
      filters: reportFilters(),
      headers: [
        tx("الموظف", "Employee"),
        tx("م أيام الحضور", "Attended"),
        tx("م ساعات الإضافي", "Overtime"),
        tx("م أيام الغياب", "Absent"),
        tx("م أيام الاستئذان", "Leave/Excused"),
        tx("نسبة الالتزام", "Adherence"),
      ],
      columnWidths: [32, 13, 15, 13, 14, 13],
      rows: rows.map((row) => ({
        nameAr: reportArabicName(row),
        nameEn: reportEnglishName(row),
        section: sectionName(row),
        worked: formatMinutesLong(row.actualMinutes),
        days: row.attendedDays,
        absent: row.absentDays,
        incomplete: row.incompleteDays,
        overtime: formatMinutesLong(row.overtimeMinutes),
        cells: [
          sectionName(row),
          String(row.attendedDays),
          row.overtimeMinutes > 0 ? formatHM(row.overtimeMinutes) : "—",
          String(row.absentDays),
          String(row.leaveDays + row.excusedDays),
          row.adherenceRate == null ? "—" : `${row.adherenceRate}%`,
        ],
      })),
    };
  };

  const runReport = async (kind: "print" | "preview" | "pdf" | "excel", rows = summary) => {
    const started = performance.now();
    const context = { format: kind === "preview" ? "print" as const : kind, record_count: rows.length };
    trackEvent("monthly_report", { stage: "started", ...context });
    setBusy(kind);
    setError("");
    const previewWindow = (kind === "preview" ? window.open("about:blank", "_blank") : undefined) || undefined;
    if (kind === "preview" && !previewWindow) { setBusy(""); setError(tx("اسمح بالنوافذ المنبثقة لفتح المعاينة.", "Allow pop-ups to open the preview.")); return; }
    try {
      const report = tab === "audit" ? dailyReport() : (kind === "excel" ? monthlyReport(rows) : periodPrintReport(rows));
      const module = await import("../lib/hr-monthly-report");
      if (kind === "print") await module.printMonthlyReport(report, undefined, true);
      else if (kind === "preview") await module.printMonthlyReport(report, previewWindow);
      else if (kind === "pdf") await module.downloadMonthlyPdf(report);
      else await module.downloadMonthlyExcel(report);
      trackEvent("monthly_report", { stage: "result", ...context, outcome: "ready", duration_ms: performance.now() - started });
    } catch (cause) {
      previewWindow?.close();
      trackEvent("monthly_report", { stage: "result", ...context, ...analyticsFailure(cause), duration_ms: performance.now() - started });
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  };

  const printViolation = (violation: Violation) =>
    printDocument(
      translate("مخالفة موظف"),
      `<p><strong>${escapeHtml(translate("الموظف:"))}</strong> ${escapeHtml(employeeName(violation))}</p><p><strong>${escapeHtml(translate("القسم:"))}</strong> ${escapeHtml(sectionName(violation))}</p><p><strong>${escapeHtml(translate("التاريخ:"))}</strong> ${escapeHtml(formatRiyadhDateTime(violation.created_at))}</p><h2>${escapeHtml(violation.title)}</h2><p>${escapeHtml(violation.details)}</p><div class="signature"><span>${escapeHtml(translate("توقيع الموظف:"))} ________________</span><span>${escapeHtml(translate("اعتماد الإدارة:"))} ________________</span></div>`,
    );

  const dailyRows = dailyData?.rows ?? [];
  const dailyCounts = dailyData?.counts;

  const handleCorrectionSaved = (message: string) => {
    setCorrectionRow(null);
    setNotice(message);
    setDrilldownVersion((v) => v + 1);
    void load();
  };

  return (
    <>
      {error && (
        <div className="hr-alert error" role="alert">
          <AlertTriangle size={16} />
          {error}
        </div>
      )}
      {notice && (
        <div className="hr-alert success" role="status">
          <Check size={16} />
          {notice}
        </div>
      )}

      <section className={`hr-ops-section${tab === "audit" ? " hr-audit-section" : ""}`}>
        <div className="hr-filters">
          <div className="hr-filter-title">
            <Search size={17} />
            <div>
              <strong>{translate("تصفية النتائج")}</strong>
              <small>{translate("تتحدث النتائج تلقائياً")}</small>
            </div>
          </div>

          {tab === "audit" && (
            <>
              <label>
                <span>{tx("تاريخ الحضور", "Attendance date")}</span>
                <div className="hr-date-with-today">
                  <input
                    type="date"
                    max={today}
                    value={auditDate}
                    onChange={(event) => {
                      if (!event.target.value) return;
                      setAuditDate(event.target.value);
                    }}
                  />
                  {auditDate !== today && (
                    <button
                      type="button"
                      className="hr-today-btn"
                      onClick={() => setAuditDate(today)}
                    >
                      {tx("اليوم", "Today")}
                    </button>
                  )}
                </div>
              </label>
              <label>
                <span>{tx("بحث بالموظف", "Search employee")}</span>
                <input
                  type="search"
                  value={searchText}
                  placeholder={tx("الاسم أو المستخدم…", "Name or username…")}
                  onChange={(event) => setSearchText(event.target.value)}
                />
              </label>
            </>
          )}

          {tab === "report" && (
            <>
              <label>
                <span>{tx("من تاريخ", "From date")}</span>
                <input
                  type="date"
                  value={periodRange.from}
                  max={periodRange.to || undefined}
                  onChange={(event) => {
                    if (!event.target.value) return;
                    setPeriodRange((cur) => ({
                      from: event.target.value,
                      to: cur.to < event.target.value ? event.target.value : cur.to,
                    }));
                  }}
                />
              </label>
              <label>
                <span>{tx("إلى تاريخ", "To date")}</span>
                <input
                  type="date"
                  value={periodRange.to}
                  min={periodRange.from || undefined}
                  onChange={(event) => {
                    if (!event.target.value) return;
                    setPeriodRange((cur) => ({
                      from: cur.from > event.target.value ? event.target.value : cur.from,
                      to: event.target.value,
                    }));
                  }}
                />
              </label>
              <label>
                <span>{tx("بحث بالموظف", "Search employee")}</span>
                <input
                  type="search"
                  value={searchText}
                  placeholder={tx("الاسم أو المستخدم…", "Name or username…")}
                  onChange={(event) => setSearchText(event.target.value)}
                />
              </label>
            </>
          )}

          <label>
            <span>{translate("القسم")}</span>
            <select
              value={sectionFilter}
              onChange={(event) => {
                setSectionFilter(event.target.value);
                setUserFilter("");
              }}
            >
              <option value="">{translate("كل الأقسام")}</option>
              {sections.map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </label>

          <label>
            <span>{translate("الموظف")}</span>
            <select value={userFilter} onChange={(event) => setUserFilter(event.target.value)}>
              <option value="">{translate("كل الموظفين")}</option>
              {filteredEmployees.map((employee) => (
                <option key={employee.id} value={employee.id}>{employeeName(employee)}</option>
              ))}
            </select>
          </label>

          {(tab === "audit" || tab === "report") && (
            <label>
              <span>{tx("الوردية", "Shift")}</span>
              <select value={shiftFilter} onChange={(event) => setShiftFilter(event.target.value)}>
                <option value="">{tx("كل الورديات", "All shifts")}</option>
                {shifts.map((shift) => (
                  <option key={shift.id} value={shift.id}>
                    {isEn ? shift.name_en || shift.name_ar : shift.name_ar} ({shift.start_time}–{shift.end_time})
                  </option>
                ))}
              </select>
            </label>
          )}

          {tab === "audit" && (
            <>
              <label>
                <span>{tx("الحالة", "Status")}</span>
                <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                  <option value="">{tx("كل الحالات", "All statuses")}</option>
                  {ALL_STATUS_FILTERS.map((st) => (
                    <option key={st} value={st}>{statusLabel(st)}</option>
                  ))}
                </select>
              </label>

              <label>
                <span>{tx("الموقع المسجل", "Recorded site")}</span>
                <select value={siteFilter} onChange={(event) => setSiteFilter(event.target.value)}>
                  <option value="">{tx("كل المواقع", "All sites")}</option>
                  {siteOptions.map(([id, name]) => (
                    <option key={id} value={id}>{name}</option>
                  ))}
                </select>
              </label>
            </>
          )}

          <button type="button" className="hr-filter-refresh" disabled={loading} onClick={() => void load()}>
            {loading ? translate("جارٍ التحميل…") : translate("تحديث")}
          </button>
        </div>

        {tab === "audit" && (
          <>
            <div className="hr-ops-head">
              <div>
                <span>{tx("توقيت الرياض", "RIYADH TIME")}</span>
                <h3>{tx("سجل الحضور اليومي", "Daily Attendance Log")}</h3>
                <p className="hr-helper-note">
                  {tx("جميع الموظفين النشطين ليوم التشغيل مع مراعاة إغلاق الوردية.", "Active staff for the selected day, respecting shift cutoff.")}
                </p>
              </div>
              <button
                type="button"
                className="hr-secondary-btn"
                title={showExceptions ? tx("إخفاء الاستثناءات الإدارية", "Hide absence exceptions") : tx("عرض الاستثناءات الإدارية", "Show absence exceptions")}
                onClick={() => setShowExceptions((prev) => !prev)}
              >
                <ShieldCheck size={14} aria-hidden="true" />{" "}
                {tx(`استثناءات (${visibleExceptions.length})`, `Exceptions (${visibleExceptions.length})`)}
              </button>
            </div>
            <div className="hr-export-actions">
              <button type="button" disabled={loading || !!busy} title={tx("معاينة التقرير", "Preview report")} onClick={() => void runReport("preview")}><Eye size={15} /> {tx("معاينة", "Preview")}</button>
              <button type="button" disabled={loading || !!busy} title={tx("طباعة مباشرة", "Print directly")} onClick={() => void runReport("print")}><Printer size={15} /> {tx("طباعة", "Print")}</button>
              <button type="button" disabled={loading || !!busy} title="PDF" onClick={() => void runReport("pdf")}><FileDown size={15} /> PDF</button>
            </div>

            {dailyCounts && (
              <div className="hr-daily-kpi-bar" role="group" aria-label={tx("ملخص حالات اليوم", "Daily status summary")}>
                <button
                  type="button"
                  className={`hr-daily-kpi-chip${statusFilter === "" ? " is-active" : ""}`}
                  onClick={() => setStatusFilter("")}
                >
                  <span>{tx("الكل", "All")}</span>
                  <strong>{dailyCounts.total}</strong>
                </button>
                {KPI_STATUSES.map((st) => (
                  <button
                    key={st}
                    type="button"
                    title={statusLabel(st)}
                    className={`hr-daily-kpi-chip tone-${STATUS_META[st].tone}${statusFilter === st ? " is-active" : ""}`}
                    onClick={() => setStatusFilter((cur) => (cur === st ? "" : st))}
                  >
                    {renderStatusIcon(st, 13)}
                    <span>{statusShortLabel(st)}</span>
                    <strong>{dailyCounts[st]}</strong>
                  </button>
                ))}
              </div>
            )}

            <div className="hr-table-wrap hr-daily-table-wrap" role="region" aria-label={tx("سجل الحضور اليومي", "Daily attendance log")} tabIndex={0}>
              <table className="hr-data-table hr-daily-table">
                <thead>
                  <tr>
                    <th className="hr-col-num hr-head-identity">{isEn ? "#" : "م"}</th>
                    <th className="hr-col-employee hr-head-identity">{translate("الموظف")}</th>
                    <th className="hr-col-shift hr-head-identity hr-group-end">{tx("الوردية", "Shift")}</th>
                    <th className="hr-col-time hr-head-punches">{tx("الحضور", "In")}</th>
                    <th className="hr-col-time hr-head-punches" title={tx("بداية الاستراحة", "Break start")}>{tx("استراحة", "Break")}</th>
                    <th className="hr-col-time hr-head-punches" title={tx("العودة من الاستراحة", "Break return")}>{tx("عودة", "Return")}</th>
                    <th className="hr-col-time hr-head-punches hr-group-end">{tx("انصراف", "Out")}</th>
                    <th className="hr-col-hours hr-head-hours" title={tx("ساعات العمل الأساسية (حتى 8 ساعات)", "Regular hours (up to 8h)")}>{tx("أساسي", "Regular")}</th>
                    <th className="hr-col-hours hr-head-hours hr-group-end" title={tx("الساعات الإضافية بعد إكمال 8 ساعات أساسي", "Overtime after completing 8h regular")}>{tx("إضافي", "Overtime")}</th>
                    <th className="hr-col-status hr-head-meta">{tx("الحالة", "Status")}</th>
                    <th className="hr-col-actions hr-head-meta" title={tx("تصحيح", "Correct")} aria-label={tx("الإجراءات", "Actions")}><Edit3 size={13} aria-hidden="true" /></th>
                  </tr>
                </thead>
                <tbody>
                  {dailyRows.map((row, index) => {
                    const tone = STATUS_META[row.status].tone;
                    const highlightRow = row.status === "incomplete" || row.status === "absent";
                    const fullStatus = statusLabel(row.status);
                    const holidayTitle = isEn
                      ? (row.officialHolidayNameEn || row.officialHolidayNameAr)
                      : (row.officialHolidayNameAr || row.officialHolidayNameEn);
                    const statusTooltipParts = [
                      holidayTitle ? `${fullStatus} — ${holidayTitle}` : fullStatus,
                      row.lateMinutes > 0 ? `${tx("تأخير", "Late")}: ${formatMinutesShort(row.lateMinutes)}` : "",
                      row.earlyDepartureMinutes > 0 ? `${tx("انصراف مبكر", "Early")}: ${formatMinutesShort(row.earlyDepartureMinutes)}` : "",
                    ].filter(Boolean);
                    const statusTooltip = statusTooltipParts.join(" · ");
                    return (
                      <tr key={row.key} className={highlightRow ? "hr-audit-overdue" : undefined}>
                        <td className="hr-col-num">{(index + 1).toLocaleString(intlLocale())}</td>
                        <td className="hr-employee-cell hr-col-employee" title={`${displayEmployeeName(row)}${row.sectionName ? ` — ${row.sectionName}` : ""}`}>
                          <strong>{displayEmployeeName(row)}</strong>
                          <small>{row.sectionName || "—"}</small>
                        </td>
                        <td className="hr-col-shift hr-group-end" title={`${displayShiftName(row)}${row.shiftStartTime && row.shiftEndTime ? ` (${row.shiftStartTime}–${row.shiftEndTime})` : ""}`}>
                          <div className="hr-shift-cell">
                            <strong>{displayShiftName(row)}</strong>
                            {row.shiftStartTime && row.shiftEndTime ? (
                              <small dir="ltr">{row.shiftStartTime}–{row.shiftEndTime}</small>
                            ) : null}
                          </div>
                        </td>
                        <td className={`hr-col-time hr-time-cell${row.checkInAt ? "" : " hr-cell-empty"}`} title={row.checkInAt ? formatRiyadhClock(row.checkInAt, row.date) : undefined}>
                          <span dir="ltr">{formatRiyadhTimeOnly(row.checkInAt)}</span>
                        </td>
                        <td className={`hr-col-time hr-time-cell${row.breakStartAt ? "" : " hr-cell-empty"}`} title={row.breakStartAt ? formatRiyadhClock(row.breakStartAt, row.date) : undefined}>
                          <span dir="ltr">{formatRiyadhTimeOnly(row.breakStartAt)}</span>
                        </td>
                        <td className={`hr-col-time hr-time-cell${row.breakEndAt ? "" : " hr-cell-empty"}`} title={row.breakEndAt ? formatRiyadhClock(row.breakEndAt, row.date) : undefined}>
                          <span dir="ltr">{formatRiyadhTimeOnly(row.breakEndAt)}</span>
                        </td>
                        <td className={`hr-col-time hr-time-cell hr-group-end${row.checkOutAt ? "" : " hr-cell-empty"}`} title={row.checkOutAt ? formatRiyadhClock(row.checkOutAt, row.date) : undefined}>
                          <span dir="ltr">{formatRiyadhTimeOnly(row.checkOutAt)}</span>
                        </td>
                        <td className={`hr-col-hours hr-hours-cell${row.actualMinutes > 0 ? " is-regular" : " hr-cell-empty"}`}>
                          <span dir="ltr">{row.actualMinutes > 0 ? formatHM(row.regularMinutes) : "—"}</span>
                        </td>
                        <td className={`hr-col-hours hr-hours-cell hr-group-end${row.overtimeMinutes > 0 ? " is-overtime" : " hr-cell-empty"}`}>
                          {row.overtimeMinutes > 0 ? (
                            <span dir="ltr" className="hr-ot-pill">{formatHM(row.overtimeMinutes)}</span>
                          ) : <span dir="ltr">—</span>}
                          {row.overtimeMinutes > 0 && row.overtimeSource ? (
                            <small className="hr-ot-source">
                              {overtimeSourceLabel(row.overtimeSource, isEn, holidayTitle)}
                            </small>
                          ) : null}
                        </td>
                        <td className="hr-col-status">
                          <div className="hr-status-cell hr-status-compact">
                            <span
                              className={`hr-daily-icon-badge tone-${tone}`}
                              title={statusTooltip}
                              aria-label={statusTooltip}
                            >
                              {renderStatusIcon(row.status, 15)}
                            </span>
                            {row.flags.includes("on_break") && (
                              <span className="hr-status-flag-icon" title={tx("في استراحة الآن", "Currently on break")} aria-label={tx("في استراحة", "On break")}>
                                <Coffee size={12} aria-hidden="true" />
                              </span>
                            )}
                            {row.correctionCount > 0 && (
                              <span className="hr-status-flag-icon is-corrected" title={tx(`تم التصحيح ${row.correctionCount} مرة`, `Edited ${row.correctionCount}×`)} aria-label={tx(`مصحّح (${row.correctionCount})`, `Edited (${row.correctionCount})`)}>
                                <History size={11} aria-hidden="true" />
                                <small>{row.correctionCount}</small>
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="hr-col-actions">
                          {canCorrectAttendance ? <button
                            type="button"
                            className="hr-icon-action hr-icon-only"
                            disabled={loading || busy !== ""}
                            title={tx("تصحيح سجل الحضور", "Correct attendance")}
                            aria-label={tx(`تصحيح حضور ${displayEmployeeName(row)} بتاريخ ${row.date}`, `Correct attendance for ${displayEmployeeName(row)} on ${row.date}`)}
                            onClick={() => {
                              setError("");
                              setCorrectionRow(row);
                            }}
                          >
                            <Edit3 size={14} aria-hidden="true" />
                          </button> : <span className="muted-text" title={tx("لا تملك صلاحية تصحيح الحضور", "Attendance correction permission required")}>—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {loading && <div className="hr-empty" aria-live="polite">{translate("جارٍ التحميل…")}</div>}
              {!loading && !error && !dailyRows.length && (
                <div className="hr-empty">{tx("لا يوجد موظفون مطابقون للفلاتر.", "No employees match the filters.")}</div>
              )}
            </div>
          </>
        )}

        {tab === "report" && (
          <>
            <div className="hr-ops-head">
              <div>
                <span>{tx("ملخص الفترة · متطابق مع السجل اليومي", "PERIOD SUMMARY · RECONCILED WITH DAILY LOG")}</span>
                <h3>{tx("ملخص الحضور للفترة", "Period Attendance Summary")}</h3>
                <p className="hr-helper-note">
                  {tx("انقر على أي صف لعرض التفاصيل اليومية.", "Click any row for daily details.")}
                </p>
              </div>
              <div className="hr-period-toolbar">
                <select
                  className="hr-period-preset-select"
                  aria-label={tx("اختيار فترة سريعة", "Quick period range")}
                  title={tx("اختيار فترة سريعة", "Quick period range")}
                  value={activePeriodPreset}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "this_month") setPeriodRange({ from: `${riyadhMonth()}-01`, to: today });
                    else if (value === "last_month") setPeriodRange(lastMonthBounds());
                    else if (value === "last_7") setPeriodRange({ from: shiftDays(today, -6), to: today });
                  }}
                >
                  <option value="this_month">{tx("هذا الشهر", "This month")}</option>
                  <option value="last_month">{tx("الشهر السابق", "Last month")}</option>
                  <option value="last_7">{tx("آخر 7 أيام", "Last 7 days")}</option>
                  {activePeriodPreset === "custom" && (
                    <option value="custom">{tx("فترة مخصصة", "Custom range")}</option>
                  )}
                </select>
                {selectedPeriodIds.length > 0 && (
                  <span className="hr-selection-pill" title={tx("الصفوف المحددة للطباعة والتصدير", "Selected rows for print & export")}>
                    <span>{tx(`محدد: ${selectedPeriodIds.length}`, `Selected: ${selectedPeriodIds.length}`)}</span>
                    <button
                      type="button"
                      className="hr-selection-clear"
                      title={tx("إلغاء التحديد", "Clear selection")}
                      aria-label={tx("إلغاء التحديد", "Clear selection")}
                      onClick={() => setSelectedPeriodIds([])}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                )}
                <div className="hr-period-icon-actions" role="group" aria-label={tx("خيارات الطباعة والتصدير", "Print and export actions")}>
                  <button
                    type="button"
                    className="hr-icon-action hr-icon-only"
                    disabled={loading || !!busy}
                    title={tx("طباعة مباشرة", "Print directly")}
                    aria-label={tx("طباعة مباشرة", "Print directly")}
                    onClick={() => void runReport("print", selectedPeriodRows)}
                  >
                    <Printer size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="hr-icon-action hr-icon-only"
                    disabled={loading || !!busy}
                    title={tx("معاينة التقرير", "Preview report")}
                    aria-label={tx("معاينة التقرير", "Preview report")}
                    onClick={() => void runReport("preview", selectedPeriodRows)}
                  >
                    <Eye size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="hr-icon-action hr-icon-only"
                    disabled={loading || !!busy}
                    title={tx("تصدير Excel", "Export Excel")}
                    aria-label={tx("تصدير Excel", "Export Excel")}
                    onClick={() => void runReport("excel", selectedPeriodRows)}
                  >
                    <FileSpreadsheet size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="hr-icon-action hr-icon-only"
                    disabled={loading || !!busy}
                    title={tx("تنزيل PDF", "Download PDF")}
                    aria-label={tx("تنزيل PDF", "Download PDF")}
                    onClick={() => void runReport("pdf", selectedPeriodRows)}
                  >
                    <FileDown size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>

            <div className="hr-report-sheet">
              <div className="hr-report-caption">
                <CalendarDays size={18} />
                <div>
                  <strong>{tx("ملخص الحضور للفترة", "Period Attendance Summary")}</strong>
                  <small dir="ltr">{periodRange.from} → {periodRange.to}</small>
                </div>
              </div>
              <div className="hr-table-wrap hr-period-table-wrap">
                <table className="hr-data-table hr-period-table">
                  <thead>
                    <tr>
                      <th className="hr-col-select hr-head-identity hr-no-export">
                        <input
                          type="checkbox"
                          className="hr-audit-select-checkbox"
                          aria-label={tx("تحديد كل الموظفين", "Select all employees")}
                          title={tx("تحديد الكل", "Select all")}
                          checked={summary.length > 0 && selectedPeriodIds.length === summary.length}
                          onChange={(event) =>
                            setSelectedPeriodIds(event.target.checked ? summary.map((item) => item.id) : [])
                          }
                        />
                      </th>
                      <th className="hr-col-num hr-head-identity">{isEn ? "#" : "م"}</th>
                      <th className="hr-col-employee hr-head-identity hr-group-end">{translate("الموظف")}</th>
                      <th className="hr-col-metric hr-head-punches" title={tx("مجموع أيام الحضور", "Total attended days")}>{tx("م أيام الحضور", "Attended")}</th>
                      <th className="hr-col-hours hr-head-hours" title={tx("مجموع ساعات العمل الإضافي", "Total overtime hours")}>{tx("م ساعات الإضافي", "Overtime")}</th>
                      <th className="hr-col-metric hr-head-punches" title={tx("مجموع أيام الغياب", "Total absent days")}>{tx("م أيام الغياب", "Absent")}</th>
                      <th className="hr-col-metric hr-head-punches hr-group-end" title={tx("مجموع أيام الاستئذان والإجازات", "Total leave & excused days")}>{tx("م أيام الاستئذان", "Leave/Excused")}</th>
                      <th
                        className="hr-col-adherence hr-head-meta"
                        title={tx(
                          "نسبة الالتزام = أيام الحضور المكتملة ÷ (أيام الحضور + الغياب + السجلات الناقصة)",
                          "Adherence % = Attended days ÷ (Attended + Absent + Incomplete)",
                        )}
                      >
                        {tx("نسبة الالتزام", "Adherence")}
                      </th>
                      <th className="hr-col-actions hr-head-meta hr-no-export" title={tx("التفاصيل اليومية", "Daily details")} aria-label={tx("تفاصيل", "Details")}>
                        {tx("تفاصيل", "Details")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((row, index) => {
                      const isSelected = selectedPeriodIds.includes(row.id);
                      const leaveAndExcused = row.leaveDays + row.excusedDays;
                      const leaveTooltip = leaveAndExcused > 0
                        ? tx(`إجازات: ${row.leaveDays} · استثناءات: ${row.excusedDays}`, `Leaves: ${row.leaveDays} · Excused: ${row.excusedDays}`)
                        : undefined;
                      return (
                        <tr
                          key={row.id}
                          className={`hr-period-row${isSelected ? " is-selected" : ""}`}
                          onClick={() => setDrilldownEmployee(row)}
                        >
                          <td className="hr-col-select hr-no-export" onClick={(event) => event.stopPropagation()}>
                            <input
                              type="checkbox"
                              className="hr-audit-select-checkbox"
                              aria-label={tx(`تحديد ${displayEmployeeName(row)}`, `Select ${displayEmployeeName(row)}`)}
                              checked={isSelected}
                              onChange={(event) =>
                                setSelectedPeriodIds((current) =>
                                  event.target.checked
                                    ? Array.from(new Set([...current, row.id]))
                                    : current.filter((id) => id !== row.id),
                                )
                              }
                            />
                          </td>
                          <td className="hr-col-num">{(index + 1).toLocaleString(intlLocale())}</td>
                          <td className="hr-employee-cell hr-col-employee hr-group-end" title={`${displayEmployeeName(row)}${sectionName(row) !== "—" ? ` — ${sectionName(row)}` : ""}`}>
                            <strong>{displayEmployeeName(row)}</strong>
                            <small>{sectionName(row)}</small>
                          </td>
                          <td className="hr-col-metric">
                            <b className={row.attendedDays > 0 ? "" : "hr-cell-empty"}>
                              {row.attendedDays > 0 ? row.attendedDays : "—"}
                            </b>
                          </td>
                          <td className={`hr-col-hours hr-hours-cell${row.overtimeMinutes > 0 ? " is-overtime" : " hr-cell-empty"}`}>
                            {row.overtimeMinutes > 0 ? (
                              <span dir="ltr" className="hr-ot-pill">{formatHM(row.overtimeMinutes)}</span>
                            ) : <span dir="ltr">—</span>}
                          </td>
                          <td className="hr-col-metric">
                            <b className={row.absentDays > 0 ? "hr-negative" : "hr-cell-empty"}>
                              {row.absentDays > 0 ? row.absentDays : "—"}
                            </b>
                          </td>
                          <td className="hr-col-metric hr-group-end" title={leaveTooltip}>
                            <b className={leaveAndExcused > 0 ? "" : "hr-cell-empty"}>
                              {leaveAndExcused > 0 ? leaveAndExcused : "—"}
                            </b>
                          </td>
                          <td className="hr-col-adherence">
                            <span
                              className={`hr-adherence-pill ${
                                row.adherenceRate == null
                                  ? "is-neutral"
                                  : row.adherenceRate >= 90
                                    ? "is-good"
                                    : row.adherenceRate >= 75
                                      ? "is-warn"
                                      : "is-low"
                              }`}
                            >
                              {row.adherenceRate == null ? "—" : `${row.adherenceRate}%`}
                            </span>
                          </td>
                          <td className="hr-col-actions hr-no-export" onClick={(event) => event.stopPropagation()}>
                            <button
                              type="button"
                              className="hr-icon-action hr-icon-only"
                              title={tx("عرض التفاصيل اليومية", "View daily details")}
                              aria-label={tx(`عرض تفاصيل ${displayEmployeeName(row)}`, `View details for ${displayEmployeeName(row)}`)}
                              onClick={() => setDrilldownEmployee(row)}
                            >
                              <ChevronLeft size={15} aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {loading && <div className="hr-empty" aria-live="polite">{translate("جارٍ التحميل…")}</div>}
                {!loading && !summary.length && (
                  <div className="hr-empty">{translate("لا توجد بيانات مطابقة للفلاتر.")}</div>
                )}
              </div>
            </div>

            {canCorrectAttendance
              ? <AttendanceWorkbook
                  month={activeMonth}
                  userId={userFilter}
                  sectionId={sectionFilter}
                  disabled={loading || !!busy}
                  onSaved={() => void load()}
                />
              : <p className="muted-text" role="note">{tx("إدخال وتصحيح السجل متاحان للمخولين فقط.", "Attendance entry and correction are restricted to authorized staff.")}</p>}
          </>
        )}

        {tab === "audit" && showExceptions && (
          <section className="hr-attendance-exceptions" aria-labelledby="hr-attendance-exceptions-title">
            <header>
              <div>
                <span>{tx("استثناء إداري", "ADMINISTRATIVE EXCEPTION")}</span>
                <h3 id="hr-attendance-exceptions-title">{tx("إعفاء يوم من تقييم الغياب", "Exempt a date from absence assessment")}</h3>
              </div>
              <span className="hr-exception-month">{activeMonth}</span>
            </header>
            <p className="hr-exception-explainer">
              {tx(
                "يستثني هذا الإجراء التاريخ من احتساب الغياب فقط. لا ينشئ حضورًا أو ساعات عمل أساسية أو إضافية؛ استخدم التصحيح الإداري لتسجيل ساعات عمل فعلية.",
                "This exception only excludes the date from absence assessment. It does not create attendance, basic hours, or overtime. Use administrative correction to record actual worked time.",
              )}
            </p>
            {exceptionError && (
              <div className="hr-policy-error" role="alert">
                <AlertTriangle size={16} />
                <span>{exceptionError}</span>
                <button type="button" disabled={exceptionsLoading} onClick={() => void loadExceptions()}>
                  {tx("إعادة المحاولة", "Retry")}
                </button>
              </div>
            )}
            <form className="hr-exception-form" onSubmit={(event) => void saveAttendanceException(event)}>
              <label>
                <span>{tx("الموظف", "Employee")}</span>
                <select
                  required
                  value={exceptionDraft.user_id}
                  onChange={(event) => setExceptionDraft({ ...exceptionDraft, user_id: event.target.value })}
                >
                  <option value="">{tx("اختر الموظف", "Select an employee")}</option>
                  {filteredEmployees.map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employeeName(employee)} — {sectionName(employee)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{tx("التاريخ المحاسبي", "Accounting date")}</span>
                <input
                  required
                  type="date"
                  min={monthFirstDate}
                  max={monthLastDate}
                  value={exceptionDraft.accounting_date}
                  onChange={(event) => setExceptionDraft({ ...exceptionDraft, accounting_date: event.target.value })}
                />
              </label>
              <label className="hr-exception-reason">
                <span>{tx("سبب الاستثناء", "Reason")}</span>
                <input
                  required
                  maxLength={500}
                  value={exceptionDraft.reason}
                  onChange={(event) => setExceptionDraft({ ...exceptionDraft, reason: event.target.value })}
                />
              </label>
              <button type="submit" className="hr-primary" disabled={busy === "attendance-exception" || exceptionsLoading || !filteredEmployees.length}>
                {busy === "attendance-exception" ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ الاستثناء", "Save exception")}
              </button>
            </form>
            <div className="hr-exception-list" aria-live="polite">
              {exceptionsLoading && !attendanceExceptions.length ? (
                <div className="hr-policy-skeleton">{tx("جارٍ تحميل الاستثناءات…", "Loading exceptions…")}</div>
              ) : !visibleExceptions.length ? (
                <p className="hr-exception-empty">{tx("لا توجد استثناءات لهذا الشهر والفلاتر الحالية.", "No exceptions for this month and current filters.")}</p>
              ) : (
                visibleExceptions.map((entry) => {
                  const emp = employees.find((item) => item.id === entry.user_id);
                  return (
                    <article className="hr-exception-row" key={entry.id}>
                      <div>
                        <strong>{emp ? employeeName(emp) : `${tx("موظف", "Employee")} ${entry.user_id}`}</strong>
                        <time dateTime={entry.accounting_date}>{entry.accounting_date}</time>
                      </div>
                      <p>
                        <span>{entry.reason}</span>
                        <small>{tx("أضيف بواسطة", "Created by")} #{entry.created_by} · {formatRiyadhDateTime(entry.created_at)}</small>
                      </p>
                      <button
                        type="button"
                        disabled={busy === `attendance-exception-${entry.id}`}
                        onClick={() => void deleteAttendanceException(entry)}
                      >
                        {busy === `attendance-exception-${entry.id}` ? tx("جارٍ الحذف…", "Removing…") : tx("حذف", "Remove")}
                      </button>
                    </article>
                  );
                })
              )}
            </div>
          </section>
        )}

        {tab === "violations" && (
          <>
            <div className="hr-ops-head">
              <div>
                <span>{translate("امتثال الموظفين")}</span>
                <h3>{translate("مخالفات الموظفين")}</h3>
                <p>{translate("سجل المخالفات وحالة اطلاع الموظف عليها.")}</p>
              </div>
              <button
                className="hr-primary"
                type="button"
                onClick={() => setViolationDraft({ user_id: userFilter, title: "", details: "" })}
              >
                <ShieldAlert size={17} /> {translate("إعطاء مخالفة")}
              </button>
            </div>
            <div className="hr-violations-grid">
              {violations.map((violation) => (
                <article className="hr-violation-card" key={violation.id}>
                  <div className="hr-violation-mark"><ShieldAlert size={20} /></div>
                  <div>
                    <div className="hr-violation-meta">
                      <strong>{employeeName(violation)}</strong>
                      <time>{formatRiyadhDateTime(violation.created_at)}</time>
                    </div>
                    <h4>{violation.title}</h4>
                    <p>{violation.details}</p>
                    <footer>
                      <span className={violation.acknowledged_at ? "seen" : "pending"}>
                        {violation.acknowledged_at
                          ? `${tx("تم الاطلاع", "Acknowledged")} ${formatRiyadhDateTime(violation.acknowledged_at)}`
                          : translate("بانتظار اطلاع الموظف")}
                      </span>
                      <button type="button" onClick={() => printViolation(violation)}>
                        <Printer size={15} /> {translate("طباعة المخالفة")}
                      </button>
                    </footer>
                  </div>
                </article>
              ))}
              {!loading && !violations.length && (
                <div className="hr-empty">{translate("لا توجد مخالفات مطابقة للفلاتر.")}</div>
              )}
            </div>
          </>
        )}
      </section>

      {drilldownEmployee && (
        <PeriodEmployeeDetailModal
          employee={drilldownEmployee}
          from={periodRange.from}
          to={periodRange.to}
          reloadVersion={drilldownVersion}
          onClose={() => setDrilldownEmployee(null)}
          onCorrect={(row) => { if (canCorrectAttendance) setCorrectionRow(row); }}
        />
      )}

      {canCorrectAttendance && correctionRow && (
        <AttendanceCorrectionModal
          row={correctionRow}
          initialRequestId={correctionRequestId}
          onClose={() => { setCorrectionRow(null); setCorrectionRequestId(undefined); }}
          onSaved={(message) => {
            setCorrectionRequestId(undefined);
            handleCorrectionSaved(message);
          }}
        />
      )}

      {violationDraft && (
        <div
          className="hr-modal-backdrop"
          onMouseDown={(event) => event.target === event.currentTarget && setViolationDraft(null)}
        >
          <form className="hr-modal hr-compact-modal" onSubmit={saveViolation}>
            <header>
              <div>
                <span>EMPLOYEE VIOLATION</span>
                <h3>{translate("إعطاء مخالفة")}</h3>
              </div>
              <button type="button" onClick={() => setViolationDraft(null)} aria-label={translate("إغلاق")}>
                <X />
              </button>
            </header>
            <div className="hr-form-grid hr-violation-form">
              <label>
                <span>{translate("الموظف")}</span>
                <select
                  required
                  value={violationDraft.user_id}
                  onChange={(event) => setViolationDraft({ ...violationDraft, user_id: event.target.value })}
                >
                  <option value="">{translate("اختر الموظف")}</option>
                  {employees.map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employeeName(employee)} — {sectionName(employee)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{translate("عنوان المخالفة")}</span>
                <input
                  required
                  maxLength={200}
                  value={violationDraft.title}
                  onChange={(event) => setViolationDraft({ ...violationDraft, title: event.target.value })}
                />
              </label>
              <label className="full">
                <span>{translate("تفاصيل المخالفة")}</span>
                <textarea
                  required
                  rows={5}
                  maxLength={5000}
                  value={violationDraft.details}
                  onChange={(event) => setViolationDraft({ ...violationDraft, details: event.target.value })}
                />
              </label>
            </div>
            <footer>
              <button className="hr-primary" disabled={busy === "violation"}>
                {busy === "violation" ? translate("جارٍ الحفظ…") : translate("تسجيل المخالفة")}
              </button>
              <button type="button" onClick={() => setViolationDraft(null)}>
                {translate("إلغاء")}
              </button>
            </footer>
          </form>
        </div>
      )}
    </>
  );
}
