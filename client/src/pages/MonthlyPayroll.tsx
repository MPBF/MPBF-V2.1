import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, Download, FileDown, MoreHorizontal, Printer, RefreshCw, ShieldCheck, Upload, Users, X } from "lucide-react";
import i18n, { intlLocale, localizedName } from "../i18n";
import { hrApi } from "../lib/hr-api";
import type { PayrollDay, PayrollDayStatus, PayrollEmployee, PayrollEntry, PayrollMonth, PayrollPayslip, PayrollPreview, PayrollTotals } from "../../../shared/payroll";
import "./monthly-payroll.css";

type DayRow = PayrollDay & { input: string; virtual: boolean };
const statuses: PayrollDayStatus[] = ["worked", "absent", "paid_leave", "unpaid_leave", "rest", "pending"];
const statusLabel = (status: PayrollDayStatus, ar: boolean) => ({
  worked: ar ? "عمل" : "Worked",
  absent: ar ? "غياب" : "Absent",
  paid_leave: ar ? "إجازة مدفوعة" : "Paid leave",
  unpaid_leave: ar ? "إجازة غير مدفوعة" : "Unpaid leave",
  rest: ar ? "راحة" : "Rest",
  pending: ar ? "قيد المراجعة" : "Pending",
}[status]);
const monthDays = (month: string) => {
  const [year, mm] = month.split("-").map(Number);
  return new Date(year, mm, 0).getDate();
};
const dateFor = (month: string, day: number) => `${month}-${String(day).padStart(2, "0")}`;
const zeroEntry = (userId: number): PayrollEntry => ({ userId, salary: "0", food: "0", other: "0", days: [] });
const cloneEntries = (entries: PayrollEntry[]) => entries.map((entry) => ({ ...entry, days: entry.days.map((day) => ({ ...day })) }));
const isArLanguage = () => (i18n.language || "en").toLowerCase().startsWith("ar");
const textForCurrentLanguage = (arabic: string, english: string) => isArLanguage() ? arabic : english;
const attendanceNote = (value: string, ar: boolean) => ar ? ({
  "Before employment": "قبل بدء العمل",
  "Future day": "يوم مستقبلي",
  "Incomplete or ongoing attendance; review required": "حضور غير مكتمل أو وردية مستمرة؛ تلزم المراجعة",
  "Overlapping attendance sessions": "جلسات حضور متداخلة",
  "Conflicting daily duration": "تعارض في مدة العمل اليومية",
  "Verified net attendance": "صافي حضور موثق",
  "Approved leave: choose paid or unpaid": "إجازة معتمدة: حدد مدفوعة أو غير مدفوعة",
  "No assigned shift": "لا توجد وردية مكلف بها",
  "Shift has not ended": "لم تنته الوردية بعد",
  "Approved leave has no reliable date range": "إجازة معتمدة دون فترة موثوقة",
  "Assigned shift ended without attendance": "انتهت الوردية المكلف بها دون حضور",
} as Record<string, string>)[value] || value : value;
const currentRiyadhMonth = () => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
};

