import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, FileDown, Printer, RefreshCw, ShieldCheck, Trash2, Upload, Users, X } from "lucide-react";
import i18n, { intlLocale, localizedName } from "../i18n";
import { hrApi } from "../lib/hr-api";
import { PayrollPreview } from "../components/payroll/PayrollPreview";
import { PayrollRosterEntry, type PayrollAddDraft } from "../components/payroll/PayrollRosterEntry";
import { PayrollRowActions } from "../components/payroll/PayrollRowActions";
import { PayrollAdjustmentForm } from "../components/payroll/PayrollAdjustmentForm";
import { PayrollSalaryMismatchAlert, salaryFieldLabel } from "../components/payroll/PayrollSalaryMismatchAlert";
import { calculateMonthlySummary } from "../../../shared/payroll-summary";
import { openPayrollPrintPreview } from "../lib/payroll-print-preview";
import { findPayrollSalaryMismatches, type PayrollDay, type PayrollDayStatus, type PayrollEmployee, type PayrollEntry, type PayrollMonth, type PayrollPayslip, type PayrollPayslipsBatch, type PayrollPreview as PayrollPreviewData, type PayrollTotals } from "../../../shared/payroll";
import "./monthly-payroll.css";

type DayRow = PayrollDay & { input: string; virtual: boolean };
type MonthlyInput = { overtime: string; absence: string };
const statuses: PayrollDayStatus[] = ["worked", "absent", "paid_leave", "unpaid_leave", "rest", "pending"];
const statusLabel = (status: PayrollDayStatus, ar: boolean) => ({
  worked: ar ? "عمل" : "Worked", absent: ar ? "غياب" : "Absent",
  paid_leave: ar ? "إجازة مدفوعة" : "Paid leave", unpaid_leave: ar ? "إجازة غير مدفوعة" : "Unpaid leave",
  rest: ar ? "راحة" : "Rest", pending: ar ? "قيد المراجعة" : "Pending",
}[status]);
const monthDays = (month: string) => { const [year, mm] = month.split("-").map(Number); return new Date(year, mm, 0).getDate(); };
const dateFor = (month: string, day: number) => `${month}-${String(day).padStart(2, "0")}`;
const zeroEntry = (userId: number): PayrollEntry => ({ userId, salary: "0", food: "0", other: "0", days: [] });
const cloneEntries = (entries: PayrollEntry[]) => entries.map((entry) => ({ ...entry, days: entry.days.map((day) => ({ ...day })), monthlySummary: entry.monthlySummary ? { ...entry.monthlySummary } : undefined }));
const currentRiyadhMonth = () => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
};
const decimalInputValid = (value: string, max: number) => value.trim() !== "" && /^(?:\d{1,3})(?:\.\d{1,2})?$/.test(value) && Number(value) >= 0 && Number(value) <= max;
const numberEntries = (entries: PayrollEntry[]) => new Map(entries.map((entry) => [entry.userId, entry]));