function PayrollRowActions({ employee, ar, disabled, exportReason, onReview, onPrint, onDownload }: {
  employee: string;
  ar: boolean;
  disabled: boolean;
  exportReason: string;
  onReview: () => void;
  onPrint: () => void;
  onDownload: () => void;
}) {
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  const reasonId = useId();
  return <DropdownMenu.Root dir={ar ? "rtl" : "ltr"}>
    <DropdownMenu.Trigger asChild>
      <button type="button" className="mp-row-menu-trigger" aria-label={`${tx("إجراءات الموظف", "Actions for")} ${employee}`} aria-haspopup="menu">
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="mp-row-menu" align="end" sideOffset={5} collisionPadding={10}>
        <DropdownMenu.Label className="mp-row-menu-label">{employee}</DropdownMenu.Label>
        <DropdownMenu.Item className="mp-row-menu-item" onSelect={onReview}>
          {tx("مراجعة الأيام", "Review days")}
        </DropdownMenu.Item>
        <DropdownMenu.Separator className="mp-row-menu-separator" />
        <DropdownMenu.Item className="mp-row-menu-item" disabled={disabled} aria-describedby={exportReason ? reasonId : undefined} onSelect={onPrint}>
          <Printer size={15} aria-hidden="true" />{tx("طباعة قسيمة الراتب", "Print payslip")}
        </DropdownMenu.Item>
        <DropdownMenu.Item className="mp-row-menu-item" disabled={disabled} aria-describedby={exportReason ? reasonId : undefined} onSelect={onDownload}>
          <FileDown size={15} aria-hidden="true" />{tx("تنزيل قسيمة PDF", "Download payslip PDF")}
        </DropdownMenu.Item>
        {exportReason && <p id={reasonId} className="mp-row-menu-note">{exportReason}</p>}
        <DropdownMenu.Arrow className="mp-row-menu-arrow" />
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

export default function MonthlyPayroll({ canManage: managePermission, refreshToken, onDirtyChange }: {
  canManage: boolean; refreshToken?: number; onDirtyChange?: (dirty: boolean) => void;
}) {
  const ar = isArLanguage();
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  const [month, setMonth] = useState(currentRiyadhMonth);
  const [data, setData] = useState<PayrollMonth | null>(null);
  const canManage = managePermission && data?.status !== "approved";
  const [reopenReason, setReopenReason] = useState("");
  const [draft, setDraft] = useState<PayrollEntry[] | null>(null);
  const [preview, setPreview] = useState<PayrollPreview | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [addId, setAddId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [replaceManual, setReplaceManual] = useState(false);
  const [upload, setUpload] = useState<File | null>(null);
  const [dayInputs, setDayInputs] = useState<Record<string, string>>({});
  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestId = useRef(0);
  const currentMonth = useRef(month);
  const lastRefreshToken = useRef(refreshToken);
  const dirty = draft !== null;
  const protectedDraft = dirty || !!preview || Object.keys(dayInputs).length > 0;
  useEffect(() => {
    onDirtyChange?.(protectedDraft);
    return () => onDirtyChange?.(false);
  }, [protectedDraft, onDirtyChange]);

  useEffect(() => {
    if (!protectedDraft) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    const guardLink = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!link || link.getAttribute("href")?.startsWith("#")) return;
      if (!window.confirm(textForCurrentLanguage("لديك مسودة أو معاينة غير محفوظة. مغادرة المسير؟", "You have an unsaved draft or preview. Leave payroll?"))) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      document.removeEventListener("click", guardLink, true);
    };
  }, [protectedDraft]);

  const languageHeaders = () => ({ "Content-Type": "application/json", "Accept-Language": i18n.language || "en" });
  const fetchPayroll = useCallback(async (targetMonth: string, id: number) => {
    setLoading(true); setBusy(""); setError(""); setNotice(""); setData(null);
    try {
      const result = await hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}`, { headers: languageHeaders() });
      if (requestId.current !== id || currentMonth.current !== targetMonth) return;
      setData(result);
      setDraft(null); setPreview(null); setSelectedId(null); setDayInputs({}); setReopenReason("");
    } catch (cause) {
      if (requestId.current === id) setError((cause as Error).message || textForCurrentLanguage("تعذر تحميل مسير الرواتب.", "Could not load payroll."));
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = ++requestId.current;
    currentMonth.current = month;
    void fetchPayroll(month, id);
    return () => { requestId.current++; };
  }, [month, refreshNonce, fetchPayroll]);

  useEffect(() => {
    if (refreshToken === undefined || lastRefreshToken.current === refreshToken) return;
    lastRefreshToken.current = refreshToken;
    if (protectedDraft && !window.confirm(tx("لديك تعديلات غير محفوظة. تجاهلها وتحديث المسير؟", "You have unsaved changes. Discard them and refresh payroll?"))) return;
    setDraft(null); setPreview(null);
    setRefreshNonce((value) => value + 1);
  }, [refreshToken, protectedDraft, ar]);

  const number = useMemo(() => new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }), [ar]);
  const money = (value: string | number | undefined) => number.format(Number(value || 0));
  const employeeName = (person: PayrollEmployee) => {
    const fallback = person.username && (ar || !/[\u0600-\u06ff]/.test(person.username))
      ? person.username : `${tx("موظف", "Employee")} ${number.format(person.id)}`;
    return localizedName(person.nameAr, person.nameEn, fallback);
  };
  const peopleById = useMemo(() => new Map((data?.employees || []).map((person) => [person.id, person])), [data?.employees]);
  const entries = draft || preview?.entries || data?.entries || [];
  const totals = useMemo(() => {
    const values = Object.values(preview?.totals || data?.totals || {});
    const sum = (field: keyof PayrollTotals) => values.reduce((total, item) => total + Number(item[field] || 0), 0);
    const pending = sum("pending");
    return {
      overtimeMinutes: sum("overtimeMinutes"), deductionMinutes: sum("deductionMinutes"),
      overtime: sum("overtime"), deduction: sum("deduction"), net: sum("net"),
      pending, ready: values.length > 0 && values.every((item) => item.ready),
    };
  }, [data?.totals, preview?.totals]);
  const needsRecalc = dirty && !preview;
  const formatMinutes = (value: number) => `${number.format(Math.floor(value / 60))}:${String(Math.abs(value % 60)).padStart(2, "0")}`;
  const formatMinutesInput = (value: number) => `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.abs(value % 60)).padStart(2, "0")}`;

  const changeMonth = (next: string) => {
    if (!next || next === month) return;
    if (protectedDraft && !window.confirm(tx("لديك تعديلات غير محفوظة. هل تريد تجاهلها والانتقال إلى شهر آخر؟", "You have unsaved changes. Discard them and switch months?"))) return;
    requestId.current++;
    currentMonth.current = next;
    setDraft(null); setPreview(null); setSelectedId(null); setError(""); setMonth(next);
  };
  const ensureClean = () => {
    if (!dirty) return true;
    if (!window.confirm(tx("ستُهمل التعديلات غير المحفوظة قبل إنشاء المعاينة. متابعة؟", "Unsaved edits will be discarded before creating this preview. Continue?"))) return false;
    setDraft(null); setPreview(null); setSelectedId(null);
    return true;
  };
  const ensureDraft = () => {
    if (!data) return;
    setDraft((current) => current || cloneEntries(data.entries || []));
  };
  const updateEntry = (userId: number, update: (entry: PayrollEntry) => PayrollEntry) => {
    if (!canManage || busy || preview) return;
    ensureDraft();
    setDraft((current) => {
      const list = current || cloneEntries(data?.entries || []);
      const index = list.findIndex((entry) => entry.userId === userId);
      if (index < 0) {
        const profile = data?.salaryDefaults?.[String(userId)];
        const fresh: PayrollEntry = profile
          ? { userId, salary: profile.salary, food: profile.food, other: profile.other, days: [] }
          : zeroEntry(userId);
        return [...list, update(fresh)];
      }
      return list.map((entry, itemIndex) => itemIndex === index ? update(entry) : entry);
    });
    setPreview(null); setError("");
  };
  const openEmployee = (userId: number) => {
    if (dirty && selectedId !== null && selectedId !== userId && !window.confirm(tx("توجد تعديلات غير محفوظة. متابعة التحرير؟", "There are unsaved edits. Continue editing?"))) return;
    if (!dirty) setDraft(null);
    setSelectedId(userId);
  };
  const addEmployee = () => {
    const userId = Number(addId);
    if (!userId || entries.some((entry) => entry.userId === userId)) return;
    if (!canManage) return;
    updateEntry(userId, (entry) => entry);
    setSelectedId(userId); setAddId("");
  };

  const createPreview = async (kind: "attendance" | "manual") => {
    if (!canManage || !data || busy || (kind === "attendance" && !ensureClean())) return;
    if (kind === "manual" && !draft) {
      setError(tx("لا توجد تعديلات يدوية لمعاينتها.", "There are no manual changes to preview."));
      return;
    }
    const request = requestId.current;
    const requestMonth = month;
    setBusy("preview"); setError(""); setNotice(""); setPreview(null);
    try {
      const body = await hrApi<PayrollPreview>(`/payroll/${encodeURIComponent(month)}/preview`, {
        method: "POST", headers: languageHeaders(),
        body: JSON.stringify({ revision: data.revision, kind, ...(kind === "manual" ? { entries: draft } : { replaceManual }) }),
      });
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      setPreview(body);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر إنشاء المعاينة.", "Could not create preview."));
    } finally { if (requestId.current === request) setBusy(""); }
  };
  const createImportPreview = async () => {
    if (!canManage || !data || !upload || busy || !ensureClean()) return;
    const request = requestId.current;
    setBusy("import"); setError(""); setNotice(""); setPreview(null);
    const requestMonth = month;
    const form = new FormData();
    form.append("file", upload);
    form.append("revision", String(data.revision));
    try {
      const response = await fetch(`/api/hr/payroll/${encodeURIComponent(month)}/import-preview`, {
        method: "POST", credentials: "include", headers: { "Accept-Language": i18n.language || "en" }, body: form,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || tx("تعذر معاينة ملف Excel.", "Could not preview the Excel file."));
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      setPreview(result as PayrollPreview);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر معاينة ملف Excel.", "Could not preview the Excel file."));
    } finally { if (requestId.current === request) setBusy(""); }
  };
  const commitPreview = async () => {
    if (!canManage || !preview || busy) return;
    const request = requestId.current;
    setBusy("commit"); setError(""); setNotice("");
    const requestMonth = month;
    try {
      const saved = await hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(month)}/commit`, {
        method: "POST", headers: languageHeaders(), body: JSON.stringify({ previewId: preview.id }),
      });
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      setData(saved); setDraft(null); setPreview(null); setSelectedId(null); setUpload(null); setDayInputs({});
      setNotice(tx("تم حفظ مسير الرواتب.", "Payroll was saved."));
    } catch (cause) {
      // Keep the server-side preview ID intact: retrying the same confirmation is safe after a lost response.
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر حفظ المسير. يمكنك إعادة المحاولة بالمعاينة نفسها.", "Could not commit payroll. You can retry this same preview."));
    } finally { if (requestId.current === request) setBusy(""); }
  };
  const changeApproval = async (action: "approve" | "reopen") => {
    if (!data || busy || protectedDraft) return;
    if (action === "approve" && (!canManage || !totals.ready)) return;
    if (action === "reopen" && (!data.canReopen || !reopenReason.trim())) return;
    if (!window.confirm(action === "approve"
      ? tx("اعتماد المسير المحفوظ وإقفاله؟ ستُمنع جميع التعديلات حتى إعادة فتح مصرح بها.", "Approve and lock the saved payroll? All changes will be blocked until authorized reopening.")
      : tx("إعادة فتح المسير للتعديل مع تسجيل السبب؟", "Reopen payroll for editing and record the reason?"))) return;
    const request = requestId.current, targetMonth = month;
    setBusy(action); setError(""); setNotice("");
    try {
      const saved = await hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}/${action}`, {
        method: "POST", headers: languageHeaders(),
        body: JSON.stringify({ revision: data.revision, ...(action === "reopen" ? { reason: reopenReason.trim() } : {}) }),
      });
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      setData(saved); setReopenReason(""); setUpload(null);
      setNotice(action === "approve" ? tx("تم اعتماد المسير وإقفاله دون تغيير المبالغ.", "Payroll approved and locked without changing amounts.")
        : tx("أعيد فتح المسير وسُجل السبب.", "Payroll reopened and the reason was recorded."));
    } catch (cause) {
      if (requestId.current === request) setError((cause as Error).message);
    } finally { if (requestId.current === request) setBusy(""); }
  };
  const downloadTemplate = async () => {
    const request = requestId.current;
    const requestMonth = month;
    setBusy("template"); setError("");
    try {
      const response = await fetch(`/api/hr/payroll/${encodeURIComponent(month)}/template`, { credentials: "include", headers: languageHeaders() });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || tx("تعذر تنزيل النموذج.", "Could not download the template."));
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = `payroll-${month}.xlsx`; anchor.click(); URL.revokeObjectURL(url);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر تنزيل النموذج.", "Could not download the template."));
    } finally { if (requestId.current === request) setBusy(""); }
  };

  const exportSaved = async (kind: "print" | "pdf") => {
    if (busy || loading || protectedDraft || !data?.entries.length || data.revision < 1) return;
    const request = requestId.current, requestMonth = month;
    const language = isArLanguage() ? "ar" : "en";
    setBusy(kind); setError(""); setNotice("");
    try {
      const [saved, report] = await Promise.all([
        hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(requestMonth)}/report`, { headers: languageHeaders() }),
        import("../lib/payroll-report"),
      ]);
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      // The report always uses this fresh server snapshot, not displayed totals or drafts.
      setData(saved);
      if (kind === "print") await report.printPayrollReport(saved, language);
      else await report.downloadPayrollPdf(saved, language);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) {
        setError((cause as Error).message || textForCurrentLanguage("تعذر تجهيز كشف الرواتب.", "Could not prepare the payroll report."));
      }
    } finally { if (requestId.current === request) setBusy(""); }
  };

  const exportPayslip = async (userId: number, kind: "print" | "pdf") => {
    if (busy || loading || protectedDraft || !data || data.revision < 1 ||
      !data.entries.some(entry => entry.userId === userId)) return;
    const request = requestId.current, requestMonth = month;
    const language = isArLanguage() ? "ar" : "en";
    setBusy(`payslip-${kind}-${userId}`); setError(""); setNotice("");
    try {
      const [saved, report] = await Promise.all([
        hrApi<PayrollPayslip>(`/payroll/${encodeURIComponent(requestMonth)}/payslips/${userId}`, { headers: languageHeaders() }),
        import("../lib/payroll-report"),
      ]);
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      if (kind === "print") await report.printPayrollPayslip(saved, language);
      else await report.downloadPayrollPayslipPdf(saved, language);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) {
        setError((cause as Error).message || textForCurrentLanguage("تعذر تجهيز قسيمة الراتب.", "Could not prepare the payslip."));
      }
    } finally { if (requestId.current === request) setBusy(""); }
  };

  const selectedEntry = selectedId === null ? null : entries.find((entry) => entry.userId === selectedId) || zeroEntry(selectedId);
  const selectedEmployee = selectedId === null ? null : peopleById.get(selectedId) || { id: selectedId, nameAr: null, nameEn: null, username: null };
  const displayRaw = (raw: string): string => {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return raw || "—"; }
    const labels: Record<string, string> = {
      userId: tx("معرّف الموظف", "Employee ID"), salary: tx("الراتب الأساسي", "Base salary"),
      food: tx("بدل الطعام", "Food allowance"), other: tx("البدل الشهري الآخر", "Other monthly allowance"), days: tx("الأيام التاريخية المحتفظ بها", "Retained historical days"),
      monthlySummary: tx("ملخص الشهر", "Monthly summary"), overtimeHours: tx("ساعات الإضافي", "Overtime hours"), absenceDays: tx("أيام الغياب", "Absence days"),
      calculationVersion: tx("قاعدة خصم الغياب", "Absence deduction basis"),
      date: tx("التاريخ", "Date"), status: tx("الحالة", "Status"),
      minutes: tx("الدقائق", "Minutes"), source: tx("المصدر", "Source"),
      note: tx("الملاحظة", "Note"),
      scheduled: tx("يوم عمل مكلف به", "Assigned workday"),
    };
    const renderValue = (value: unknown, key?: string): string => {
      if (key === "calculationVersion") return value === 2 ? tx("الأساسي وجميع البدلات", "Base and all allowances") : tx("الأساسي فقط (تاريخي)", "Base only (historical)");
      if (key === "status" && typeof value === "string" && statuses.includes(value as PayrollDayStatus)) return statusLabel(value as PayrollDayStatus, ar);
      if (key === "source" && typeof value === "string") return value === "attendance" ? tx("حضور", "Attendance") : value === "import" ? tx("استيراد", "Import") : tx("يدوي", "Manual");
      if (key === "note" && typeof value === "string") return attendanceNote(value, ar);
      if (key === "minutes") {
        if (value === null || value === undefined) return tx("غير محدد", "Not specified");
        const minutes = Number(value);
        return `${number.format(minutes)} ${tx("دقيقة", "min")} (${formatMinutes(minutes)})`;
      }
      if (Array.isArray(value)) return value.map((item) => renderValue(item)).join("\n");
      if (value && typeof value === "object") {
        return Object.entries(value as Record<string, unknown>)
          .filter(([field]) => !(field === "days" && "monthlySummary" in (value as Record<string, unknown>)))
          .map(([field, fieldValue]) => `${labels[field] || tx("بيانات", "Data")}: ${renderValue(fieldValue, field)}`)
          .join("\n");
      }
      if (value === null || value === undefined || value === "") return "—";
      if (key === "salary" || key === "food" || key === "other") return money(String(value));
      if (key === "overtimeHours") return `${number.format(Number(value))} ${tx("ساعة", "hours")}`;
      if (key === "absenceDays") return `${number.format(Number(value))} ${tx("يوم", "days")}`;
      if (typeof value === "boolean") return value ? tx("نعم", "Yes") : tx("لا", "No");
      return String(value);
    };
    return renderValue(parsed);
  };
  const dayRows: DayRow[] = selectedEntry ? Array.from({ length: monthDays(month) }, (_, index) => {
    const date = dateFor(month, index + 1);
    const day = selectedEntry.days.find((item) => item.date === date) || { date, status: "pending" as const, minutes: null, source: "manual" as const, note: "" };
    const stored = selectedEntry.days.find((item) => item.date === date);
    const key = `${month}-${selectedId}-${date}`;
    return { ...day, virtual: !stored, input: dayInputs[key] ?? (day.minutes === null ? "" : formatMinutesInput(day.minutes)) };
  }) : [];
  const changeDay = (userId: number, date: string, patch: Partial<PayrollDay>) => {
    updateEntry(userId, (entry) => {
      const existing = entry.days.find((day) => day.date === date);
      const day: PayrollDay = { date, status: "pending", minutes: null, note: "", ...existing, ...patch, source: "manual" };
      if (day.status === "pending") day.minutes = null;
      else if (day.status !== "worked") day.minutes = 0;
      return { ...entry, days: [...entry.days.filter((item) => item.date !== date), day].sort((a, b) => a.date.localeCompare(b.date)) };
    });
  };
  const parseMinutes = (value: string): number | null | undefined => {
    const input = value.trim();
    if (!input) return null;
    if (/^\d{1,3}:\d{1,2}$/.test(input)) {
      const [hours, minutes] = input.split(":").map(Number);
      if (minutes > 59 || hours > 24 || (hours === 24 && minutes !== 0)) return undefined;
      return hours * 60 + minutes;
    }
    if (/^\d+$/.test(input)) {
      const minutes = Number(input);
      return minutes <= 1440 ? minutes : undefined;
    }
    return undefined;
  };
  const validateAndPreviewManual = () => {
    if (!draft) return;
    const invalidSummary = draft.some(entry => {
      const summary = entry.monthlySummary;
      return !!summary && (!Number.isFinite(summary.overtimeHours) || summary.overtimeHours < 0 || summary.overtimeHours > 744 ||
        Math.abs(summary.overtimeHours * 100 - Math.round(summary.overtimeHours * 100)) > 1e-8 ||
        !Number.isFinite(summary.absenceDays) || summary.absenceDays < 0 || summary.absenceDays > 30 ||
        Math.abs(summary.absenceDays * 100 - Math.round(summary.absenceDays * 100)) > 1e-8);
    });
    if (invalidSummary) {
      setError(tx("يجب أن تكون ساعات الإضافي بين 0 و744 وأيام الغياب بين 0 و30، وبحد أقصى منزلتين عشريتين لكليهما.", "Overtime must be 0–744 hours and absence 0–30 days, with at most two decimal places for both."));
      return;
    }
    const invalidInput = draft.some(entry => !entry.monthlySummary && entry.days.some(day => {
      const raw = dayInputs[`${month}-${entry.userId}-${day.date}`];
      return day.status === "worked" && raw !== undefined && (parseMinutes(raw) === null || parseMinutes(raw) === undefined);
    }));
    if (invalidInput) {
      setError(tx("أدخل مدة عمل صحيحة من 0 إلى 1440 دقيقة بصيغة س:د أو بالدقائق.", "Enter valid worked time from 0 to 1440 minutes as HH:mm or minutes."));
      return;
    }
    for (const entry of draft) {
      if (entry.monthlySummary) continue;
      for (const day of entry.days) {
        if (day.status === "worked" && (day.minutes === null || day.minutes < 0 || day.minutes > 1440)) {
          setSelectedId(entry.userId);
          setError(tx(`أدخل دقائق العمل من 0 إلى 1440 بتاريخ ${day.date}.`, `Enter worked minutes from 0 to 1440 for ${day.date}.`));
          return;
        }
        if (day.source === "manual" && !day.note.trim()) {
          setSelectedId(entry.userId);
          setError(tx(`أضف ملاحظة للتعديل اليدوي بتاريخ ${day.date}.`, `Add a note for the manual edit on ${day.date}.`));
          return;
        }
      }
    }
    void createPreview("manual");
  };

  return <div className="monthly-payroll" dir={ar ? "rtl" : "ltr"}>
    <header className="mp-toolbar">
      <div className="mp-heading">
        <span className="mp-eyebrow">{tx("الموارد البشرية · الرواتب", "HUMAN RESOURCES · PAYROLL")}</span>
        <h2>{tx("مسير الرواتب الشهري", "Monthly payroll")}</h2>
        <p>{tx("مراجعة الأجر والحضور قبل اعتماد المسير.", "Review salary and attendance before committing this payroll.")}</p>
      </div>
      <div className="mp-toolbar-actions">
        <label className="mp-field">{tx("الشهر", "Payroll month")}<input aria-label={tx("شهر مسير الرواتب", "Payroll month")} className="mp-month" type="month" value={month} disabled={busy === "commit" || busy === "print" || busy === "pdf"} onChange={(event) => changeMonth(event.target.value)} /></label>
        <button type="button" className="mp-btn" disabled={loading || !!busy} onClick={() => {
          if (protectedDraft && !window.confirm(tx("تجاهل التعديلات غير المحفوظة وتحديث المسير؟", "Discard unsaved changes and refresh payroll?"))) return;
          setDraft(null); setPreview(null); setRefreshNonce((value) => value + 1);
        }}><RefreshCw size={15} />{tx("تحديث", "Refresh")}</button>
        <button type="button" className="mp-btn soft" disabled={busy === "template"} onClick={() => void downloadTemplate()}><Download size={15} />{busy === "template" ? tx("جارٍ التنزيل…", "Downloading…") : tx("نموذج Excel", "Excel template")}</button>
        <button type="button" className="mp-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1} onClick={() => void exportSaved("print")}><Printer size={15} />{busy === "print" ? tx("جارٍ التجهيز…", "Preparing…") : tx("طباعة المسير المحفوظ", "Print saved payroll")}</button>
        <button type="button" className="mp-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1} onClick={() => void exportSaved("pdf")}><FileDown size={15} />{busy === "pdf" ? tx("جارٍ التجهيز…", "Preparing…") : tx("تنزيل PDF", "Download PDF")}</button>
      </div>
    </header>
    {protectedDraft && <p className="mp-policy">{tx("احفظ التعديلات أو ألغِ المعاينة قبل طباعة المسير المحفوظ أو تنزيله.", "Save edits or cancel the preview before printing or downloading saved payroll.")}</p>}

    <div className="mp-policy" aria-label={tx("قواعد الاحتساب", "Calculation rules")}>
      <ShieldCheck size={17} />
      <strong>{tx("قواعد الاحتساب", "Calculation basis")}</strong>
      <span>{tx("خصم الغياب v2 = (الأساسي + البدلات) ÷ 30 × أيام الغياب", "Absence deduction v2 = (base + allowances) ÷ 30 × absence days")}</span>
      <span>{tx("خصم v1 التاريخي = الأساسي ÷ 30 × أيام الغياب", "Historical v1 deduction = base ÷ 30 × absence days")}</span>
      <span>{tx("الإضافي = الأساسي ÷ 30 ÷ 8 × الساعات × 1.5", "Overtime = base ÷ 30 ÷ 8 × hours × 1.5")}</span>
      <span>{tx("المعاينة الصريحة وحدها تعيد الحساب · قيد المراجعة ليس نهائيًا", "Only an explicit preview recalculates · pending is not final")}</span>
    </div>
    {error && <div className="mp-alert error" role="alert">{error}</div>}
    {notice && <div className="mp-alert success" role="status">{notice}</div>}
    {needsRecalc && <div className="mp-alert warning" role="status">{tx("توجد مسودة غير محفوظة؛ قيم الإضافي والخصم والصافي والجاهزية أدناه تخص آخر نسخة محفوظة. أنشئ معاينة لإعادة الحساب.", "Unsaved draft: overtime, deduction, net, and readiness below are from the last saved revision. Create a preview to recalculate.")}</div>}

    {canManage && data && <section className="mp-section" aria-label={tx("إجراءات المسير", "Payroll actions")}>
      <div className="mp-section-head"><div><span className="mp-eyebrow">{tx("مصدر البيانات", "DATA SOURCE")}</span><h3>{tx("إنشاء معاينة للمراجعة", "Create a review preview")}</h3><p>{tx("لا تُحفظ أي تغييرات حتى تأكيد المعاينة صراحةً.", "Nothing is saved until you explicitly confirm the preview.")}</p></div></div>
      <div className="mp-add-row">
        <button type="button" className="mp-btn primary" disabled={!!busy || loading} onClick={() => void createPreview("attendance")}><RefreshCw size={15} />{busy === "preview" ? tx("جارٍ إعداد المعاينة…", "Preparing preview…") : tx("معاينة الحضور الفعلي", "Preview actual attendance")}</button>
        <label className="mp-field" style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 40 }}><input type="checkbox" checked={replaceManual} onChange={(event) => setReplaceManual(event.target.checked)} />{tx("استبدال الأيام اليدوية/المستوردة", "Replace manual/import days")}</label>
        <button type="button" className="mp-btn" disabled={!draft || !!busy || loading} onClick={validateAndPreviewManual}><Check size={15} />{tx("معاينة الإدخال اليدوي", "Preview manual draft")}</button>
        <label className="mp-field" style={{ flex: "1 1 220px" }}>{tx("ملف Excel", "Excel file")}<input aria-label={tx("ملف Excel للاستيراد", "Excel import file")} type="file" accept=".xlsx" onChange={(event) => { setUpload(event.target.files?.[0] || null); setPreview(null); }} /><small>{tx("ثلاثة أعمدة بالترتيب فقط: المستخدم، إجمالي ساعات الإضافي، إجمالي أيام الغياب. يُسمح بكسور الأيام حتى منزلتين عشريتين.", "Exactly three columns, in order: user, total overtime hours, total absence days. Fractional days are allowed to two decimal places.")}</small></label>
        <button type="button" className="mp-btn" disabled={!upload || !!busy || loading} onClick={() => void createImportPreview()}><Upload size={15} />{busy === "import" ? tx("جارٍ الفحص…", "Validating…") : tx("معاينة الاستيراد", "Preview import")}</button>
      </div>
    </section>}

    <section className="mp-summary" aria-label={tx("ملخص المسير", "Payroll summary")}>
      <div className="mp-section-head">
        <div><span className="mp-eyebrow">{tx("كشف شهري", "MONTHLY REGISTER")}</span><h3>{tx("ملخص الرواتب", "Salary register")}</h3><p>{data ? `${tx("المراجعة", "Revision")} ${number.format(data.revision)} · ${number.format(entries.length)} ${tx("موظفًا", "employees")}` : tx("بيانات مالية سرية — الوصول وفق الصلاحيات.", "Confidential financial data — access is permission controlled.")}</p></div>
        <div className={`mp-ready ${totals.ready && !needsRecalc ? "yes" : "no"}`} aria-live="polite">{totals.ready && !needsRecalc ? <Check size={14} /> : <ShieldCheck size={14} />}{needsRecalc ? tx("مسودة غير نهائية", "Unsaved · not final") : preview ? tx("معاينة غير معتمدة", "Preview · not committed") : totals.ready ? tx("المسير جاهز", "Ready") : `${number.format(totals.pending)} ${tx("قيد المراجعة · غير نهائي", "pending · not final")}`}</div>
      </div>
      {loading ? <div aria-label={tx("جارٍ تحميل بيانات الرواتب", "Loading payroll")}><div className="mp-skeleton" /><div className="mp-skeleton" /><div className="mp-skeleton" /></div> : !data ? <div className="mp-empty">{tx("تعذر إظهار بيانات الشهر. استخدم التحديث لإعادة المحاولة.", "Payroll could not be shown. Refresh to try again.")}</div> : <>
        <div className="mp-total-strip">
          <div className="mp-total"><span>{tx("إجمالي الأساسي", "Base salary total")}</span><strong className="mp-money">{money(entries.reduce((sum, entry) => sum + Number(entry.salary || 0), 0))}</strong></div>
          <div className="mp-total"><span>{tx("إجمالي بدل الطعام", "Food allowance total")}</span><strong className="mp-money">{money(entries.reduce((sum, entry) => sum + Number(entry.food || 0), 0))}</strong></div>
          <div className="mp-total"><span>{tx("إجمالي البدلات الأخرى", "Other allowances total")}</span><strong className="mp-money">{money(entries.reduce((sum, entry) => sum + Number(entry.other || 0), 0))}</strong></div>
          <div className="mp-total"><span>{tx("إجمالي ساعات الإضافي", "Total overtime hours")}</span><strong>{needsRecalc ? "—" : number.format(totals.overtimeMinutes / 60)}</strong></div>
          <div className="mp-total"><span>{tx("قيمة الإضافي", "Overtime value")}</span><strong className="mp-money">{needsRecalc ? "—" : money(totals.overtime)}</strong></div>
          <div className="mp-total"><span>{tx("إجمالي أيام الغياب والنقص", "Total absence/shortfall days")}</span><strong>{needsRecalc ? "—" : number.format(totals.deductionMinutes / 480)}</strong></div>
          <div className="mp-total"><span>{tx("قيمة الخصم", "Deduction value")}</span><strong className="mp-money">{needsRecalc ? "—" : money(totals.deduction)}</strong></div>
          <div className="mp-total"><span>{tx("صافي الرواتب", "Net payroll")}</span><strong className="mp-money">{needsRecalc ? "—" : money(totals.net)}</strong></div>
          <div className="mp-total"><span>{tx("أيام معلّقة", "Pending days")}</span><strong>{needsRecalc ? "—" : number.format(totals.pending)}</strong></div>
        </div>
        <div className="mp-table-scroll" role="region" aria-label={tx("جدول الرواتب", "Payroll table")} aria-describedby="mp-table-scroll-hint" tabIndex={0}>
          <p id="mp-table-scroll-hint" className="mp-scroll-hint">{tx("مرّر أفقيًا لعرض بقية الأعمدة. يمكن استخدام الأسهم بعد تحديد الجدول.", "Scroll horizontally to view the remaining columns. Use the arrow keys when the table region is focused.")}</p>
          <table className="mp-table">
            <colgroup span={1} /><colgroup span={3} /><colgroup span={2} /><colgroup span={2} /><colgroup span={1} /><colgroup span={1} /><colgroup span={1} />
            <thead>
              <tr className="mp-group-row">
                <th id="mp-h-employee" className="mp-employee-col" scope="col" rowSpan={2}>{tx("الموظف", "Employee")}</th>
                <th id="mp-h-salary-group" scope="colgroup" colSpan={3}>{tx("الراتب والبدلات", "Salary & allowances")}</th>
                <th id="mp-h-overtime-group" scope="colgroup" colSpan={2}>{tx("الإضافي", "Overtime")}</th>
                <th id="mp-h-absence-group" scope="colgroup" colSpan={2}>{tx("الغياب والخصم", "Absence & deduction")}</th>
                <th id="mp-h-net" className="mp-net-cell" scope="col" rowSpan={2}>{tx("الصافي", "Net")}</th>
                <th id="mp-h-status" scope="col" rowSpan={2}>{tx("الحالة", "Status")}</th>
                <th id="mp-h-actions" scope="col" rowSpan={2}>{tx("الإجراءات", "Actions")}</th>
              </tr>
              <tr className="mp-subhead-row">
                <th id="mp-h-basic" scope="col" headers="mp-h-salary-group">{tx("الأساسي", "Basic")}</th>
                <th id="mp-h-food" scope="col" headers="mp-h-salary-group">{tx("بدل الطعام", "Food allowance")}</th>
                <th id="mp-h-other" scope="col" headers="mp-h-salary-group">{tx("بدلات أخرى", "Other allowances")}</th>
                <th id="mp-h-overtime-hours" scope="col" headers="mp-h-overtime-group">{tx("الساعات", "Hours")}</th>
                <th id="mp-h-overtime-value" scope="col" headers="mp-h-overtime-group">{tx("القيمة", "Value")}</th>
                <th id="mp-h-absence-days" scope="col" headers="mp-h-absence-group">{tx("الأيام", "Days")}</th>
                <th id="mp-h-absence-value" scope="col" headers="mp-h-absence-group">{tx("القيمة", "Value")}</th>
              </tr>
            </thead>
            <tbody>{entries.map((entry) => {
              const person = peopleById.get(entry.userId) || { id: entry.userId, nameAr: null, nameEn: null, username: null };
              const entryTotals = (preview?.totals || data.totals)[String(entry.userId)];
              const ready = !needsRecalc && !!entryTotals?.ready;
              const name = employeeName(person);
              const noSavedEmployee = !data.entries.some(savedEntry => savedEntry.userId === entry.userId);
              const exportReason = preview
                ? tx("القسائم لا تُصدر من معاينة غير محفوظة. أغلق المعاينة أو احفظها أولًا.", "Payslips cannot be exported from an uncommitted preview. Close or commit the preview first.")
                : protectedDraft
                  ? tx("القسائم لا تُصدر من مسودة غير محفوظة. احفظ المسودة أو ألغِ التعديلات أولًا.", "Payslips cannot be exported from an unsaved draft. Save the draft or discard edits first.")
                  : data.revision < 1 || noSavedEmployee
                    ? tx("لا توجد نسخة محفوظة من قسيمة هذا الموظف بعد.", "There is no saved payslip for this employee yet.")
                    : "";
              return <tr key={entry.userId}>
                <th className="mp-employee-col mp-employee-cell" scope="row" id={`mp-row-${entry.userId}`} headers="mp-h-employee"><span className="mp-name">{name}</span><small className="mp-sub">ID {number.format(entry.userId)}</small></th>
                <td className="mp-numeric" headers="mp-h-salary-group mp-h-basic"><span className="mp-money">{money(entry.salary)}</span></td>
                <td className="mp-numeric" headers="mp-h-salary-group mp-h-food"><span className="mp-money">{money(entry.food)}</span></td>
                <td className="mp-numeric" headers="mp-h-salary-group mp-h-other"><span className="mp-money">{money(entry.other || "0")}</span></td>
                <td className="mp-numeric" headers="mp-h-overtime-group mp-h-overtime-hours">{needsRecalc ? "—" : number.format((entryTotals?.overtimeMinutes || 0) / 60)}</td>
                <td className="mp-numeric" headers="mp-h-overtime-group mp-h-overtime-value"><span className="mp-money">{needsRecalc ? "—" : money(entryTotals?.overtime)}</span></td>
                <td className="mp-numeric" headers="mp-h-absence-group mp-h-absence-days">{needsRecalc ? "—" : number.format((entryTotals?.deductionMinutes || 0) / 480)}</td>
                <td className="mp-numeric" headers="mp-h-absence-group mp-h-absence-value"><span className="mp-money">{needsRecalc ? "—" : money(entryTotals?.deduction)}</span></td>
                <td className="mp-numeric mp-net-cell" headers="mp-h-net"><strong className="mp-money">{needsRecalc ? "—" : money(entryTotals?.net)}</strong></td>
                <td headers="mp-h-status"><span className={`mp-ready ${ready ? "yes" : "no"}`}>{needsRecalc ? tx("تحتاج معاينة", "Preview needed") : ready ? tx("جاهز", "Ready") : `${number.format(entryTotals?.pending || 0)} ${tx("معلّق", "pending")}`}</span></td>
                <td className="mp-actions-cell" headers="mp-h-actions"><PayrollRowActions
                  employee={name}
                  ar={ar}
                  disabled={loading || !!busy || protectedDraft || data.revision < 1 || noSavedEmployee}
                  exportReason={exportReason}
                  onReview={() => openEmployee(entry.userId)}
                  onPrint={() => void exportPayslip(entry.userId, "print")}
                  onDownload={() => void exportPayslip(entry.userId, "pdf")}
                /></td>
              </tr>;
            })}</tbody>
          </table>
          {!entries.length && <div className="mp-empty"><Users size={20} style={{ verticalAlign: "middle", marginInlineEnd: 7 }} />{tx("لا توجد بنود محفوظة لهذا الشهر. أضف موظفًا أو أنشئ معاينة حضور.", "No saved entries for this month. Add an employee or preview attendance.")}</div>}
        </div>
        {canManage && <div className="mp-add-row">
          <label className="mp-field">{tx("إضافة موظف من القائمة", "Add employee from roster")}
            <select aria-label={tx("اختر موظفًا من قائمة الموظفين", "Select an employee from the roster")} value={addId} onChange={(event) => setAddId(event.target.value)}><option value="">{tx("اختر موظفًا", "Select employee")}</option>{(data?.employees || []).filter((person) => !entries.some((entry) => entry.userId === person.id)).map((person) => <option key={person.id} value={person.id}>{employeeName(person)} · ID {number.format(person.id)}</option>)}</select>
          </label><button type="button" className="mp-btn soft" disabled={!addId || !!busy || !!preview} onClick={addEmployee}><Users size={15} />{tx("إضافة للمسودة", "Add to draft")}</button>
        </div>}
      </>}
    </section>

    {data && <section className="mp-section mp-panel" aria-label={tx("اعتماد المسير وسجل المراجعات", "Payroll approval and review history")}>
      <div className="mp-section-head">
        <div><h3>{data.status === "approved" ? tx("معتمد ومقفل", "Approved and locked") : tx("مسودة مالية مفتوحة", "Open financial draft")}</h3>
          <p>{tx("الحفظ لا يعتمد المسير تلقائيًا. الاعتماد يشترط اكتمال كل البنود المحفوظة، ولا يغيّر الحضور أو المبالغ.", "Saving never approves payroll automatically. Approval requires every saved entry to be complete and changes neither attendance nor amounts.")}</p>
        </div>
        {canManage && <button type="button" className="mp-btn primary" disabled={!!busy || protectedDraft || !totals.ready || !data.entries.length} onClick={() => void changeApproval("approve")}>
          <ShieldCheck size={15} />{busy === "approve" ? tx("جارٍ الاعتماد…", "Approving…") : tx("اعتماد وإقفال المسير", "Approve and lock payroll")}
        </button>}
        {data.status === "approved" && data.canReopen && <div className="mp-actions">
          <label className="mp-field">{tx("سبب إعادة الفتح الإلزامي", "Required reopening reason")}
            <input maxLength={1000} value={reopenReason} disabled={!!busy} onChange={event => setReopenReason(event.target.value)} />
          </label>
          <button type="button" className="mp-btn" disabled={!!busy || !reopenReason.trim()} onClick={() => void changeApproval("reopen")}>{tx("إعادة فتح مصرح بها", "Authorized reopening")}</button>
        </div>}
      </div>
      <details className="mp-preview-body">
        <summary>{tx("سجل المراجعات المالية", "Financial review history")} ({number.format(data.reviews?.length || 0)})</summary>
        <p>{tx("يبدأ السجل من تفعيل هذه الميزة؛ لا يعيد إنشاء المراجعات التاريخية السابقة.", "History starts when this feature is enabled; earlier revisions are not reconstructed.")}</p>
        {[...(data.reviews || [])].reverse().map(review => <details key={review.id} className="mp-change">
          <summary>{tx("مراجعة", "Revision")} {number.format(review.revision)} · {review.action === "save" ? tx("حفظ", "Saved") : review.action === "approve" ? tx("اعتماد وإقفال", "Approved and locked") : tx("إعادة فتح", "Reopened")} · {tx("المستخدم", "User")} {number.format(review.actorId)} · {new Intl.DateTimeFormat(intlLocale(), { calendar: "gregory", dateStyle: "medium", timeStyle: "short" }).format(new Date(review.createdAt))}</summary>
          {review.reason && <p>{tx("السبب", "Reason")}: {review.reason}</p>}
          <p>{tx("صافي الرواتب المسجل", "Recorded net payroll")}: {money(Object.values(review.totals).reduce((sum, total) => sum + Number(total.net), 0))}</p>
          <pre style={{ whiteSpace: "pre-wrap" }}>{displayRaw(JSON.stringify(review.entries))}</pre>
        </details>)}
      </details>
    </section>}

    {selectedEntry && selectedEmployee && <section className="mp-detail" aria-label={`${tx("تفاصيل الموظف", "Employee details")}: ${employeeName(selectedEmployee)}`}>
      <div className="mp-section-head">
        <div><span className="mp-eyebrow">{tx("تفاصيل البند", "ENTRY DETAIL")}</span><h3>{employeeName(selectedEmployee)}</h3><p>{tx("التغييرات اليومية لا تعدل سجل الحضور الأصلي.", "Daily edits never modify the original attendance record.")}</p></div>
        <button type="button" className="mp-btn" onClick={() => { setSelectedId(null); }}>{tx("إغلاق التفاصيل", "Close details")} <X size={14} /></button>
      </div>
      <fieldset className="mp-detail-content" disabled={!canManage || !!busy || !!preview}>
        {preview && <p>{tx("أكد حفظ المعاينة أو أغلقها قبل تعديل البيانات.", "Commit or close the preview before editing entries.")}</p>}
        <div className="mp-employee-fields">
          <label className="mp-field">{tx("الراتب الأساسي الشهري", "Monthly base salary")}<input aria-label={tx("الراتب الأساسي الشهري", "Monthly base salary")} type="number" min="0" step="0.01" disabled={!canManage} value={selectedEntry.salary} onChange={(event) => updateEntry(selectedId!, (entry) => ({ ...entry, salary: event.target.value }))} /></label>
          <label className="mp-field">{tx("بدل الطعام الشهري الثابت", "Fixed monthly food allowance")}<input aria-label={tx("بدل الطعام الشهري الثابت", "Fixed monthly food allowance")} type="number" min="0" step="0.01" disabled={!canManage} value={selectedEntry.food} onChange={(event) => updateEntry(selectedId!, (entry) => ({ ...entry, food: event.target.value }))} /></label>
          <label className="mp-field">{tx("البدل الشهري الآخر الثابت", "Fixed other monthly allowance")}<input aria-label={tx("البدل الشهري الآخر الثابت", "Fixed other monthly allowance")} type="number" min="0" step="0.01" disabled={!canManage} value={selectedEntry.other ?? "0"} onChange={(event) => updateEntry(selectedId!, (entry) => ({ ...entry, other: event.target.value }))} /></label>
        </div>
        {selectedEntry.monthlySummary ? <>
          <div className="mp-section-head" style={{ paddingInline: 0, borderTop: "1px solid var(--mp-line)" }}>
            <div><h3>{tx("ملخص ساعات الشهر", "Monthly hours summary")}</h3>
              <p>{tx("هذا الملخص هو مصدر الاحتساب الفعّال. الأيام التاريخية المحتفظ بها لا تُعرض ولا تدخل في هذا التفصيل.", "This summary is the active calculation source. Retained historical daily records are hidden and are not shown as payable detail.")}</p></div>
          </div>
          <div className="mp-employee-fields">
            <label className="mp-field">{tx("إجمالي ساعات الإضافي", "Total overtime hours")}
              <input aria-label={tx("إجمالي ساعات الإضافي", "Total overtime hours")} type="number" min="0" max="744" step="0.01" disabled={!canManage}
                value={Number.isFinite(selectedEntry.monthlySummary.overtimeHours) ? selectedEntry.monthlySummary.overtimeHours : ""}
                onChange={(event) => updateEntry(selectedId!, (entry) => ({ ...entry, monthlySummary: { ...(entry.monthlySummary || { overtimeHours: 0, absenceDays: 0 }), overtimeHours: event.target.value === "" ? Number.NaN : Number(event.target.value) } }))} />
            </label>
            <label className="mp-field">{tx("إجمالي أيام الغياب", "Total absence days")}
              <input aria-label={tx("إجمالي أيام الغياب", "Total absence days")} type="number" min="0" max="30" step="0.01" disabled={!canManage}
                value={Number.isFinite(selectedEntry.monthlySummary.absenceDays) ? selectedEntry.monthlySummary.absenceDays : ""}
                onChange={(event) => updateEntry(selectedId!, (entry) => ({ ...entry, monthlySummary: { ...(entry.monthlySummary || { overtimeHours: 0, absenceDays: 0 }), absenceDays: event.target.value === "" ? Number.NaN : Number(event.target.value) } }))} />
            </label>
          </div>
          <p className="mp-locked-note">{selectedEntry.calculationVersion === 2
            ? tx("الخصم لهذا البند: (الأساسي + بدل الطعام + البدلات الأخرى) ÷ 30 × أيام الغياب. الإضافي: الأساسي ÷ 30 ÷ 8 × الساعات × 1.5.", "This entry's deduction: (base + food + other allowances) ÷ 30 × absence days. Overtime: base ÷ 30 ÷ 8 × hours × 1.5.")
            : tx("هذا بند تاريخي (الإصدار 1): الخصم من الأساسي فقط ÷ 30 × أيام الغياب. تبقى القاعدة كما هي حتى إنشاء معاينة صريحة. الإضافي: الأساسي ÷ 30 ÷ 8 × الساعات × 1.5.", "Historical version 1: deduction uses base salary only ÷ 30 × absence days. This remains unchanged until an explicit preview. Overtime: base ÷ 30 ÷ 8 × hours × 1.5.")}</p>
          {canManage && <button type="button" className="mp-btn danger" onClick={() => {
            if (!window.confirm(tx("إزالة ملخص الشهر صراحةً والعودة إلى تفاصيل الأيام المحفوظة؟ لن تُحذف الأيام التاريخية.", "Explicitly remove the monthly summary and return to saved daily details? Historical days will not be deleted."))) return;
            updateEntry(selectedId!, (entry) => {
              const dailyEntry = { ...entry };
              delete dailyEntry.monthlySummary;
              return dailyEntry;
            });
          }}>{tx("إزالة ملخص الشهر والعودة إلى الأيام", "Remove summary and return to daily details")}</button>}
        </> : <>
          <div className="mp-section-head" style={{ paddingInline: 0, borderTop: "1px solid var(--mp-line)" }}>
            <div><h3>{tx("أيام الشهر", "Daily entries")}</h3><p>{tx("أدخل وقتًا بصيغة س:د أو عدد الدقائق. الأيام الناقصة تظهر قيد المراجعة ولا تُعامل كصفر.", "Enter HH:mm or minutes. Missing days remain pending and are never treated as confirmed zero.")}</p></div>
          </div>
          <div className="mp-days-scroll" role="region" aria-label={tx("سجل الأيام — يمكن تمريره", "Daily records — scroll to view")} tabIndex={0}>
            <table className="mp-days"><thead><tr><th scope="col">{tx("التاريخ", "Date")}</th><th scope="col">{tx("الحالة", "Status")}</th><th scope="col">{tx("وقت العمل / الدقائق", "Worked time / minutes")}</th><th scope="col">{tx("المصدر", "Source")}</th><th scope="col">{tx("ملاحظة", "Note")}</th></tr></thead>
              <tbody>{dayRows.map((day) => <tr key={day.date}>
                <td className="mp-day-date"><time dateTime={day.date}>{new Intl.DateTimeFormat(intlLocale(), { calendar: "gregory", timeZone: "Asia/Riyadh", day: "numeric", month: "short" }).format(new Date(`${day.date}T12:00:00+03:00`))}</time></td>
                <td><select aria-label={`${tx("حالة اليوم", "Day status")} ${day.date}`} value={day.status} disabled={!canManage} onChange={(event) => {
                  const status = event.target.value as PayrollDayStatus;
                  setDayInputs((current) => {
                    const next = { ...current };
                    delete next[`${month}-${selectedId}-${day.date}`];
                    return next;
                  });
                  changeDay(selectedId!, day.date, { status, minutes: status === "pending" || status === "worked" ? null : 0 });
                }}>{statuses.map((status) => <option key={status} value={status}>{statusLabel(status, ar)}</option>)}</select></td>
                <td><input aria-label={`${tx("وقت العمل أو الدقائق", "Worked time or minutes")} ${day.date}`} placeholder={tx("مثال 08:30 أو 510", "e.g. 08:30 or 510")} disabled={!canManage || day.status !== "worked"} value={day.input} onChange={(event) => {
                  setDayInputs((current) => ({ ...current, [`${month}-${selectedId}-${day.date}`]: event.target.value }));
                }} onBlur={(event) => {
                  const parsed = parseMinutes(event.target.value);
                  if (parsed === undefined || parsed === null) {
                    setError(tx("أدخل مدة عمل من 0 إلى 1440 دقيقة بصيغة س:د أو بالدقائق.", "Enter worked time from 0 to 1440 minutes as HH:mm or minutes."));
                    return;
                  }
                  setError("");
                  changeDay(selectedId!, day.date, { status: "worked", minutes: parsed });
                }} /></td>
                <td><span className="mp-source">{day.virtual ? "—" : day.source === "attendance" ? tx("حضور", "Attendance") : day.source === "import" ? tx("استيراد", "Import") : tx("يدوي", "Manual")}</span></td>
                <td><input className="mp-day-note" aria-label={`${tx("ملاحظة", "Note")} ${day.date}`} disabled={!canManage} value={attendanceNote(day.note, ar)} onChange={(event) => changeDay(selectedId!, day.date, { note: event.target.value })} placeholder={tx("سبب التعديل عند الحاجة", "Reason when needed")} /></td>
              </tr>)}</tbody>
            </table>
          </div>
          {canManage && <p className="mp-locked-note">{tx("يلزم تدوين ملاحظة لكل يوم مصدره يدوي. الأيام المعلّقة لا تُعامل كصفر مؤكد، واليوم غير العامل يأخذ 0 دقيقة.", "Every manually sourced day requires a note. Pending days are not confirmed zero; non-worked statuses use 0 minutes.")}</p>}
        </>}
      </fieldset>
    </section>}

    {preview && <section className="mp-preview" aria-label={tx("معاينة قبل الحفظ", "Preview before commit")}>
      <div className="mp-section-head"><div><span className="mp-eyebrow">{tx("بوابة تأكيد", "CONFIRMATION GATE")}</span><h3>{tx("راجع الفروقات قبل الحفظ", "Review changes before saving")}</h3><p>{tx("هذه معاينة محفوظة مؤقتًا على الخادم؛ لم يُعتمد أي تغيير بعد.", "This preview is held temporarily on the server; no change has been committed.")}</p></div><div className="mp-actions">
        {canManage && <button type="button" className="mp-btn primary" disabled={!!busy} onClick={() => void commitPreview()}><Check size={15} />{busy === "commit" ? tx("جارٍ الحفظ…", "Saving…") : tx("تأكيد وحفظ المسير", "Confirm and commit")}</button>}
        <button type="button" className="mp-btn" disabled={busy === "commit"} onClick={() => setPreview(null)}>{tx("إغلاق المعاينة", "Close preview")} <X size={14} /></button>
      </div></div>
      <div className="mp-preview-body">
        <div className="mp-preview-summary"><span>{tx("تغييرات", "Changes")}: {number.format(preview.changes.length)}</span><span>{tx("بانتظار المراجعة", "Pending")}: {number.format(Object.values(preview.totals).reduce((sum, item) => sum + item.pending, 0))}</span><span>{Object.values(preview.totals).length > 0 && Object.values(preview.totals).every((item) => item.ready) ? tx("المعاينة جاهزة", "Preview ready") : tx("المعاينة غير نهائية", "Preview not final")}</span><span>{tx("إجمالي الصافي", "Net total")}: {money(Object.values(preview.totals).reduce((sum, item) => sum + Number(item.net), 0))}</span><span>{tx("المراجعة", "Revision")}: {number.format(preview.revision)}</span><span>{tx("انتهاء المعاينة", "Preview expires")}: {new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(preview.expiresAt))}</span></div>
        {!preview.changes.length ? <div className="mp-empty">{tx("لا توجد فروقات بين البيانات الحالية والمعاينة.", "No differences between the current data and this preview.")}</div> :
          <div className="mp-changes">{preview.changes.map((change, index) => {
            const employee = peopleById.get(change.userId);
            return <article className="mp-change" key={`${change.userId}-${change.date || "month"}-${index}`}>
              <div className="mp-change-meta"><strong>{employee ? employeeName(employee) : `${tx("موظف", "Employee")} ${number.format(change.userId)}`}</strong><small>ID {number.format(change.userId)}{change.date ? ` · ${change.date}` : ` · ${tx("بيانات شهرية", "monthly values")}`}</small></div>
              <div className="mp-change-values"><div><b>{tx("قبل", "Before")}</b><pre dir={ar ? "rtl" : "ltr"}>{displayRaw(change.before)}</pre></div><div><b>{tx("بعد", "After")}</b><pre dir={ar ? "rtl" : "ltr"}>{displayRaw(change.after)}</pre></div></div>
            </article>;
          })}</div>}
      </div>
    </section>}
  </div>;
}