export default function MonthlyPayroll({ canManage: managePermission, refreshToken, onDirtyChange }: {
  canManage: boolean; refreshToken?: number; onDirtyChange?: (dirty: boolean) => void;
}) {
  const [language, setLanguage] = useState(i18n.language || "en");
  useEffect(() => {
    const updateLanguage = (next: string) => setLanguage(next);
    i18n.on("languageChanged", updateLanguage);
    return () => { i18n.off("languageChanged", updateLanguage); };
  }, []);
  const ar = language.toLowerCase().startsWith("ar");
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  const [month, setMonth] = useState(currentRiyadhMonth);
  const [data, setData] = useState<PayrollMonth | null>(null);
  const [draft, setDraft] = useState<PayrollEntry[] | null>(null);
  const [preview, setPreview] = useState<PayrollPreviewData | null>(null);
  const [previewSource, setPreviewSource] = useState<"manual" | "attendance" | "import" | null>(null);
  const [monthlyInputs, setMonthlyInputs] = useState<Record<number, MonthlyInput>>({});
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [addRows, setAddRows] = useState<PayrollAddDraft[]>([]);
  const addRowSequence = useRef(0);
  const createBlankRows = useCallback((count: number) => Array.from({ length: count }, () => ({
    key: `add-${++addRowSequence.current}`, search: "", selectedId: null, overtime: "", absence: "", attempted: false,
  })), []);
  const normalizeAddRows = useCallback((rows: PayrollAddDraft[], entryCount: number) => {
    const nonempty = (row: PayrollAddDraft) =>
      !!row.search.trim() || row.selectedId !== null || row.overtime !== "" || row.absence !== "";
    const blankRows = rows.filter((row) => !nonempty(row));
    const blankCount = Math.max(1, 10 - entryCount - rows.filter(nonempty).length);
    const keepBlankKeys = new Set(blankRows.slice(0, blankCount).map((row) => row.key));
    const normalized = rows.filter((row) => nonempty(row) || keepBlankKeys.has(row.key));
    return [...normalized, ...createBlankRows(Math.max(0, blankCount - blankRows.length))];
  }, [createBlankRows]);
  const [supportOpen, setSupportOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  const [adjustmentTarget, setAdjustmentTarget] = useState<{ userId: number; type: "reward_overtime" | "deduction_absence" } | null>(null);
  const [upload, setUpload] = useState<File | null>(null);
  const [dayInputs, setDayInputs] = useState<Record<string, string>>({});
  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestId = useRef(0);
  const currentMonth = useRef(month);
  const lastRefreshToken = useRef(refreshToken);
  const dirty = draft !== null;
  const addFormDirty = addRows.some((row) => !!row.search.trim() || row.selectedId !== null || row.overtime !== "" || row.absence !== "");
  const protectedDraft = dirty || !!preview || Object.keys(dayInputs).length > 0 || addFormDirty || !!adjustmentTarget;
  const awaitingPolicyApproval = !!data?.configIssues?.length || data?.entries.some(entry => entry.calculationVersion !== 3);
  const canManage = managePermission && data?.status !== "approved";

  useEffect(() => { onDirtyChange?.(protectedDraft); return () => onDirtyChange?.(false); }, [protectedDraft, onDirtyChange]);
  useEffect(() => {
    if (!protectedDraft) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const guard = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!link || link.getAttribute("href")?.startsWith("#")) return;
      if (!window.confirm(tx("لديك مسودة أو معاينة غير محفوظة. مغادرة المسير؟", "You have an unsaved draft or preview. Leave payroll?"))) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", warn); document.addEventListener("click", guard, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", guard, true); };
  }, [protectedDraft, ar]);

  const languageHeaders = () => ({ "Content-Type": "application/json", "Accept-Language": language || "en" });
  const fetchPayroll = useCallback(async (targetMonth: string, id: number) => {
    setLoading(true); setBusy(""); setZipProgress(null); setError(""); setNotice(""); setData(null);
    try {
      const result = await hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}`, { headers: { "Content-Type": "application/json", "Accept-Language": i18n.language || "en" } });
      if (requestId.current !== id || currentMonth.current !== targetMonth) return;
       setData(result); setDraft(null); setPreview(null); setPreviewSource(null); setSelectedId(null); setDetailsOpen(false); setDayInputs({}); setMonthlyInputs({});
    } catch (cause) {
      if (requestId.current === id && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر تحميل مسير الرواتب.", "Could not load payroll."));
    } finally { if (requestId.current === id && currentMonth.current === targetMonth) setLoading(false); }
  }, [createBlankRows]);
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
    setDraft(null); setPreview(null); setPreviewSource(null); setMonthlyInputs({}); setDayInputs({}); setUpload(null);
    setAddRows(createBlankRows(Math.max(1, 10 - (data?.entries.length || 0))));
    setRefreshNonce((value) => value + 1);
  }, [refreshToken, protectedDraft, ar, createBlankRows, data?.entries.length]);

  const number = useMemo(() => new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }), [ar]);
  const money = (value: string | number | undefined) => value === undefined || value === null ? "—" : number.format(Number(value));
  const employeeName = (person: PayrollEmployee) => {
    const fallback = person.username && (ar || !/[\u0600-\u06ff]/.test(person.username)) ? person.username : `${tx("موظف", "Employee")} ${number.format(person.id)}`;
    return localizedName(person.nameAr, person.nameEn, fallback);
  };
  const peopleById = useMemo(() => new Map((data?.employees || []).map((person) => [person.id, person])), [data?.employees]);
  // The preview is authoritative while visible; drafts remain intact if it is cancelled.
  const entries = preview?.entries || draft || data?.entries || [];
  const salaryMismatches = useMemo(
    () => findPayrollSalaryMismatches(entries, data?.salaryDefaults),
    [entries, data?.salaryDefaults],
  );
  const salaryMismatchByUser = useMemo(
    () => new Map(salaryMismatches.map((item) => [item.userId, item])),
    [salaryMismatches],
  );
  useEffect(() => {
    setAddRows((current) => normalizeAddRows(current, entries.length));
  }, [entries.length, normalizeAddRows]);
  const dirtyCalculation = (entry: PayrollEntry): PayrollTotals | null => {
    const input = monthlyInputs[entry.userId];
    if (input) {
      if (!decimalInputValid(input.overtime, 744) || !decimalInputValid(input.absence, 30)) return null;
      return calculateMonthlySummary({ ...entry, calculationVersion: 3, ruleSnapshot: data?.ruleDefaults,
        monthlySummary: { overtimeHours: Number(input.overtime), absenceDays: Number(input.absence) } });
    }
    if (entry.monthlySummary) return calculateMonthlySummary(entry);
    return null;
  };
  const totalsFor = (entry: PayrollEntry): PayrollTotals | undefined => {
    if (preview) return preview.totals[String(entry.userId)];
    if (draft) {
      const local = dirtyCalculation(entry);
      if (monthlyInputs[entry.userId]) return local || undefined;
      if (entry.monthlySummary) return local || undefined;
      const saved = data?.entries.find((item) => item.userId === entry.userId);
      if (!saved || entry.salary !== saved.salary || entry.food !== saved.food || (entry.other ?? "0") !== (saved.other ?? "0") ||
          JSON.stringify(entry.days) !== JSON.stringify(saved.days)) return undefined;
    }
    if (!entry.monthlySummary && Object.keys(dayInputs).some((key) => key.startsWith(`${month}-${entry.userId}-`))) return undefined;
    return data?.totals[String(entry.userId)];
  };
  const anyInvalidEdit = !!draft && Object.keys(monthlyInputs).some((id) => {
    const input = monthlyInputs[Number(id)];
    return !decimalInputValid(input.overtime, 744) || !decimalInputValid(input.absence, 30);
  });
  const needsRecalc = (dirty || Object.keys(dayInputs).length > 0) && !preview;
  const ready = entries.length > 0 && entries.every((entry) => !!totalsFor(entry)?.ready);
  const savedReady = !!data && Object.keys(data.totals).length > 0 && Object.values(data.totals).every((item) => item.ready);

  const clearTransient = (
    blankCount = Math.max(1, 10 - (data?.entries.length || 0)),
    preserveAddDrafts = false,
    savedEntries: PayrollEntry[] = data?.entries || [],
  ) => {
    setDayInputs({}); setMonthlyInputs({}); setUpload(null); setAdjustmentTarget(null);
    if (preserveAddDrafts) {
      const savedIds = new Set(savedEntries.map((entry) => entry.userId));
      setAddRows((current) => normalizeAddRows(
        current.filter((row) => row.selectedId === null || !savedIds.has(row.selectedId)),
        savedEntries.length,
      ));
    } else {
      setAddRows(createBlankRows(blankCount));
    }
  };
  const emptyTable = () => {
    if (!canManage || busy || loading || preview) return;
    if (!window.confirm(tx("إفراغ كشف الشهر؟ ستُزال جميع صفوفه في المسودة فقط، ولا يتغير المحفوظ حتى تأكيد الحفظ. لن تُحذف حسابات الموظفين أو سجلات الحضور.", "Clear this month's table? Rows are removed from the draft only until you confirm saving. Employee accounts and attendance are not deleted."))) return;
    setDraft([]); clearTransient(10); setSelectedId(null); setDetailsOpen(false);
    setError(""); setNotice(tx("تم إفراغ المسودة. اضغط حفظ لتثبيت الإفراغ.", "Draft cleared. Save to persist the empty roster."));
  };
  const removeEmployee = (userId: number, name: string) => {
    if (!canManage || busy || preview) return;
    if (!window.confirm(tx(`إزالة ${name} من مسير هذا الشهر فقط؟ لا يتغير المحفوظ حتى تأكيد الحفظ.`, `Remove ${name} from this month's payroll only? Saved payroll changes only after confirming save.`))) return;
    setDraft(cloneEntries(entries.filter((entry) => entry.userId !== userId)));
    setMonthlyInputs((current) => Object.fromEntries(Object.entries(current).filter(([id]) => Number(id) !== userId)));
    setDayInputs((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${month}-${userId}-`))));
    if (selectedId === userId) { setSelectedId(null); setDetailsOpen(false); }
    setError(""); setNotice(tx("أزيل الموظف من المسودة فقط. احفظ لتثبيت التعديل.", "Employee removed from the draft only. Save to persist the change."));
  };
  const changeMonth = (next: string) => {
    if (!next || next === month) return;
    if (busy === "commit" || busy === "approve" || busy === "reopen" || busy === "payslips-zip") return;
    if (protectedDraft && !window.confirm(tx("لديك تعديلات غير محفوظة. هل تريد تجاهلها والانتقال إلى شهر آخر؟", "You have unsaved changes. Discard them and switch months?"))) return;
    requestId.current++; currentMonth.current = next;
    setDraft(null); setPreview(null); setPreviewSource(null); setSelectedId(null); setDetailsOpen(false); setError(""); setNotice(""); clearTransient(); setMonth(next);
  };
  const ensureDraft = () => { if (data) setDraft((current) => current || cloneEntries(data.entries || [])); };
  const updateEntry = (userId: number, update: (entry: PayrollEntry) => PayrollEntry) => {
    if (!canManage || busy || preview) return;
    setDraft((current) => {
      const list = current || cloneEntries(data?.entries || []);
      const index = list.findIndex((entry) => entry.userId === userId);
      if (index < 0) {
        const profile = data?.salaryDefaults?.[String(userId)];
        const fresh: PayrollEntry = profile ? { userId, salary: profile.salary, food: profile.food, other: profile.other, days: [] } : zeroEntry(userId);
        return [...list, update(fresh)];
      }
      return list.map((entry, itemIndex) => itemIndex === index ? update(entry) : entry);
    });
    setPreview(null); setError("");
  };
  const handleMonthlyInput = (userId: number, field: keyof MonthlyInput, value: string) => {
    if (!canManage || busy || preview) return;
    if (!draft) ensureDraft();
    const existing = entries.find((item) => item.userId === userId);
    const initial = monthlyInputs[userId] || {
      overtime: existing?.monthlySummary ? String(existing.monthlySummary.overtimeHours)
        : existing ? String(Math.round((totalsFor(existing)?.baseOvertimeMinutes ?? totalsFor(existing)?.overtimeMinutes ?? 0) / 60 * 100) / 100) : "",
      absence: existing?.monthlySummary ? String(existing.monthlySummary.absenceDays)
        : existing ? String(Math.round((totalsFor(existing)?.baseDeductionMinutes ?? totalsFor(existing)?.deductionMinutes ?? 0) /
          ((existing.ruleSnapshot?.dailyBasicHours ?? 8) * 60) * 100) / 100) : "",
    };
    setMonthlyInputs((current) => ({ ...current, [userId]: { ...initial, [field]: value } }));
    setDraft((current) => current || cloneEntries(data?.entries || []));
    setError(""); setNotice("");
  };
  const setEntrySummaryInputs = (entry: PayrollEntry) => {
    const current = monthlyInputs[entry.userId] || {
      overtime: entry.monthlySummary ? String(entry.monthlySummary.overtimeHours) : "",
      absence: entry.monthlySummary ? String(entry.monthlySummary.absenceDays) : "",
    };
    return current;
  };

  const createPreview = async (kind: "attendance" | "manual", importMode = false) => {
    if (!canManage || !data || busy) return;
    if (kind === "attendance" && (entries.length > 0 || protectedDraft) &&
        !window.confirm(tx("إعادة الحساب تستورد الحضور المصالح للشهر وتحافظ على المكافآت والخصومات الموثقة. تُستبدل مدخلات الأيام والملخص اليدوي بعد الحفظ فقط. متابعة؟", "Recalculate from reconciled monthly attendance, preserving audited rewards and deductions. Day edits and manual monthly summaries are replaced only after saving. Continue?"))) return;
    if (kind === "manual" && !draft) { setError(tx("لا توجد تعديلات يدوية لمعاينتها.", "There are no manual changes to preview.")); return; }
    if (kind === "manual") {
      const incomplete = Object.entries(monthlyInputs).find(([, input]) => !decimalInputValid(input.overtime, 744) || !decimalInputValid(input.absence, 30));
      if (incomplete) {
        const userId = Number(incomplete[0]); setSelectedId(userId);
        setError(tx("أدخل ساعات إضافي وأيام غياب صحيحة لكلا الحقلين. لا تُعامل الخانات الفارغة كصفر.", "Enter valid overtime and absence in both fields. Blank values are not treated as zero."));
        return;
      }
      const invalidDaily = (draft || []).find((entry) => !entry.monthlySummary && !monthlyInputs[entry.userId] && entry.days.some((day) => {
        const raw = dayInputs[`${month}-${entry.userId}-${day.date}`];
        const minutes = raw === undefined ? day.minutes : parseMinutes(raw);
        return (day.status === "worked" && (minutes === null || minutes === undefined || minutes < 0 || minutes > 1440)) ||
          (day.source === "manual" && !day.note.trim());
      }));
      if (invalidDaily) {
        setSelectedId(invalidDaily.userId);
        setError(tx("أكمل مدة العمل وأضف ملاحظة لكل تعديل يدوي قبل المعاينة.", "Complete worked minutes and add a note for each manual day before previewing."));
        return;
      }
    }
    const request = requestId.current, requestMonth = month;
    const manualEntries = kind === "manual" ? (draft || []).map((entry) => {
      const input = monthlyInputs[entry.userId];
      return input ? { ...entry, calculationVersion: 2 as const, monthlySummary: { overtimeHours: Number(input.overtime), absenceDays: Number(input.absence) } } : entry;
    }) : undefined;
    setBusy(importMode ? "import" : "preview"); setError(""); setNotice(""); setPreview(null); setPreviewSource(null);
    try {
      const body = await hrApi<PayrollPreviewData>(`/payroll/${encodeURIComponent(requestMonth)}/preview`, {
        method: "POST", headers: languageHeaders(),
        body: JSON.stringify({ revision: data.revision, kind, ...(kind === "manual" ? { entries: manualEntries } : { replaceManual: true }) }),
      });
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      if (kind === "attendance") setNotice(tx("حُسب الحضور المصالح وفق المادة 107؛ التعديلات الموثقة محفوظة. راجع الأيام المعلقة قبل الاعتماد.",
        "Reconciled attendance calculated using Article 107; audited adjustments retained. Review pending days before approval."));
      setPreview(body); setPreviewSource(kind);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر إنشاء المعاينة.", "Could not create preview."));
    } finally { if (requestId.current === request && currentMonth.current === requestMonth) setBusy(""); }
  };

  const createImportPreview = async () => {
    if (!canManage || !data || !upload || busy) return;
    if (draft && !window.confirm(tx("ستبقى مسودتك آمنة إذا أُغلقت المعاينة. متابعة معاينة الاستبدال؟", "Your draft remains safe if you close the preview. Continue to replacement preview?"))) return;
    const request = requestId.current, requestMonth = month;
    setBusy("import"); setError(""); setNotice(""); setPreview(null); setPreviewSource(null);
    const form = new FormData(); form.append("file", upload); form.append("revision", String(data.revision));
    try {
      const response = await fetch(`/api/hr/payroll/${encodeURIComponent(requestMonth)}/import-preview`, {
        method: "POST", credentials: "include", headers: { "Accept-Language": language || "en" }, body: form,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || tx("تعذر معاينة ملف Excel.", "Could not preview the Excel file."));
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      setPreview(result as PayrollPreviewData); setPreviewSource("import");
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر معاينة ملف Excel.", "Could not preview the Excel file."));
    } finally { if (requestId.current === request && currentMonth.current === requestMonth) setBusy(""); }
  };
  const commitPreview = async () => {
    if (!canManage || !preview || busy) return;
    const request = requestId.current, targetMonth = month, previewId = preview.id;
    setBusy("commit"); setError(""); setNotice("");
    try {
      const saved = await hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}/commit`, {
        method: "POST", headers: languageHeaders(), body: JSON.stringify({ previewId }),
      });
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
       setData(saved); setDraft(null); setPreview(null); setPreviewSource(null); setSelectedId(null); setDetailsOpen(false);
       clearTransient(Math.max(1, 10 - saved.entries.length), previewSource === "manual", saved.entries);
      setNotice(tx("تم حفظ مسير الرواتب.", "Payroll was saved."));
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر حفظ المسير. يمكنك إعادة المحاولة بالمعاينة نفسها.", "Could not commit payroll. You can retry this same preview."));
    } finally { if (requestId.current === request && currentMonth.current === targetMonth) setBusy(""); }
  };
  const changeApproval = async (action: "approve" | "reopen") => {
    if (!data || busy || protectedDraft) return;
    if (action === "approve" && (!data.canApprove || !savedReady || awaitingPolicyApproval)) return;
    if (action === "reopen" && (!data.canReopen || !reopenReason.trim())) return;
    if (!window.confirm(action === "approve"
      ? tx("اعتماد المسير المحفوظ وإقفاله؟ ستُمنع جميع التعديلات حتى إعادة فتح مصرح بها.", "Approve and lock the saved payroll? All changes will be blocked until authorized reopening.")
      : tx("إعادة فتح المسير للتعديل مع تسجيل السبب؟", "Reopen payroll for editing and record the reason?"))) return;
    const request = requestId.current, targetMonth = month;
    setBusy(action); setError(""); setNotice("");
    try {
      const saved = await hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}/${action}`, {
        method: "POST", headers: languageHeaders(), body: JSON.stringify({ revision: data.revision, ...(action === "reopen" ? { reason: reopenReason.trim() } : {}) }),
      });
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      setData(saved); setReopenReason(""); setUpload(null);
      setNotice(action === "approve" ? tx("تم اعتماد المسير وإقفاله دون تغيير المبالغ.", "Payroll approved and locked without changing amounts.") : tx("أعيد فتح المسير وسُجل السبب.", "Payroll reopened and the reason was recorded."));
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر تنفيذ الإجراء.", "Could not complete this action."));
    } finally { if (requestId.current === request && currentMonth.current === targetMonth) setBusy(""); }
  };
  const downloadTemplate = async () => {
    if (busy) return;
    const request = requestId.current, targetMonth = month;
    setBusy("template"); setError("");
    try {
      const response = await fetch(`/api/hr/payroll/${encodeURIComponent(targetMonth)}/template`, { credentials: "include", headers: languageHeaders() });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || tx("تعذر تنزيل النموذج.", "Could not download the template."));
      }
      const blob = await response.blob();
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = `payroll-${targetMonth}.xlsx`; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر تنزيل النموذج.", "Could not download the template."));
    } finally { if (requestId.current === request && currentMonth.current === targetMonth) setBusy(""); }
  };
  const exportSaved = async (kind: "print" | "direct" | "pdf") => {
    if (busy || loading || protectedDraft || !data?.entries.length || data.revision < 1) return;
    const request = requestId.current, targetMonth = month, languageCode = ar ? "ar" : "en";
    let previewWindow: Window | undefined;
    setBusy(kind); setError(""); setNotice("");
    try {
      if (kind === "print") previewWindow = openPayrollPrintPreview(languageCode);
      const [saved, report] = await Promise.all([
        hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}/report`, { headers: languageHeaders() }),
        import("../lib/payroll-report"),
      ]);
      if (requestId.current !== request || currentMonth.current !== targetMonth) { previewWindow?.close(); return; }
      setData(saved);
      if (kind !== "pdf") await report.printPayrollReport(saved, languageCode, previewWindow, kind === "direct");
      else await report.downloadPayrollPdf(saved, languageCode);
    } catch (cause) {
      previewWindow?.close();
      if (requestId.current === request && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر تجهيز كشف الرواتب.", "Could not prepare the payroll report."));
    } finally { if (requestId.current === request && currentMonth.current === targetMonth) setBusy(""); }
  };
  const exportExcel = async (selectedRevision?: number) => {
    if (busy || loading || !data) return;
    if (selectedRevision == null ? protectedDraft || !data.entries.length || data.revision < 1
      : !data.reviews.some(review => review.revision === selectedRevision && review.entries.length > 0)) return;
    const request = requestId.current, targetMonth = month;
    const busyKey = selectedRevision == null ? "excel" : `excel-${selectedRevision}`;
    setBusy(busyKey); setError(""); setNotice("");
    try {
      const path = selectedRevision == null ? "/excel" : `/reviews/${selectedRevision}/excel`;
      const response = await fetch(`/api/hr/payroll/${encodeURIComponent(targetMonth)}${path}`, {
        credentials: "include", headers: { "Accept-Language": ar ? "ar" : "en" },
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || tx("تعذر تصدير المسير المحفوظ.", "Could not export saved payroll."));
      }
      const blob = await response.blob();
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      const filename = /filename="(payroll-saved-[\w.-]+\.xlsx)"/.exec(response.headers.get("Content-Disposition") || "")?.[1];
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = filename || `payroll-saved-${targetMonth}${selectedRevision == null ? "" : `-r${selectedRevision}`}-${ar ? "ar" : "en"}.xlsx`; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر تصدير المسير المحفوظ.", "Could not export saved payroll."));
    } finally { if (requestId.current === request && currentMonth.current === targetMonth) setBusy(""); }
  };
  const exportPayslip = async (userId: number, kind: "print" | "pdf") => {
    if (busy || loading || protectedDraft || !data || data.revision < 1 || !data.entries.some((entry) => entry.userId === userId)) return;
    const request = requestId.current, targetMonth = month, languageCode = ar ? "ar" : "en";
    setBusy(`payslip-${kind}-${userId}`); setError(""); setNotice("");
    try {
      const [saved, report] = await Promise.all([
        hrApi<PayrollPayslip>(`/payroll/${encodeURIComponent(targetMonth)}/payslips/${userId}`, { headers: languageHeaders() }),
        import("../lib/payroll-report"),
      ]);
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      if (kind === "print") await report.printPayrollPayslip(saved, languageCode);
      else await report.downloadPayrollPayslipPdf(saved, languageCode);
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر تجهيز قسيمة الراتب.", "Could not prepare the payslip."));
    } finally { if (requestId.current === request && currentMonth.current === targetMonth) setBusy(""); }
  };
  const exportPayslipsZip = async () => {
    if (busy || loading || protectedDraft || !data || data.revision < 1 || !data.entries.length) return;
    const targetMonth = month;
    const targetRevision = data.revision;
    const targetCount = data.entries.length;
    const statusText = data.status === "approved"
      ? tx("معتمد / مقفل", "Approved / locked")
      : tx("مسودة محفوظة / غير معتمد", "Saved draft / unapproved");
    if (!window.confirm(tx(
      `تنزيل جميع قسائم الشهر ${targetMonth} في ملف ZIP واحد؟\nالنطاق: المسير المحفوظ فقط (المراجعة ${number.format(targetRevision)} · ${statusText})، دون إرسال للموظفين أو تحويلات بنكية.\nالعدد: ${number.format(targetCount)} قسيمة PDF فردية.`,
      `Download all payslips for ${targetMonth} in one ZIP archive?\nScope: saved payroll only (Revision ${number.format(targetRevision)} · ${statusText}), with no employee delivery or bank transfers.\nCount: ${number.format(targetCount)} individual PDF payslips.`,
    ))) return;
    const request = requestId.current;
    const languageCode = ar ? "ar" : "en";
    setBusy("payslips-zip");
    setZipProgress({ done: 0, total: targetCount });
    setError("");
    setNotice("");
    try {
      const [batch, report] = await Promise.all([
        hrApi<PayrollPayslipsBatch>(
          `/payroll/${encodeURIComponent(targetMonth)}/payslips?revision=${encodeURIComponent(String(targetRevision))}`,
          { headers: languageHeaders() },
        ),
        import("../lib/payroll-report"),
      ]);
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      if (batch.month !== targetMonth || batch.revision !== targetRevision || batch.payslips.length !== targetCount) {
        throw new Error(tx(
          "تغير المسير المحفوظ أو عدد الموظفين منذ التأكيد. حدّث الشهر ثم أعد المحاولة.",
          "Saved payroll or employee count changed since confirmation. Reload the month and try again.",
        ));
      }
      const result = await report.downloadPayrollPayslipsZip(batch, languageCode, {
        isCancelled: () => requestId.current !== request || currentMonth.current !== targetMonth,
        onProgress: (done, total) => {
          if (requestId.current === request && currentMonth.current === targetMonth) {
            setZipProgress({ done, total });
          }
        },
      });
      if (!result.downloaded || requestId.current !== request || currentMonth.current !== targetMonth) return;
      setNotice(tx(
        `تم تنزيل ${number.format(result.count)} قسيمة راتب في ملف ZIP للشهر ${targetMonth} (المراجعة ${number.format(targetRevision)}).`,
        `Downloaded ${number.format(result.count)} payslips in a ZIP archive for ${targetMonth} (Revision ${number.format(targetRevision)}).`,
      ));
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === targetMonth) {
        setError((cause as Error).message || tx("تعذر إنشاء ملف ZIP لقسائم الرواتب.", "Could not create the payslips ZIP archive."));
      }
    } finally {
      if (requestId.current === request && currentMonth.current === targetMonth) {
        setBusy("");
        setZipProgress(null);
      }
    }
  };

  const updateAddRow = (key: string, field: keyof Omit<PayrollAddDraft, "key">, value: string | number | null | boolean) => {
    setAddRows((current) => normalizeAddRows(
      current.map((row) => row.key === key ? { ...row, [field]: value } as PayrollAddDraft : row),
      entries.length,
    ));
    setError(""); setNotice("");
  };
  const choicesForAddRow = (row: PayrollAddDraft) => {
    const alreadyInEntries = new Set(entries.map((entry) => entry.userId));
    const selectedElsewhere = new Set(addRows.filter((other) => other.key !== row.key && other.selectedId !== null).map((other) => other.selectedId as number));
    const query = row.search.trim().toLowerCase();
    return (data?.employees || []).filter((person) => !alreadyInEntries.has(person.id) &&
      (!selectedElsewhere.has(person.id) || person.id === row.selectedId) &&
      (!query || `${employeeName(person)} ${person.username || ""} ${person.id}`.toLowerCase().includes(query)));
  };
  const addEmployee = (rowKey: string) => {
    if (!canManage || busy || preview) return;
    const addRow = addRows.find((row) => row.key === rowKey);
    if (!addRow?.selectedId) return;
    const userId = addRow.selectedId;
    if (entries.some((entry) => entry.userId === userId)) {
      setError(tx("هذا الموظف موجود بالفعل في المسير.", "This employee is already in the payroll."));
      return;
    }
    const profile = data?.salaryDefaults?.[String(userId)];
    if (!profile || !Number.isFinite(Number(profile.salary)) || Number(profile.salary) <= 0) {
      setError(tx("لا يوجد راتب أساسي موجب في سجل الرواتب لهذا الموظف. حدّث سجل الرواتب أولًا.", "This employee has no positive base salary in the salary register. Update the salary register first."));
      return;
    }
    setAddRows((current) => current.map((row) => row.key === rowKey ? { ...row, attempted: true } : row));
    if (!decimalInputValid(addRow.overtime, 744) || !decimalInputValid(addRow.absence, 30)) {
      setError(tx("أدخل ساعات الإضافي وأيام الغياب صراحةً، بما في ذلك الصفر عند عدم وجودهما.", "Enter both overtime and absence explicitly, including zero when none apply."));
      return;
    }
    const fresh: PayrollEntry = {
      userId, salary: profile.salary, food: profile.food, other: profile.other, calculationVersion: 2,
      monthlySummary: { overtimeHours: Number(addRow.overtime), absenceDays: Number(addRow.absence) }, days: [],
    };
    const nextCount = entries.length + 1;
    setDraft((current) => [...(current || cloneEntries(data?.entries || [])), fresh]);
    setMonthlyInputs((current) => ({ ...current, [userId]: { overtime: addRow.overtime, absence: addRow.absence } }));
    setAddRows((current) => normalizeAddRows(current.filter((row) => row.key !== rowKey), nextCount));
    setSelectedId(userId); setError(""); setNotice("");
  };
  const updateEntryField = (userId: number, field: "salary" | "food" | "other", value: string) => updateEntry(userId, (entry) => ({ ...entry, [field]: value }));
  const openAdjustment = (userId: number, type: "reward_overtime" | "deduction_absence") => {
    if (!canManage || busy || preview) return;
    if (protectedDraft || !data?.entries.some(entry => entry.userId === userId)) {
      setError(tx("احفظ المسودة أو ألغها قبل إضافة تعديل موثق.", "Save or discard the draft before adding an audited adjustment.")); return;
    }
    setAdjustmentTarget({ userId, type }); setError("");
  };
  const previewAdjustment = async (amount: number, unit: "days" | "hours", reason: string) => {
    if (!adjustmentTarget || !data || busy) return;
    const request = requestId.current, targetMonth = month;
    setBusy("adjustment"); setError("");
    try {
      const result = await hrApi<PayrollPreviewData>(`/payroll/${encodeURIComponent(month)}/adjustment-preview`, {
        method: "POST", headers: languageHeaders(),
        body: JSON.stringify({ revision: data.revision, ...adjustmentTarget, amount, unit, reason }),
      });
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      setPreview(result); setPreviewSource("manual"); setAdjustmentTarget(null);
    } catch (cause) { if (requestId.current === request) setError((cause as Error).message); }
    finally { if (requestId.current === request) setBusy(""); }
  };

  const parseMinutes = (value: string): number | null | undefined => {
    const input = value.trim();
    if (!input) return null;
    if (/^\d{1,3}:\d{1,2}$/.test(input)) {
      const [hours, minutes] = input.split(":").map(Number);
      if (minutes > 59 || hours > 24 || (hours === 24 && minutes !== 0)) return undefined;
      return hours * 60 + minutes;
    }
    if (/^\d+$/.test(input)) { const minutes = Number(input); return minutes <= 1440 ? minutes : undefined; }
    return undefined;
  };
  const formatMinutesInput = (value: number) => `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.abs(value % 60)).padStart(2, "0")}`;
  const selectedEntry = selectedId === null ? null : entries.find((entry) => entry.userId === selectedId) || null;
  const selectedEmployee = selectedId === null ? null : peopleById.get(selectedId) || { id: selectedId, nameAr: null, nameEn: null, username: null };
  const dayRows: DayRow[] = selectedEntry ? Array.from({ length: monthDays(month) }, (_, index) => {
    const date = dateFor(month, index + 1);
    const stored = selectedEntry.days.find((item) => item.date === date);
    const day = stored || { date, status: "pending" as const, minutes: null, source: "manual" as const, note: "" };
    const key = `${month}-${selectedId}-${date}`;
    return { ...day, virtual: !stored, input: dayInputs[key] ?? (day.minutes === null ? "" : formatMinutesInput(day.minutes)) };
  }) : [];
  const changeDay = (userId: number, date: string, patch: Partial<PayrollDay>) => updateEntry(userId, (entry) => {
    const existing = entry.days.find((day) => day.date === date);
    const day: PayrollDay = { date, status: "pending", minutes: null, note: "", ...existing, ...patch, source: "manual" };
    if (day.status === "pending") day.minutes = null;
    else if (day.status !== "worked") day.minutes = 0;
    return { ...entry, days: [...entry.days.filter((item) => item.date !== date), day].sort((a, b) => a.date.localeCompare(b.date)) };
  });

  const displayRaw = (raw: string): string => {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return raw || "—"; }
    const labels: Record<string, string> = {
      userId: tx("معرّف الموظف", "Employee ID"), salary: tx("الراتب الأساسي", "Base salary"),
      food: tx("بدل الطعام", "Food allowance"), other: tx("البدل الشهري الآخر", "Other monthly allowance"),
      days: tx("الأيام التاريخية المحتفظ بها", "Retained historical days"), monthlySummary: tx("ملخص الشهر", "Monthly summary"),
      overtimeHours: tx("ساعات الإضافي", "Overtime hours"), absenceDays: tx("أيام الغياب", "Absence days"),
      calculationVersion: tx("قاعدة خصم الغياب", "Absence deduction basis"), date: tx("التاريخ", "Date"),
      adjustments: tx("التعديلات المالية الموثقة", "Audited payroll adjustments"),
      ruleSnapshot: tx("ثوابت المصنع المجمدة", "Frozen factory rules"), type: tx("النوع", "Type"),
      amount: tx("الكمية", "Quantity"), unit: tx("الوحدة", "Unit"), reason: tx("السبب", "Reason"),
      actorId: tx("المستخدم المنفذ", "Acting user"), createdAt: tx("التوقيت", "Time"),
      dailyBasicHours: tx("ساعات الأساس اليومية", "Daily basic hours"), monthlyDays: tx("أيام الشهر الحسابي", "Payroll monthly days"),
      overtimeMultiplier: tx("معامل علاوة الأساسي", "Basic wage premium factor"),
      status: tx("الحالة", "Status"), minutes: tx("الدقائق", "Minutes"), source: tx("المصدر", "Source"), note: tx("الملاحظة", "Note"),
    };
    const renderValue = (value: unknown, key?: string): string => {
      if (key === "calculationVersion") return value === 3 ? tx("المادة 107", "Article 107") : value === 2 ? tx("الأساسي وجميع البدلات", "Base and all allowances") : tx("الأساسي فقط (تاريخي)", "Base only (historical)");
      if (key === "type") return value === "reward_overtime" ? tx("مكافأة بساعات إضافي", "Reward as overtime") : tx("خصم غياب إضافي", "Added absence deduction");
      if (key === "unit") return value === "days" ? tx("أيام", "Days") : tx("ساعات", "Hours");
      if (key === "status" && typeof value === "string" && statuses.includes(value as PayrollDayStatus)) return statusLabel(value as PayrollDayStatus, ar);
      if (key === "source" && typeof value === "string") return value === "attendance" ? tx("حضور", "Attendance") : value === "import" ? tx("استيراد", "Import") : tx("يدوي", "Manual");
      if (key === "minutes") return value === null || value === undefined ? tx("غير محدد", "Not specified") : `${number.format(Number(value))} ${tx("دقيقة", "min")}`;
      if (Array.isArray(value)) return value.map((item) => renderValue(item)).join("\n");
      if (value && typeof value === "object") return Object.entries(value as Record<string, unknown>)
        .filter(([field]) => !(field === "days" && "monthlySummary" in (value as Record<string, unknown>)))
        .map(([field, fieldValue]) => `${labels[field] || tx("بيانات", "Data")}: ${renderValue(fieldValue, field)}`).join("\n");
      if (value === null || value === undefined || value === "") return "—";
      if (["salary", "food", "other"].includes(key || "")) return money(String(value));
      if (key === "overtimeHours") return `${number.format(Number(value))} ${tx("ساعة", "hours")}`;
      if (key === "absenceDays") return `${number.format(Number(value))} ${tx("يوم", "days")}`;
      if (typeof value === "boolean") return value ? tx("نعم", "Yes") : tx("لا", "No");
      return String(value);
    };
    return renderValue(parsed);
  };

  const classifyImportChanges = () => {
    const before = numberEntries(data?.entries || []), after = numberEntries(preview?.entries || []);
    const added: number[] = [], updated: number[] = [], removed: number[] = [];
    after.forEach((entry, id) => {
      const old = before.get(id);
      if (!old) added.push(id);
      else if (JSON.stringify(old) !== JSON.stringify(entry)) updated.push(id);
    });
    before.forEach((_entry, id) => { if (!after.has(id)) removed.push(id); });
    const names = (ids: number[]) => ids.length ? ids.map((id) => `${employeeName(peopleById.get(id) || { id, nameAr: null, nameEn: null, username: null })} · ID ${number.format(id)}`).join("، ") : tx("لا يوجد", "None");
    return { added, updated, removed, names };
  };
  const previewIsImport = !!preview && previewSource === "import";
  const importDiff = preview ? classifyImportChanges() : null;

  return (
    <div className="monthly-payroll" dir={ar ? "rtl" : "ltr"}>
      <header className="mp-toolbar">
        <div className="mp-heading">
          <span className="mp-eyebrow">{tx("الموارد البشرية / الرواتب", "HUMAN RESOURCES / PAYROLL")}</span>
          <h2>{tx("مسير الرواتب الشهري", "Monthly payroll")}</h2>
          <p>{tx("إدخال شهري سريع للإضافي والغياب، دون ازدحام تفاصيل الحضور.", "A focused monthly entry for overtime and absence, without attendance clutter.")}</p>
        </div>
        <div className="mp-toolbar-actions">
          <label className="mp-field">{tx("الشهر", "Payroll month")}
            <input aria-label={tx("شهر مسير الرواتب", "Payroll month")} className="mp-month" type="month" value={month} disabled={busy === "commit" || busy === "approve" || busy === "reopen" || busy === "payslips-zip"} onChange={(event) => changeMonth(event.target.value)} />
          </label>
          <button type="button" data-testid="payroll-attendance-import" className="mp-btn mp-btn-secondary" disabled={!canManage || !!busy || loading || !!preview} onClick={() => void createPreview("attendance")}>
             <RefreshCw size={15} aria-hidden="true" />{busy === "preview" ? tx("جارٍ الحساب…", "Calculating…") : tx("حساب من الحضور", "Calculate from attendance")}
          </button>
          <button type="button" data-testid="payroll-clear" className="mp-btn" disabled={!canManage || !!busy || loading || !!preview} onClick={emptyTable}>
            <Trash2 size={15} aria-hidden="true" />{tx("إفراغ", "Clear")}
          </button>
          <button type="button" data-testid="payroll-save-preview" title={tx("ينشئ معاينة؛ لا يحفظ حتى تأكيدها.", "Creates a preview; does not commit until confirmed.")} className="mp-btn primary" disabled={!canManage || !!busy || loading || !dirty || !!preview} onClick={() => void createPreview("manual")}>
            <Check size={15} aria-hidden="true" />{busy === "preview" ? tx("جارٍ إعداد المعاينة…", "Preparing preview…") : tx("حفظ", "Save")}
          </button>
        </div>
      </header>
      {protectedDraft && <p className="mp-policy">{tx("المعاينة لا تحفظ شيئًا؛ راجعها ثم أكّد الحفظ. إلغاء المعاينة لا يمس المسودة.", "Preview saves nothing. Review it, then confirm. Closing the preview keeps your draft safe.")}</p>}
      <div className="mp-policy" aria-label={tx("أساس الاحتساب", "Calculation basis")}>
        <ShieldCheck size={16} aria-hidden="true" />
        <strong>{tx("أساس راتبي", "Wage basis")}</strong>
        <span>{tx("أيام الحضور = 30 − أيام الغياب، وليست عدد البصمات الفعلية.", "Attendance days = 30 − absence days; this is not a count of clock stamps.")}</span>
      </div>
      {error && <div className="mp-alert error" role="alert">{error}</div>}
      {(preview?.configIssues ?? data?.configIssues ?? []).map((issue, index) => <div key={index} className="mp-alert warning" role="status">
        {issue.userId ? `ID ${issue.userId}: ` : ""}{ar ? issue.messageAr : issue.messageEn}
      </div>)}
      {data && <PayrollSalaryMismatchAlert
        mismatches={salaryMismatches}
        approved={data.status === "approved"}
        tx={tx}
        number={number}
        money={money}
        employeeName={(userId) => {
          const employee = peopleById.get(userId);
          return employee ? employeeName(employee) : `${tx("موظف", "Employee")} ${number.format(userId)}`;
        }}
      />}
      {notice && <div className="mp-alert success" role="status">{notice}</div>}
      {needsRecalc && <div className="mp-alert warning" role="status">{tx("المبالغ أدناه مسودة فورية وغير محفوظة؛ استخدم «حفظ» لمعاينة الحساب على الخادم.", "Values below are an instant, unsaved draft. Use “Save” to request the server preview.")}</div>}

      {data && <details className="mp-supporting-tools" open={supportOpen} onToggle={(event) => {
        if (event.currentTarget.open !== supportOpen) setSupportOpen(event.currentTarget.open);
      }}>
        <summary>{tx("أدوات مساندة · Excel والطباعة والتحديث", "Supporting tools · Excel, printing and refresh")}</summary>
        <div className="mp-add-row">
          <button type="button" className="mp-btn" disabled={!!busy || loading} onClick={() => {
            if (protectedDraft && !window.confirm(tx("تجاهل التعديلات غير المحفوظة وتحديث المسير؟", "Discard unsaved changes and refresh payroll?"))) return;
            setDraft(null); setPreview(null); setPreviewSource(null); clearTransient(); setRefreshNonce((value) => value + 1);
          }}><RefreshCw size={15} aria-hidden="true" />{tx("تحديث المسير", "Refresh payroll")}</button>
          <button type="button" className="mp-btn soft" disabled={!!busy || loading} onClick={() => void downloadTemplate()}><Download size={15} aria-hidden="true" />{busy === "template" ? tx("جارٍ التنزيل…", "Downloading…") : tx("تنزيل النموذج", "Download template")}</button>
          <button type="button" data-testid="payroll-import-opener" className="mp-btn mp-btn-secondary" disabled={!canManage || !!busy || loading} onClick={() => {
            setSupportOpen(true);
            requestAnimationFrame(() => document.getElementById("mp-import-file")?.focus());
          }}><Upload size={15} aria-hidden="true" />{tx("استيراد", "Import")}</button>
          <button type="button" data-testid="payroll-add-employee-opener" className="mp-btn" disabled={!canManage || !!busy || loading} onClick={() => document.querySelector<HTMLInputElement>('[data-testid="payroll-employee-search"]')?.focus()}><Users size={15} aria-hidden="true" />{tx("إضافة موظف", "Add employee")}</button>
          <button type="button" className="mp-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1} onClick={() => void exportSaved("print")}><Printer size={15} aria-hidden="true" />{busy === "print" ? tx("جارٍ التجهيز…", "Preparing…") : tx("طباعة المسير المحفوظ", "Print saved payroll")}</button>
           <button type="button" className="mp-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1} onClick={() => void exportSaved("direct")}><Printer size={15} aria-hidden="true" />{tx("طباعة مباشرة A4", "Direct A4 print")}</button>
          <button type="button" className="mp-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1} onClick={() => void exportSaved("pdf")}><FileDown size={15} aria-hidden="true" />{busy === "pdf" ? tx("جارٍ التجهيز…", "Preparing…") : tx("تنزيل PDF", "Download PDF")}</button>
          <button type="button" data-testid="payroll-export-payslips-zip" className="mp-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1}
            title={tx("ينزّل قسائم جميع الموظفين في المسير المحفوظ كملفات PDF فردية داخل ملف ZIP دون إرسال أو تحويلات بنكية.", "Downloads payslips for all employees in the saved payroll as individual PDF files inside a ZIP archive, without sending or bank transfers.")}
            onClick={() => void exportPayslipsZip()}><FileDown size={15} aria-hidden="true" />{busy === "payslips-zip"
              ? (zipProgress
                ? tx(`جارٍ تجهيز القسائم (${number.format(zipProgress.done)} / ${number.format(zipProgress.total)})…`, `Preparing payslips (${number.format(zipProgress.done)} / ${number.format(zipProgress.total)})…`)
                : tx("جارٍ تجهيز ملف ZIP…", "Preparing ZIP…"))
              : tx("تنزيل قسائم الشهر (ZIP)", "Download month payslips (ZIP)")}</button>
          <button type="button" data-testid="payroll-export-excel" className="mp-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1}
            title={tx("يصدّر المراجعة المحفوظة فقط، وليس نموذج الإدخال أو المعاينة.", "Exports the saved revision only, not the input template or preview.")}
            onClick={() => void exportExcel()}><FileDown size={15} aria-hidden="true" />{busy === "excel" ? tx("جارٍ التنزيل…", "Downloading…") : tx("تصدير المسير المحفوظ Excel", "Export saved payroll Excel")}</button>
        </div>
        {canManage && <section className="mp-section" aria-label={tx("أدوات مسير الرواتب المساندة", "Supporting payroll tools")}>
          <div className="mp-section-head"><div><span className="mp-eyebrow">{tx("إجراءات غير يومية", "SUPPORTING ACTIONS")}</span><h3>{tx("استيراد استبدالي", "Replacement import")}</h3>
            <p>{tx("المعاينة تعرض فقط الموظفين الصالحين في الملف، وتكشف من سيضاف أو يتغير أو يزال قبل التأكيد.", "The preview includes only populated valid file employees and identifies additions, updates, and removals before confirmation.")}</p>
          </div></div>
           <p className="mp-supporting-note">{tx("المادة 107: الإضافي = (أجر الساعة الإجمالي + علاوة الأساسي للساعة من إعدادات المصنع) × الساعات. خصم الغياب مرة واحدة من الأساسي والبدلات.",
             "Article 107: overtime = (total hourly wage + configured basic hourly premium) × hours. Absence is deducted once from basic and allowances.")}</p>
          <div className="mp-add-row">
            <label className="mp-field">{tx("ملف Excel للاستبدال", "Excel replacement file")}
              <input id="mp-import-file" data-testid="payroll-import-file" aria-label={tx("ملف Excel للاستيراد", "Excel file for replacement import")} type="file" accept=".xlsx" disabled={!!busy} onChange={(event) => { setUpload(event.target.files?.[0] || null); setPreview(null); setPreviewSource(null); setError(""); }} />
              <small>{tx("ثلاثة أعمدة: المستخدم، إجمالي ساعات الإضافي، إجمالي أيام الغياب. تُحفظ البيانات بعد تأكيد المعاينة فقط.", "Three columns: user, total overtime hours, total absence days. Data changes only after confirming the preview.")}</small>
            </label>
            <button type="button" data-testid="payroll-import-preview" className="mp-btn" disabled={!upload || !!busy || loading} onClick={() => void createImportPreview()}><Upload size={15} aria-hidden="true" />{busy === "import" ? tx("جارٍ فحص الملف…", "Checking file…") : tx("معاينة الاستبدال", "Preview replacement")}</button>
          </div>
        </section>}
      </details>}

      <section className="mp-summary" aria-label={tx("ملخص مسير الرواتب", "Payroll register")}>
        <div className="mp-section-head">
          <div><span className="mp-eyebrow">{tx("كشف الشهر", "MONTH REGISTER")}</span><h3>{tx("بنود الرواتب", "Payroll entries")}</h3>
            <p>{data ? `${tx("المراجعة", "Revision")} ${number.format(data.revision)} · ${number.format(entries.length)} ${tx("موظفًا", "employees")}` : tx("بيانات الرواتب سرية وتظهر وفق الصلاحيات.", "Payroll is confidential and shown according to permissions.")}</p>
          </div>
          <div className="mp-status-row">
            <span className="mp-status-tag">{data?.status === "approved" ? tx("معتمد ومقفل", "Approved and locked") : tx("مسودة مفتوحة", "Open draft")}</span>
            <span className={`mp-ready ${ready && !anyInvalidEdit && !needsRecalc ? "yes" : "no"}`} aria-live="polite">
              {ready && !anyInvalidEdit && !needsRecalc ? tx("المبالغ مكتملة", "Totals ready") : anyInvalidEdit ? tx("مدخلات ناقصة", "Input incomplete") : needsRecalc ? tx("مسودة غير محفوظة", "Unsaved draft") : tx("قيد المراجعة", "Review required")}
            </span>
          </div>
        </div>
        {loading ? <div aria-label={tx("جارٍ تحميل بيانات الرواتب", "Loading payroll")}><div className="mp-skeleton" /><div className="mp-skeleton" /><div className="mp-skeleton" /></div>
          : !data ? <div className="mp-empty">{tx("تعذر عرض هذا الشهر.", "Could not load this month.")}
            <button type="button" className="mp-btn" onClick={() => setRefreshNonce((value) => value + 1)}>{tx("إعادة المحاولة", "Retry")}</button>
          </div> : <>
            <div className="mp-table-scroll" role="region" aria-label={tx("جدول الرواتب قابل للتمرير أفقيًا", "Payroll table; scroll horizontally")} tabIndex={0}>
              <table className="mp-table">
                <thead><tr>
                  <th scope="col">{tx("م", "No.")}</th>
                  <th scope="col" className="mp-employee-col">{tx("المستخدم", "User")}</th>
                  <th scope="col">{tx("أيام حضور", "Attendance days")}</th>
                  <th scope="col">{tx("س. إضافي", "OT hours")}</th>
                  <th scope="col">{tx("أيام غياب", "Absence days")}</th>
                  <th scope="col">{tx("قيمة إضافي", "Overtime pay")}</th>
                  <th scope="col" className="mp-net-cell">{tx("صافي الراتب", "Net salary")}</th>
                </tr></thead>
                <tbody>{entries.map((entry, index) => {
                  const person = peopleById.get(entry.userId) || { id: entry.userId, nameAr: null, nameEn: null, username: null };
                  const name = employeeName(person), rowTotals = totalsFor(entry), input = setEntrySummaryInputs(entry);
                  const currentMonthly = preview ? undefined : monthlyInputs[entry.userId];
                  const hasCalculation = !!rowTotals && !(currentMonthly && (!decimalInputValid(input.overtime, 744) || !decimalInputValid(input.absence, 30)));
                   const baseOt = rowTotals?.baseOvertimeMinutes ?? rowTotals?.overtimeMinutes;
                   const baseAbsence = rowTotals?.baseDeductionMinutes ?? rowTotals?.deductionMinutes;
                   const dayMinutes = (entry.ruleSnapshot?.dailyBasicHours ?? 8) * 60;
                   const otHours = currentMonthly ? input.overtime : entry.monthlySummary ? String(entry.monthlySummary.overtimeHours) : baseOt == null ? "" : String(Math.round(baseOt / 60 * 100) / 100);
                   const absenceDays = currentMonthly ? input.absence : entry.monthlySummary ? String(entry.monthlySummary.absenceDays) : baseAbsence == null ? "" : String(Math.round(baseAbsence / dayMinutes * 100) / 100);
                  const attendDays = currentMonthly ? decimalInputValid(input.absence, 30) ? number.format(30 - Number(input.absence)) : "—"
                     : rowTotals ? number.format(30 - rowTotals.deductionMinutes / dayMinutes)
                       : entry.monthlySummary ? number.format(30 - entry.monthlySummary.absenceDays) : "—";
                  const noSavedEmployee = !data.entries.some((saved) => saved.userId === entry.userId);
                  const rowMismatch = salaryMismatchByUser.get(entry.userId);
                  const exportReason = preview ? tx("القسائم لا تصدر من معاينة غير محفوظة.", "Payslips cannot be exported from an uncommitted preview.")
                    : protectedDraft ? tx("القسائم متاحة بعد حفظ المسودة أو إلغائها.", "Payslips are available after saving or discarding the draft.")
                      : data.revision < 1 || noSavedEmployee ? tx("لا توجد قسيمة محفوظة لهذا الموظف بعد.", "There is no saved payslip for this employee yet.") : "";
                  return (
                    <tr key={entry.userId} className="mp-payroll-row">
                      <td className="mp-row-number">{number.format(index + 1)}</td>
                      <th scope="row" className="mp-employee-col">
                        <div className="mp-employee-inline">
                        <div className="mp-employee-identity"><span className="mp-name">{name}</span>
                        <small className="mp-sub">ID {number.format(entry.userId)}</small>
                        {rowMismatch && <small className="mp-mismatch-tag" data-testid={`payroll-row-mismatch-${entry.userId}`}>{tx("يختلف عن سجل الرواتب", "Differs from salary register")}</small>}
                        {!!rowTotals?.pending && <small className="mp-field-error">{tx("أيام للمراجعة", "Days to review")}: {number.format(rowTotals.pending)}</small>}
                        </div>
                        <div className="mp-row-controls"><PayrollRowActions employee={name} ar={ar} disabled={loading || !!busy || protectedDraft || data.revision < 1 || noSavedEmployee} exportReason={exportReason}
                          removeDisabled={!canManage || !!busy || !!preview} onRemove={() => removeEmployee(entry.userId, name)}
                          onReview={() => { setSelectedId(entry.userId); setDetailsOpen(true); }} onPrint={() => void exportPayslip(entry.userId, "print")} onDownload={() => void exportPayslip(entry.userId, "pdf")} /></div>
                        </div>
                      </th>
                      <td className="mp-numeric"><span className="mp-money" title={!entry.monthlySummary && !currentMonthly ? tx("لا تحويل تلقائي للسجل اليومي التاريخي", "Legacy daily records are not converted automatically") : undefined}>{attendDays}</span></td>
                      <td><input data-testid={`payroll-row-overtime-${entry.userId}`} className="mp-inline-input" aria-label={`${tx("ساعات إضافي", "Overtime hours")} — ${name}`} aria-invalid={!!currentMonthly && !decimalInputValid(input.overtime, 744)} aria-describedby={currentMonthly && !decimalInputValid(input.overtime, 744) ? `mp-ot-error-${entry.userId}` : undefined} type="number" min="0" max="744" step="0.01" inputMode="decimal" value={otHours}
                         disabled={!canManage || !!busy || !!preview || !entry.monthlySummary} onChange={(event) => handleMonthlyInput(entry.userId, "overtime", event.target.value)} />
                         {currentMonthly && !decimalInputValid(input.overtime, 744) && <small id={`mp-ot-error-${entry.userId}`} className="mp-field-error">{tx("أدخل قيمة من 0 إلى 744؛ الخانة الفارغة ليست صفرًا.", "Enter 0–744; blank is not zero.")}</small>}
                         {!!rowTotals?.rewardOvertimeMinutes && <small>{tx("الإجمالي", "Total")}: {number.format(rowTotals.overtimeMinutes / 60)}</small>}
                         {rowTotals?.overtimeBySource && (rowTotals.overtimeBySource.officialHolidayMinutes > 0 || rowTotals.overtimeBySource.weeklyRestAndHolidayMinutes > 0 || rowTotals.overtimeBySource.weeklyRestMinutes > 0) && (
                           <small className="mp-sub">
                             {[
                               (rowTotals.overtimeBySource.officialHolidayMinutes + rowTotals.overtimeBySource.weeklyRestAndHolidayMinutes) > 0
                                 ? `${tx("عطلة رسمية", "Official holiday")}: ${number.format((rowTotals.overtimeBySource.officialHolidayMinutes + rowTotals.overtimeBySource.weeklyRestAndHolidayMinutes) / 60)}`
                                 : null,
                               rowTotals.overtimeBySource.weeklyRestMinutes > 0
                                 ? `${tx("راحة أسبوعية", "Weekly rest")}: ${number.format(rowTotals.overtimeBySource.weeklyRestMinutes / 60)}`
                                 : null,
                               rowTotals.overtimeBySource.regularMinutes > 0
                                 ? `${tx("اعتيادي", "Regular")}: ${number.format(rowTotals.overtimeBySource.regularMinutes / 60)}`
                                 : null,
                             ].filter(Boolean).join(" · ")}
                           </small>
                         )}
                         {canManage && <button className="mp-btn" type="button" disabled={!!busy || !!preview} onClick={() => openAdjustment(entry.userId, "reward_overtime")}>{tx("+ مكافأة", "+ Reward")}</button>}</td>
                      <td><input data-testid={`payroll-row-absence-${entry.userId}`} className="mp-inline-input" aria-label={`${tx("أيام غياب", "Absence days")} — ${name}`} aria-invalid={!!currentMonthly && !decimalInputValid(input.absence, 30)} aria-describedby={currentMonthly && !decimalInputValid(input.absence, 30) ? `mp-absence-error-${entry.userId}` : undefined} type="number" min="0" max="30" step="0.01" inputMode="decimal" value={absenceDays}
                         disabled={!canManage || !!busy || !!preview || !entry.monthlySummary} onChange={(event) => handleMonthlyInput(entry.userId, "absence", event.target.value)} />
                         {currentMonthly && !decimalInputValid(input.absence, 30) && <small id={`mp-absence-error-${entry.userId}`} className="mp-field-error">{tx("أدخل قيمة من 0 إلى 30؛ الخانة الفارغة ليست صفرًا.", "Enter 0–30; blank is not zero.")}</small>}
                         {!!rowTotals?.manualDeductionMinutes && <small>{tx("الإجمالي", "Total")}: {number.format(rowTotals.deductionMinutes / dayMinutes)}</small>}
                         {canManage && <button className="mp-btn" type="button" disabled={!!busy || !!preview} onClick={() => openAdjustment(entry.userId, "deduction_absence")}>{tx("+ خصم", "+ Deduction")}</button>}</td>
                      <td className="mp-numeric"><span className="mp-money">{hasCalculation ? money(rowTotals?.overtime) : "—"}</span></td>
                      <td className="mp-numeric mp-net-cell"><strong className="mp-money">{hasCalculation ? money(rowTotals?.net) : "—"}</strong></td>
                    </tr>
                  );
                })}
                  {addRows.map((row, index) => (
                    <PayrollRosterEntry
                      key={row.key}
                      tx={tx}
                      row={row}
                      rowNumber={number.format(entries.length + index + 1)}
                      first={index === 0}
                      choices={choicesForAddRow(row)}
                      employeeName={employeeName}
                      busy={!!busy}
                      preview={!!preview}
                      canManage={!!canManage}
                      onChange={updateAddRow}
                      onSubmit={addEmployee}
                    />
                  ))}
                </tbody>
              </table>
              {!entries.length && <div className="mp-empty"><Users size={18} aria-hidden="true" /> {tx("لا توجد بنود محفوظة لهذا الشهر. أضف موظفًا أو استورد ملفًا.", "No payroll entries for this month. Add an employee or import a file.")}</div>}
            </div>
          </>}
      </section>

       {adjustmentTarget && <PayrollAdjustmentForm key={`${adjustmentTarget.userId}-${adjustmentTarget.type}`} ar={ar}
         employee={employeeName(peopleById.get(adjustmentTarget.userId)!)} type={adjustmentTarget.type} busy={!!busy}
         onSubmit={(amount, unit, reason) => void previewAdjustment(amount, unit, reason)} onCancel={() => setAdjustmentTarget(null)} />}
       {data && <section className="mp-section" aria-label={tx("حالة الاعتماد وسجل المراجعات", "Approval and review history")}>
        <div className="mp-section-head">
          <div><h3>{data.status === "approved" ? tx("المسير معتمد ومقفل", "Payroll approved and locked") : tx("المسير مفتوح للتعديل", "Payroll open for editing")}
            </h3><p>{tx("الحفظ لا يعتمد المسير تلقائيًا. الاعتماد لا يغيّر القيم المالية أو الحضور.", "Saving does not approve payroll. Approval changes neither amounts nor attendance.")}</p></div>
           {awaitingPolicyApproval && data.status !== "approved" && <p role="status">{tx("راجع ثوابت المصنع وأعد الحساب وفق المادة 107 قبل الاعتماد.", "Review factory rules and recalculate using Article 107 before approval.")}</p>}
           {data.canApprove && data.status !== "approved" && <button type="button" className="mp-btn primary" disabled={!!busy || protectedDraft || !savedReady || !data.entries.length || awaitingPolicyApproval} onClick={() => void changeApproval("approve")}>
            <ShieldCheck size={15} aria-hidden="true" />{busy === "approve" ? tx("جارٍ الاعتماد…", "Approving…") : tx("اعتماد وإقفال المسير", "Approve and lock payroll")}
          </button>}
          {data.status === "approved" && data.canReopen && <div className="mp-actions">
            <label className="mp-field">{tx("سبب إعادة الفتح الإلزامي", "Required reopening reason")}<input maxLength={1000} value={reopenReason} disabled={!!busy} onChange={(event) => setReopenReason(event.target.value)} /></label>
            <button type="button" className="mp-btn" disabled={!!busy || !reopenReason.trim()} onClick={() => void changeApproval("reopen")}>{tx("إعادة فتح مصرح بها", "Authorized reopening")}</button>
          </div>}
        </div>
        <details className="mp-history">
          <summary>{tx("سجل المراجعات المالية", "Financial review history")} ({number.format(data.reviews?.length || 0)})</summary>
          <p>{tx("يبدأ السجل من تفعيل هذه الميزة؛ لا يعيد إنشاء المراجعات التاريخية السابقة.", "History starts when this feature is enabled; earlier revisions are not reconstructed.")}</p>
          {[...(data.reviews || [])].reverse().map((review) => <details key={review.id} className="mp-change">
            <summary>{tx("مراجعة", "Revision")} {number.format(review.revision)} · {review.action === "save" ? tx("حفظ", "Saved") : review.action === "approve" ? tx("اعتماد وإقفال", "Approved and locked") : tx("إعادة فتح", "Reopened")} · {tx("المستخدم", "User")} {number.format(review.actorId)} · {new Intl.DateTimeFormat(intlLocale(), { calendar: "gregory", dateStyle: "medium", timeStyle: "short" }).format(new Date(review.createdAt))}</summary>
            {review.reason && <p>{tx("السبب", "Reason")}: {review.reason}</p>}
            <p>{tx("صافي الرواتب المسجل", "Recorded net payroll")}: {money(Object.values(review.totals).reduce((sum, item) => sum + Number(item.net), 0))}</p>
            <button type="button" className="mp-btn" data-testid={`payroll-review-excel-${review.revision}`}
              disabled={loading || !!busy || !review.entries.length}
              aria-label={`${tx("تنزيل Excel للمراجعة", "Download Excel for revision")} ${number.format(review.revision)}`}
              title={tx("ينزّل بيانات هذه المراجعة المحفوظة فقط، دون التعديلات غير المحفوظة.", "Downloads only this saved revision, without unsaved changes.")}
              onClick={() => void exportExcel(review.revision)}><FileDown size={15} aria-hidden="true" />
              {busy === `excel-${review.revision}` ? tx("جارٍ التنزيل…", "Downloading…") : tx("تنزيل Excel لهذه المراجعة", "Download this revision as Excel")}</button>
            <pre>{displayRaw(JSON.stringify(review.entries))}</pre>
          </details>)}
        </details>
      </section>}

      {selectedEntry && selectedEmployee && <details className="mp-detail" open={detailsOpen} onToggle={(event) => {
        if (event.currentTarget.open !== detailsOpen) setDetailsOpen(event.currentTarget.open);
      }}>
        <summary className="mp-detail-summary"><span>{tx("تفاصيل الحضور الفعلي", "Actual attendance detail")} · {employeeName(selectedEmployee)}</span>
          <button type="button" className="mp-btn" onClick={(event) => { event.preventDefault(); setSelectedId(null); setDetailsOpen(false); }}>{tx("إغلاق التفاصيل", "Close details")} <X size={14} aria-hidden="true" /></button>
        </summary>
        <div className="mp-detail-content">
          {!!selectedEntry.adjustments?.length && <section aria-label={tx("سجل المكافآت والخصومات", "Rewards and deductions audit")}>
            <h4>{tx("التعديلات المضافة المحفوظة", "Saved added adjustments")}</h4>
            {selectedEntry.adjustments.map(adjustment => <p key={adjustment.id}>
              {adjustment.type === "reward_overtime" ? tx("مكافأة", "Reward") : tx("خصم", "Deduction")}:
              {" "}{number.format(adjustment.amount)} {adjustment.unit === "days" ? tx("يوم", "days") : tx("ساعة", "hours")}
              {" · "}{adjustment.reason}{" · "}{tx("بواسطة", "By")} ID {adjustment.actorId}{" · "}
              {new Intl.DateTimeFormat(intlLocale(), { calendar: "gregory", dateStyle: "medium", timeStyle: "short" }).format(new Date(adjustment.createdAt))}
            </p>)}
          </section>}
          <p className="mp-locked-note">{tx("هذا المسار الداعم يحرر سجلات الأيام يدويًا. التعديل اليومي لا يغير سجل الحضور الأصلي.", "This supporting view edits day records manually. Daily edits do not change the source attendance record.")}</p>
          {selectedEntry.monthlySummary && <p className="mp-locked-note">{tx("لهذا الموظف ملخص شهري؛ سجلات الأيام التاريخية محفوظة ولا تدخل في هذا الحساب.", "This employee uses a monthly summary. Historical day records are retained and excluded from this calculation.")}</p>}
          {salaryMismatchByUser.has(selectedEntry.userId) && <div className="mp-alert warning mp-salary-mismatch-detail" role="status" data-testid="payroll-detail-salary-mismatch">
            <strong>{tx("مقارنة مع سجل الرواتب الحالي (دون تعديل تلقائي)", "Comparison with current salary register (no automatic change)")}</strong>
            <div className="mp-salary-mismatch-diffs">
              {salaryMismatchByUser.get(selectedEntry.userId)!.fields.map((diff) => (
                <span key={diff.field} className="mp-salary-mismatch-chip">
                  <b>{salaryFieldLabel(diff.field, tx)}:</b>{" "}
                  <span>{tx("في المسير", "In payroll")}</span>{" "}
                  <span className="mp-money">{money(diff.entryAmount)}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{tx("في سجل الرواتب", "In salary register")}</span>{" "}
                  <span className="mp-money">{money(diff.currentAmount)}</span>
                </span>
              ))}
            </div>
          </div>}
          <fieldset disabled={!canManage || !!busy || !!preview}>
            <div className="mp-employee-fields">
              <label className="mp-field">{tx("الراتب الأساسي الشهري", "Monthly base salary")}<input type="number" min="0" step="0.01" value={selectedEntry.salary} disabled={!canManage} onChange={(event) => updateEntryField(selectedId!, "salary", event.target.value)} /></label>
              <label className="mp-field">{tx("بدل الطعام الشهري", "Monthly food allowance")}<input type="number" min="0" step="0.01" value={selectedEntry.food} disabled={!canManage} onChange={(event) => updateEntryField(selectedId!, "food", event.target.value)} /></label>
              <label className="mp-field">{tx("البدلات الشهرية الأخرى", "Other monthly allowances")}<input type="number" min="0" step="0.01" value={selectedEntry.other ?? "0"} disabled={!canManage} onChange={(event) => updateEntryField(selectedId!, "other", event.target.value)} /></label>
            </div>
            <p className="mp-locked-note">{selectedEntry.calculationVersion === 1
              ? tx("هذا بند تاريخي؛ يحتفظ بقيمه وقاعدة الخصم الأصلية حتى إدخال شهري صريح وتأكيده.", "This is a legacy entry. Its saved amounts and deduction basis remain unchanged until explicit monthly input is confirmed.")
              : tx("الإضافي والغياب الشهريان يُدخلان في الجدول الرئيسي. تفاصيل الأيام هنا أداة دعم فقط.", "Monthly overtime and absence are entered in the main table. Day details here are a supporting tool only.")}</p>
            {!selectedEntry.monthlySummary && <div className="mp-days-scroll" role="region" aria-label={tx("تفاصيل الأيام", "Daily attendance details")} tabIndex={0}>
              <table className="mp-days"><thead><tr><th scope="col">{tx("التاريخ", "Date")}</th><th scope="col">{tx("الحالة", "Status")}</th><th scope="col">{tx("وقت العمل أو الدقائق", "Worked time or minutes")}</th><th scope="col">{tx("المصدر", "Source")}</th><th scope="col">{tx("ملاحظة", "Note")}</th></tr></thead>
                <tbody>{dayRows.map((day) => <tr key={day.date}>
                  <td className="mp-day-date"><time dateTime={day.date}>{new Intl.DateTimeFormat(intlLocale(), { calendar: "gregory", timeZone: "Asia/Riyadh", day: "numeric", month: "short" }).format(new Date(`${day.date}T12:00:00+03:00`))}</time></td>
                  <td><select aria-label={`${tx("حالة اليوم", "Day status")} ${day.date}`} value={day.status} disabled={!canManage} onChange={(event) => {
                    const status = event.target.value as PayrollDayStatus;
                    setDayInputs((current) => { const next = { ...current }; delete next[`${month}-${selectedId}-${day.date}`]; return next; });
                    changeDay(selectedId!, day.date, { status, minutes: status === "pending" || status === "worked" ? null : 0 });
                  }}>{statuses.map((status) => <option key={status} value={status}>{statusLabel(status, ar)}</option>)}</select></td>
                  <td><input aria-label={`${tx("وقت العمل أو الدقائق", "Worked time or minutes")} ${day.date}`} placeholder={tx("مثال 08:30 أو 510", "e.g. 08:30 or 510")} disabled={!canManage || day.status !== "worked"}
                    value={day.input} onChange={(event) => setDayInputs((current) => ({ ...current, [`${month}-${selectedId}-${day.date}`]: event.target.value }))}
                    onBlur={(event) => {
                      const parsed = parseMinutes(event.target.value);
                      if (parsed === undefined || parsed === null) { setError(tx("أدخل مدة عمل من 0 إلى 1440 دقيقة بصيغة س:د أو بالدقائق.", "Enter worked time from 0 to 1440 minutes as HH:mm or minutes.")); return; }
                      setError(""); changeDay(selectedId!, day.date, { status: "worked", minutes: parsed });
                    }} /></td>
                  <td><span className="mp-source">{day.virtual ? "—" : day.source === "attendance" ? tx("حضور", "Attendance") : day.source === "import" ? tx("استيراد", "Import") : tx("يدوي", "Manual")}</span></td>
                  <td><input aria-label={`${tx("ملاحظة", "Note")} ${day.date}`} disabled={!canManage} value={day.note} onChange={(event) => changeDay(selectedId!, day.date, { note: event.target.value })} placeholder={tx("سبب التعديل", "Reason")} /></td>
                </tr>)}</tbody>
              </table>
            </div>}
            {canManage && !selectedEntry.monthlySummary && <p className="mp-locked-note">{tx("يلزم تدوين ملاحظة لكل يوم مصدره يدوي. الأيام المعلقة لا تُعامل كصفر مؤكد.", "Every manually sourced day requires a note. Pending days are never treated as confirmed zero.")}</p>}
          </fieldset>
        </div>
      </details>}

      {preview && <PayrollPreview
        preview={preview}
        ar={ar}
        canManage={!!canManage}
        busy={busy === "commit"}
        isImport={previewIsImport}
        importDiff={importDiff}
        tx={tx}
        number={number}
        money={money}
        employeeName={(userId) => {
          const employee = peopleById.get(userId);
          return employee ? employeeName(employee) : `${tx("موظف", "Employee")} ${number.format(userId)}`;
        }}
        displayRaw={displayRaw}
        onCommit={() => void commitPreview()}
        onCancel={() => { setPreview(null); setPreviewSource(null); }}
      />}
    </div>
  );
}
