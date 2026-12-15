import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Check, Download, Eye, FileDown, FileSpreadsheet, Gift, MinusCircle, Printer, RefreshCw, Search, ShieldCheck, Trash2, Upload, Users, X } from "lucide-react";
import i18n, { intlLocale, localizedName } from "../i18n";
import { hrApi } from "../lib/hr-api";
import { PayrollRosterEntry, type PayrollAddDraft } from "../components/payroll/PayrollRosterEntry";
import { PayrollRowActions } from "../components/payroll/PayrollRowActions";
import { PayrollAdjustmentForm } from "../components/payroll/PayrollAdjustmentForm";
import { PayrollSalaryMismatchAlert, salaryFieldLabel } from "../components/payroll/PayrollSalaryMismatchAlert";
import { calculateMonthlySummary } from "../../../shared/payroll-summary";
import { openPayrollPrintPreview } from "../lib/payroll-print-preview";
import { findPayrollSalaryMismatches, PAYROLL_REVIEWS_DEFAULT_LIMIT, type PayrollDay, type PayrollDayStatus, type PayrollEmployee, type PayrollEntry, type PayrollMonth, type PayrollPayslip, type PayrollPayslipsBatch, type PayrollPreview as PayrollPreviewData, type PayrollReview, type PayrollReviewAction, type PayrollReviewPage, type PayrollReviewSummary, type PayrollTotals } from "../../../shared/payroll";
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
  const [searchText, setSearchText] = useState("");
  const [rowFilter, setRowFilter] = useState<"all" | "with_overtime" | "with_absence" | "needs_review">("all");
  const [selectedRowIds, setSelectedRowIds] = useState<number[]>([]);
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reviewsPage, setReviewsPage] = useState<PayrollReviewPage | null>(null);
  const [reviewsOffset, setReviewsOffset] = useState(0);
  const [reviewsActionFilter, setReviewsActionFilter] = useState<"all" | PayrollReviewAction>("all");
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewsError, setReviewsError] = useState("");
  const [reviewDetails, setReviewDetails] = useState<Record<number, PayrollReview>>({});
  const [reviewDetailLoading, setReviewDetailLoading] = useState<Record<number, boolean>>({});
  const [reviewDetailErrors, setReviewDetailErrors] = useState<Record<number, string>>({});
  const requestId = useRef(0);
  const reviewsRequestId = useRef(0);
  const reviewDetailRequestIds = useRef<Record<number, number>>({});
  const currentMonth = useRef(month);
  const lastRefreshToken = useRef(refreshToken);
  const dirty = draft !== null;
  const addFormDirty = addRows.some((row) => !!row.search.trim() || row.selectedId !== null || row.overtime !== "" || row.absence !== "");
  const protectedDraft = dirty || Object.keys(dayInputs).length > 0 || addFormDirty || !!adjustmentTarget;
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
  const resetReviewHistory = useCallback((closePanel = false) => {
    reviewsRequestId.current++;
    reviewDetailRequestIds.current = {};
    if (closePanel) {
      setHistoryOpen(false);
      setReviewsActionFilter("all");
    }
    setReviewsPage(null);
    setReviewsOffset(0);
    setReviewsLoading(false);
    setReviewsError("");
    setReviewDetails({});
    setReviewDetailLoading({});
    setReviewDetailErrors({});
  }, []);
  const fetchReviewsPage = useCallback(async (
    targetMonth: string,
    offset: number,
    actionFilter: "all" | PayrollReviewAction = "all",
  ) => {
    const reqId = ++reviewsRequestId.current;
    setReviewsLoading(true);
    setReviewsError("");
    setReviewsOffset(offset);
    try {
      const params = new URLSearchParams({
        limit: String(PAYROLL_REVIEWS_DEFAULT_LIMIT),
        offset: String(offset),
      });
      if (actionFilter !== "all") params.set("action", actionFilter);
      const result = await hrApi<PayrollReviewPage>(
        `/payroll/${encodeURIComponent(targetMonth)}/reviews?${params.toString()}`,
        { headers: { "Content-Type": "application/json", "Accept-Language": i18n.language || "en" } },
      );
      if (reviewsRequestId.current !== reqId || currentMonth.current !== targetMonth) return;
      setReviewsPage(result);
    } catch (cause) {
      if (reviewsRequestId.current === reqId && currentMonth.current === targetMonth) {
        setReviewsError((cause as Error).message || tx("تعذر تحميل سجل المراجعات المالية.", "Could not load financial review history."));
      }
    } finally {
      if (reviewsRequestId.current === reqId && currentMonth.current === targetMonth) {
        setReviewsLoading(false);
      }
    }
  }, [ar]);
  const fetchReviewDetail = useCallback(async (targetMonth: string, targetRevision: number) => {
    const reqId = (reviewDetailRequestIds.current[targetRevision] ?? 0) + 1;
    reviewDetailRequestIds.current[targetRevision] = reqId;
    setReviewDetailLoading((current) => ({ ...current, [targetRevision]: true }));
    setReviewDetailErrors((current) => {
      const next = { ...current };
      delete next[targetRevision];
      return next;
    });
    try {
      const detail = await hrApi<PayrollReview>(
        `/payroll/${encodeURIComponent(targetMonth)}/reviews/${targetRevision}`,
        { headers: { "Content-Type": "application/json", "Accept-Language": i18n.language || "en" } },
      );
      if (reviewDetailRequestIds.current[targetRevision] !== reqId || currentMonth.current !== targetMonth) return;
      setReviewDetails((current) => ({ ...current, [targetRevision]: detail }));
    } catch (cause) {
      if (reviewDetailRequestIds.current[targetRevision] === reqId && currentMonth.current === targetMonth) {
        setReviewDetailErrors((current) => ({
          ...current,
          [targetRevision]: (cause as Error).message || tx("تعذر تحميل تفاصيل المراجعة.", "Could not load revision details."),
        }));
      }
    } finally {
      if (reviewDetailRequestIds.current[targetRevision] === reqId && currentMonth.current === targetMonth) {
        setReviewDetailLoading((current) => ({ ...current, [targetRevision]: false }));
      }
    }
  }, [ar]);
  const syncReviewHistoryAfterMutation = useCallback((targetMonth: string) => {
    resetReviewHistory(false);
    if (historyOpen) void fetchReviewsPage(targetMonth, 0, reviewsActionFilter);
  }, [resetReviewHistory, historyOpen, fetchReviewsPage, reviewsActionFilter]);
  const fetchPayroll = useCallback(async (targetMonth: string, id: number) => {
    setLoading(true); setBusy(""); setZipProgress(null); setError(""); setNotice(""); setData(null); resetReviewHistory(true);
    try {
      const result = await hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}`, { headers: { "Content-Type": "application/json", "Accept-Language": i18n.language || "en" } });
      if (requestId.current !== id || currentMonth.current !== targetMonth) return;
       setData(result); setDraft(null); setSelectedId(null); setSelectedRowIds([]); setDetailsOpen(false); setDayInputs({}); setMonthlyInputs({});
    } catch (cause) {
      if (requestId.current === id && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر تحميل مسير الرواتب.", "Could not load payroll."));
    } finally { if (requestId.current === id && currentMonth.current === targetMonth) setLoading(false); }
  }, [createBlankRows, resetReviewHistory]);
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
    setDraft(null); setSelectedRowIds([]); setMonthlyInputs({}); setDayInputs({}); setUpload(null);
    setAddRows(createBlankRows(Math.max(1, 10 - (data?.entries.length || 0))));
    setRefreshNonce((value) => value + 1);
  }, [refreshToken, protectedDraft, ar, createBlankRows, data?.entries.length]);

  const number = useMemo(() => new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }), [ar]);
  const money = (value: string | number | undefined) => value === undefined || value === null ? "—" : number.format(Number(value));
  const employeeName = (person: PayrollEmployee) => {
    const fallback = person.username && (ar || !/[\u0600-\u06ff]/.test(person.username)) ? person.username : `${tx("موظف", "Employee")} ${number.format(person.id)}`;
    return localizedName(person.nameAr, person.nameEn, fallback);
  };
  const reviewActorName = (review: PayrollReviewSummary) => {
    const fallback = review.actorUsername && (ar || !/[\u0600-\u06ff]/.test(review.actorUsername))
      ? review.actorUsername
      : `${tx("المستخدم", "User")} ${number.format(review.actorId)}`;
    return localizedName(review.actorNameAr, review.actorNameEn, fallback);
  };
  const peopleById = useMemo(() => new Map((data?.employees || []).map((person) => [person.id, person])), [data?.employees]);
  const entries = draft || data?.entries || [];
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
  useEffect(() => {
    setSelectedRowIds((current) => current.filter((id) => entries.some((entry) => entry.userId === id)));
  }, [entries]);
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
  const visibleEntries = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return entries.filter((entry) => {
      const person = peopleById.get(entry.userId) || { id: entry.userId, nameAr: null, nameEn: null, username: null };
      if (q) {
        const hay = `${employeeName(person)} ${person.nameAr || ""} ${person.nameEn || ""} ${person.username || ""} ${entry.userId}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (rowFilter === "all") return true;
      const rowTotals = totalsFor(entry);
      if (rowFilter === "with_overtime") return (rowTotals?.overtimeMinutes ?? 0) > 0 || (entry.monthlySummary?.overtimeHours ?? 0) > 0;
      if (rowFilter === "with_absence") return (rowTotals?.deductionMinutes ?? 0) > 0 || (entry.monthlySummary?.absenceDays ?? 0) > 0;
      if (rowFilter === "needs_review") return (rowTotals?.pending ?? 0) > 0 || salaryMismatchByUser.has(entry.userId);
      return true;
    });
  }, [entries, peopleById, searchText, rowFilter, monthlyInputs, draft, data?.totals, salaryMismatchByUser, ar]);
  const anyInvalidEdit = !!draft && Object.keys(monthlyInputs).some((id) => {
    const input = monthlyInputs[Number(id)];
    return !decimalInputValid(input.overtime, 744) || !decimalInputValid(input.absence, 30);
  });
  const needsRecalc = dirty || Object.keys(dayInputs).length > 0;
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
  const commitByPreviewId = async (targetMonth: string, previewId: string) => {
    return hrApi<PayrollMonth>(`/payroll/${encodeURIComponent(targetMonth)}/commit`, {
      method: "POST", headers: languageHeaders(), body: JSON.stringify({ previewId }),
    });
  };
  const emptyTable = async () => {
    if (!canManage || !data || busy || loading) return;
    if (!window.confirm(tx("إفراغ جميع سجلات مسير هذا الشهر؟ لن تُحذف حسابات الموظفين أو سجلات الحضور اليومي.", "Clear all records for this month's payroll? Employee accounts and daily attendance are not affected."))) return;
    const request = requestId.current, targetMonth = month;
    setBusy("commit"); setError(""); setNotice("");
    try {
      const previewResult = await hrApi<PayrollPreviewData>(`/payroll/${encodeURIComponent(targetMonth)}/preview`, {
        method: "POST", headers: languageHeaders(),
        body: JSON.stringify({ revision: data.revision, kind: "manual", entries: [] }),
      });
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      const saved = await commitByPreviewId(targetMonth, previewResult.id);
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      setData(saved); setDraft(null); setSelectedId(null); setSelectedRowIds([]); setDetailsOpen(false);
      clearTransient(10, false, []);
      syncReviewHistoryAfterMutation(targetMonth);
      setNotice(tx("تم إفراغ سجلات المسير بنجاح.", "Payroll records cleared."));
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === targetMonth) setError((cause as Error).message || tx("تعذر إفراغ المسير.", "Could not clear payroll."));
    } finally { if (requestId.current === request && currentMonth.current === targetMonth) setBusy(""); }
  };
  const removeEmployee = (userId: number, name: string) => {
    if (!canManage || busy) return;
    if (!window.confirm(tx(`إزالة ${name} من مسير هذا الشهر فقط؟ اضغط حفظ لتثبيت التعديل.`, `Remove ${name} from this month's payroll only? Save to persist.`))) return;
    setDraft(cloneEntries(entries.filter((entry) => entry.userId !== userId)));
    setMonthlyInputs((current) => Object.fromEntries(Object.entries(current).filter(([id]) => Number(id) !== userId)));
    setDayInputs((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${month}-${userId}-`))));
    if (selectedId === userId) { setSelectedId(null); setDetailsOpen(false); }
    setError(""); setNotice(tx("أزيل الموظف من المسودة. اضغط حفظ لتثبيت التعديل.", "Employee removed from draft. Save to persist."));
  };
  const changeMonth = (next: string) => {
    if (!next || next === month) return;
    if (busy === "commit" || busy === "approve" || busy === "reopen" || busy === "payslips-zip") return;
    if (protectedDraft && !window.confirm(tx("لديك تعديلات غير محفوظة. هل تريد تجاهلها والانتقال إلى شهر آخر؟", "You have unsaved changes. Discard them and switch months?"))) return;
    requestId.current++; currentMonth.current = next;
    resetReviewHistory(true);
    setDraft(null); setSelectedId(null); setSelectedRowIds([]); setDetailsOpen(false); setError(""); setNotice(""); clearTransient(); setMonth(next);
  };
  const ensureDraft = () => { if (data) setDraft((current) => current || cloneEntries(data.entries || [])); };
  const updateEntry = (userId: number, update: (entry: PayrollEntry) => PayrollEntry) => {
    if (!canManage || busy) return;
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
    setError("");
  };
  const handleMonthlyInput = (userId: number, field: keyof MonthlyInput, value: string) => {
    if (!canManage || busy) return;
    if (!draft) ensureDraft();
    const existing = entries.find((item) => item.userId === userId);
    const initial = monthlyInputs[userId] || {
      overtime: existing?.monthlySummary ? String(Math.round(existing.monthlySummary.overtimeHours))
        : existing ? String(Math.round((totalsFor(existing)?.baseOvertimeMinutes ?? totalsFor(existing)?.overtimeMinutes ?? 0) / 60)) : "",
      absence: existing?.monthlySummary ? String(Math.round(existing.monthlySummary.absenceDays))
        : existing ? String(Math.round((totalsFor(existing)?.baseDeductionMinutes ?? totalsFor(existing)?.deductionMinutes ?? 0) /
          ((existing.ruleSnapshot?.dailyBasicHours ?? 8) * 60))) : "",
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

  const applyPayrollAction = async (kind: "attendance" | "manual") => {
    if (!canManage || !data || busy) return;
    if (kind === "attendance" && (entries.length > 0 || protectedDraft) &&
        !window.confirm(tx("سحب السجلات الفعلية من سجل الحضور اليومي لهذا الشهر؟ سيُحفظ المسير مباشرة مع الحفاظ على المكافآت والخصومات الإدارية الموثقة.", "Pull actual records from daily attendance for this month? Payroll will be saved directly while preserving audited rewards and deductions."))) return;
    if (kind === "manual" && !draft) { setError(tx("لا توجد تعديلات لحفظها.", "There are no changes to save.")); return; }
    if (kind === "manual") {
      const incomplete = Object.entries(monthlyInputs).find(([, input]) => !decimalInputValid(input.overtime, 744) || !decimalInputValid(input.absence, 30));
      if (incomplete) {
        const userId = Number(incomplete[0]); setSelectedId(userId);
        setError(tx("أدخل ساعات إضافي وأيام غياب صحيحة لكلا الحقلين.", "Enter valid overtime and absence in both fields."));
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
        setError(tx("أكمل مدة العمل وأضف ملاحظة لكل تعديل يومي قبل الحفظ.", "Complete worked minutes and add a note for each manual day before saving."));
        return;
      }
    }
    const request = requestId.current, requestMonth = month;
    const manualEntries = kind === "manual" ? (draft || []).map((entry) => {
      const input = monthlyInputs[entry.userId];
      return input ? { ...entry, calculationVersion: 3 as const, monthlySummary: { overtimeHours: Math.round(Number(input.overtime)), absenceDays: Math.round(Number(input.absence)) } } : entry;
    }) : undefined;
    setBusy(kind === "attendance" ? "attendance" : "commit"); setError(""); setNotice("");
    try {
      const previewResult = await hrApi<PayrollPreviewData>(`/payroll/${encodeURIComponent(requestMonth)}/preview`, {
        method: "POST", headers: languageHeaders(),
        body: JSON.stringify({ revision: data.revision, kind, ...(kind === "manual" ? { entries: manualEntries } : { replaceManual: true }) }),
      });
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      const saved = await commitByPreviewId(requestMonth, previewResult.id);
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      setData(saved); setDraft(null); setSelectedId(null); setDetailsOpen(false);
      clearTransient(Math.max(1, 10 - saved.entries.length), kind === "manual", saved.entries);
      syncReviewHistoryAfterMutation(requestMonth);
      setNotice(kind === "attendance"
        ? tx("تم سحب السجلات الفعلية من سجل الحضور اليومي وحفظ المسير.", "Pulled actual records from daily attendance and saved payroll.")
        : tx("تم حفظ تعديلات مسير الرواتب.", "Payroll changes saved."));
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر حفظ المسير.", "Could not save payroll."));
    } finally { if (requestId.current === request && currentMonth.current === requestMonth) setBusy(""); }
  };

  const applyImportFile = async () => {
    if (!canManage || !data || !upload || busy) return;
    if (!window.confirm(tx("استيراد ملف Excel واستبدال سجلات هذا الشهر مباشرة؟", "Import Excel file and replace this month's records directly?"))) return;
    const request = requestId.current, requestMonth = month;
    setBusy("import"); setError(""); setNotice("");
    const form = new FormData(); form.append("file", upload); form.append("revision", String(data.revision));
    try {
      const response = await fetch(`/api/hr/payroll/${encodeURIComponent(requestMonth)}/import-preview`, {
        method: "POST", credentials: "include", headers: { "Accept-Language": language || "en" }, body: form,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || tx("تعذر استيراد ملف Excel.", "Could not import the Excel file."));
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      const saved = await commitByPreviewId(requestMonth, (result as PayrollPreviewData).id);
      if (requestId.current !== request || currentMonth.current !== requestMonth) return;
      setData(saved); setDraft(null); setSelectedId(null); setDetailsOpen(false);
      clearTransient(Math.max(1, 10 - saved.entries.length), false, saved.entries);
      syncReviewHistoryAfterMutation(requestMonth);
      setNotice(tx("تم استيراد ملف Excel وحفظ المسير.", "Excel file imported and payroll saved."));
    } catch (cause) {
      if (requestId.current === request && currentMonth.current === requestMonth) setError((cause as Error).message || tx("تعذر استيراد ملف Excel.", "Could not import the Excel file."));
    } finally { if (requestId.current === request && currentMonth.current === requestMonth) setBusy(""); }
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
      syncReviewHistoryAfterMutation(targetMonth);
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
      : !(reviewDetails[selectedRevision]?.entries.length)) return;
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
    if (!canManage || busy) return;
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
    const roundedOt = Math.round(Number(addRow.overtime));
    const roundedAbsence = Math.round(Number(addRow.absence));
    const fresh: PayrollEntry = {
      userId, salary: profile.salary, food: profile.food, other: profile.other, calculationVersion: 3,
      monthlySummary: { overtimeHours: roundedOt, absenceDays: roundedAbsence }, days: [],
    };
    const nextCount = entries.length + 1;
    setDraft((current) => [...(current || cloneEntries(data?.entries || [])), fresh]);
    setMonthlyInputs((current) => ({ ...current, [userId]: { overtime: String(roundedOt), absence: String(roundedAbsence) } }));
    setAddRows((current) => normalizeAddRows(current.filter((row) => row.key !== rowKey), nextCount));
    setSelectedId(userId); setError(""); setNotice("");
  };
  const updateEntryField = (userId: number, field: "salary" | "food" | "other", value: string) => updateEntry(userId, (entry) => ({ ...entry, [field]: value }));
  const openAdjustment = (userId: number, type: "reward_overtime" | "deduction_absence") => {
    if (!canManage || busy) return;
    if (protectedDraft || !data?.entries.some(entry => entry.userId === userId)) {
      setError(tx("احفظ المسودة أولًا قبل إضافة مكافأة أو خصم إداري.", "Save the draft first before adding a reward or deduction.")); return;
    }
    setAdjustmentTarget({ userId, type }); setError("");
  };
  const applyAdjustment = async (amount: number, unit: "days" | "hours", reason: string) => {
    if (!adjustmentTarget || !data || busy) return;
    const request = requestId.current, targetMonth = month, targetType = adjustmentTarget.type;
    setBusy("adjustment"); setError(""); setNotice("");
    try {
      const previewResult = await hrApi<PayrollPreviewData>(`/payroll/${encodeURIComponent(targetMonth)}/adjustment-preview`, {
        method: "POST", headers: languageHeaders(),
        body: JSON.stringify({ revision: data.revision, ...adjustmentTarget, amount, unit, reason }),
      });
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      const saved = await commitByPreviewId(targetMonth, previewResult.id);
      if (requestId.current !== request || currentMonth.current !== targetMonth) return;
      setData(saved); setDraft(null); setAdjustmentTarget(null);
      syncReviewHistoryAfterMutation(targetMonth);
      setNotice(targetType === "reward_overtime"
        ? tx("تمت إضافة المكافأة الإدارية (ساعات) وحفظ المسير.", "Administrative reward (hours) added and saved.")
        : tx("تمت إضافة الخصم الإداري (أيام غياب) وحفظ المسير.", "Administrative deduction (absence days) added and saved."));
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

  return (
    <div className="monthly-payroll" dir={ar ? "rtl" : "ltr"}>
      <header className="mp-toolbar">
        <div className="mp-heading">
          <span className="mp-eyebrow">{tx("الموارد البشرية / الرواتب", "HUMAN RESOURCES / PAYROLL")}</span>
          <h2>{tx("مسير الرواتب الشهري", "Monthly payroll")}</h2>
          <p className="mp-helper-note">{tx("اسحب السجلات من الحضور اليومي أو عدّلها يدويًا وأضف المكافآت (ساعات) والخصومات (أيام غياب).", "Pull records from daily attendance, edit manually, or add rewards (hours) and deductions (absence days).")}</p>
        </div>
        <div className="mp-toolbar-actions">
          <label className="mp-field">
            <input aria-label={tx("شهر مسير الرواتب", "Payroll month")} title={tx("شهر مسير الرواتب", "Payroll month")} className="mp-month" type="month" value={month} disabled={busy === "commit" || busy === "approve" || busy === "reopen" || busy === "payslips-zip"} onChange={(event) => changeMonth(event.target.value)} />
          </label>
          <button type="button" data-testid="payroll-attendance-import" className="mp-btn soft" disabled={!canManage || !!busy || loading}
            title={tx("سحب السجلات الفعلية من سجل الحضور اليومي وحفظها", "Pull actual records from daily attendance")}
            onClick={() => void applyPayrollAction("attendance")}>
            <RefreshCw size={15} aria-hidden="true" />{busy === "attendance" ? tx("جارٍ السحب…", "Pulling…") : tx("سحب من الحضور", "Pull attendance")}
          </button>
          <button type="button" data-testid="payroll-clear" className="mp-btn danger" disabled={!canManage || !!busy || loading}
            title={tx("إفراغ جميع سجلات هذا الشهر", "Clear all records for this month")}
            onClick={() => void emptyTable()}>
            <Trash2 size={15} aria-hidden="true" />{tx("إفراغ", "Clear")}
          </button>
          <button type="button" data-testid="payroll-save-preview" className="mp-btn primary" disabled={!canManage || !!busy || loading || !dirty}
            title={tx("حفظ التعديلات اليدوية", "Save manual changes")}
            onClick={() => void applyPayrollAction("manual")}>
            <Check size={15} aria-hidden="true" />{busy === "commit" ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ", "Save")}
          </button>
          <div className="mp-icon-group" role="group" aria-label={tx("أدوات الطباعة والتصدير", "Print and export tools")}>
            <button type="button" className="mp-icon-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1}
              title={tx("طباعة مباشرة A4", "Direct A4 print")} aria-label={tx("طباعة مباشرة A4", "Direct A4 print")}
              onClick={() => void exportSaved("direct")}><Printer size={15} aria-hidden="true" /></button>
            <button type="button" className="mp-icon-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1}
              title={tx("معاينة التقرير", "Preview report")} aria-label={tx("معاينة التقرير", "Preview report")}
              onClick={() => void exportSaved("print")}><Eye size={15} aria-hidden="true" /></button>
            <button type="button" data-testid="payroll-export-excel" className="mp-icon-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1}
              title={tx("تصدير Excel", "Export Excel")} aria-label={tx("تصدير Excel", "Export Excel")}
              onClick={() => void exportExcel()}><FileSpreadsheet size={15} aria-hidden="true" /></button>
            <button type="button" className="mp-icon-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1}
              title={tx("تنزيل PDF", "Download PDF")} aria-label={tx("تنزيل PDF", "Download PDF")}
              onClick={() => void exportSaved("pdf")}><FileDown size={15} aria-hidden="true" /></button>
            <button type="button" data-testid="payroll-export-payslips-zip" className="mp-icon-btn" disabled={loading || !!busy || protectedDraft || !data?.entries.length || data.revision < 1}
              title={zipProgress ? tx(`جارٍ تجهيز القسائم (${number.format(zipProgress.done)}/${number.format(zipProgress.total)})`, `Preparing payslips (${number.format(zipProgress.done)}/${number.format(zipProgress.total)})`) : tx("تنزيل قسائم الشهر (ZIP)", "Download month payslips (ZIP)")}
              aria-label={tx("تنزيل قسائم الشهر (ZIP)", "Download month payslips (ZIP)")}
              onClick={() => void exportPayslipsZip()}><Archive size={15} aria-hidden="true" /></button>
          </div>
        </div>
      </header>
      {error && <div className="mp-alert error" role="alert">{error}</div>}
      {(data?.configIssues ?? []).map((issue, index) => <div key={index} className="mp-alert warning" role="status">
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

      {data && <details className="mp-supporting-tools" open={supportOpen} onToggle={(event) => {
        if (event.currentTarget.open !== supportOpen) setSupportOpen(event.currentTarget.open);
      }}>
        <summary>{tx("أدوات إضافية · استيراد Excel وتحديث", "Additional tools · Excel import & refresh")}</summary>
        <div className="mp-add-row">
          <button type="button" className="mp-btn" disabled={!!busy || loading} onClick={() => {
            if (protectedDraft && !window.confirm(tx("تجاهل التعديلات غير المحفوظة وتحديث المسير؟", "Discard unsaved changes and refresh payroll?"))) return;
            setDraft(null); clearTransient(); setRefreshNonce((value) => value + 1);
          }}><RefreshCw size={15} aria-hidden="true" />{tx("تحديث", "Refresh")}</button>
          <button type="button" className="mp-btn soft" disabled={!!busy || loading} onClick={() => void downloadTemplate()}><Download size={15} aria-hidden="true" />{busy === "template" ? tx("جارٍ التنزيل…", "Downloading…") : tx("نموذج Excel", "Excel template")}</button>
          {canManage && <>
            <label className="mp-field">
              <input id="mp-import-file" data-testid="payroll-import-file" aria-label={tx("ملف Excel للاستيراد", "Excel file for import")} type="file" accept=".xlsx" disabled={!!busy} onChange={(event) => { setUpload(event.target.files?.[0] || null); setError(""); }} />
            </label>
            <button type="button" data-testid="payroll-import-preview" className="mp-btn primary" disabled={!upload || !!busy || loading} onClick={() => void applyImportFile()}><Upload size={15} aria-hidden="true" />{busy === "import" ? tx("جارٍ الاستيراد…", "Importing…") : tx("استيراد وحفظ", "Import & save")}</button>
          </>}
        </div>
      </details>}

      {adjustmentTarget && <PayrollAdjustmentForm key={`${adjustmentTarget.userId}-${adjustmentTarget.type}`} ar={ar}
        employee={employeeName(peopleById.get(adjustmentTarget.userId)!)} type={adjustmentTarget.type} busy={!!busy}
        onSubmit={(amount, unit, reason) => void applyAdjustment(amount, unit, reason)} onCancel={() => setAdjustmentTarget(null)} />}

      <section className="mp-summary" aria-label={tx("ملخص مسير الرواتب", "Payroll register")}>
        <div className="mp-section-head">
          <div>
            <h3>{tx("بنود الرواتب", "Payroll entries")}</h3>
            <p className="mp-helper-note">{data ? `${tx("المراجعة", "Rev")} ${number.format(data.revision)} · ${number.format(entries.length)} ${tx("موظفًا", "employees")}` : ""}</p>
          </div>
          <div className="mp-filter-bar">
            <label className="mp-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={searchText}
                placeholder={tx("بحث بالموظف…", "Search employee…")}
                aria-label={tx("بحث في بنود الرواتب", "Search payroll entries")}
                onChange={(event) => setSearchText(event.target.value)}
              />
            </label>
            <select
              className="mp-filter-select"
              value={rowFilter}
              aria-label={tx("تصفية بنود الرواتب", "Filter payroll entries")}
              onChange={(event) => setRowFilter(event.target.value as typeof rowFilter)}
            >
              <option value="all">{tx("كل السجلات", "All records")}</option>
              <option value="with_overtime">{tx("لديهم إضافي", "With overtime")}</option>
              <option value="with_absence">{tx("لديهم غياب", "With absence")}</option>
              <option value="needs_review">{tx("تحتاج مراجعة", "Needs review")}</option>
            </select>
            {selectedRowIds.length > 0 && (
              <span className="mp-selection-pill">
                <span>{tx(`محدد: ${number.format(selectedRowIds.length)}`, `Selected: ${number.format(selectedRowIds.length)}`)}</span>
                <button type="button" className="mp-selection-clear" title={tx("إلغاء التحديد", "Clear selection")} aria-label={tx("إلغاء التحديد", "Clear selection")} onClick={() => setSelectedRowIds([])}>
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            <span className="mp-status-tag">{data?.status === "approved" ? tx("معتمد ومقفل", "Approved") : tx("مسودة", "Draft")}</span>
            <span className={`mp-ready ${ready && !anyInvalidEdit && !needsRecalc ? "yes" : "no"}`} aria-live="polite">
              {ready && !anyInvalidEdit && !needsRecalc ? tx("محفوظ", "Saved") : anyInvalidEdit ? tx("مدخلات ناقصة", "Incomplete") : needsRecalc ? tx("غير محفوظ", "Unsaved") : tx("مراجعة", "Review")}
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
                  <th scope="col" className="mp-col-select mp-head-identity">
                    <input
                      type="checkbox"
                      className="mp-row-checkbox"
                      aria-label={tx("تحديد الكل", "Select all")}
                      title={tx("تحديد الكل", "Select all")}
                      checked={visibleEntries.length > 0 && visibleEntries.every((entry) => selectedRowIds.includes(entry.userId))}
                      onChange={(event) =>
                        setSelectedRowIds(event.target.checked ? visibleEntries.map((entry) => entry.userId) : [])
                      }
                    />
                  </th>
                  <th scope="col" className="mp-col-num mp-head-identity">{tx("م", "#")}</th>
                  <th scope="col" className="mp-employee-col mp-head-identity mp-group-end">{tx("الموظف", "Employee")}</th>
                  <th scope="col" className="mp-head-punches" title={tx("أيام الحضور = 30 − أيام الغياب", "Attendance days = 30 − absence days")}>{tx("أيام الحضور", "Attended")}</th>
                  <th scope="col" className="mp-head-punches" title={tx("ساعات العمل الإضافي (+ مكافأة إدارية بالساعات)", "Overtime hours (+ administrative reward in hours)")}>{tx("س. الإضافي", "OT hrs")}</th>
                  <th scope="col" className="mp-head-punches mp-group-end" title={tx("أيام الغياب (+ خصم إداري بأيام غياب)", "Absence days (+ administrative deduction in days)")}>{tx("أيام الغياب", "Absence")}</th>
                  <th scope="col" className="mp-head-hours">{tx("قيمة الإضافي", "OT pay")}</th>
                  <th scope="col" className="mp-head-hours mp-net-cell mp-group-end">{tx("صافي الراتب", "Net salary")}</th>
                  <th scope="col" className="mp-col-actions mp-head-meta">{tx("إجراء", "Action")}</th>
                </tr></thead>
                <tbody>{visibleEntries.map((entry, index) => {
                  const person = peopleById.get(entry.userId) || { id: entry.userId, nameAr: null, nameEn: null, username: null };
                  const name = employeeName(person), rowTotals = totalsFor(entry), input = setEntrySummaryInputs(entry);
                  const currentMonthly = monthlyInputs[entry.userId];
                  const hasCalculation = !!rowTotals && !(currentMonthly && (!decimalInputValid(input.overtime, 744) || !decimalInputValid(input.absence, 30)));
                  const baseOt = rowTotals?.baseOvertimeMinutes ?? rowTotals?.overtimeMinutes;
                  const baseAbsence = rowTotals?.baseDeductionMinutes ?? rowTotals?.deductionMinutes;
                  const dayMinutes = (entry.ruleSnapshot?.dailyBasicHours ?? 8) * 60;
                  const otHours = currentMonthly ? input.overtime : entry.monthlySummary ? String(Math.round(entry.monthlySummary.overtimeHours)) : baseOt == null ? "" : String(Math.round(baseOt / 60));
                  const absenceDays = currentMonthly ? input.absence : entry.monthlySummary ? String(Math.round(entry.monthlySummary.absenceDays)) : baseAbsence == null ? "" : String(Math.round(baseAbsence / dayMinutes));
                  const attendDays = currentMonthly ? decimalInputValid(input.absence, 30) ? number.format(30 - Math.round(Number(input.absence))) : "—"
                    : rowTotals ? number.format(30 - Math.round(rowTotals.deductionMinutes / dayMinutes))
                      : entry.monthlySummary ? number.format(30 - Math.round(entry.monthlySummary.absenceDays)) : "—";
                  const noSavedEmployee = !data.entries.some((saved) => saved.userId === entry.userId);
                  const rowMismatch = salaryMismatchByUser.get(entry.userId);
                  const isSelected = selectedRowIds.includes(entry.userId);
                  const exportReason = protectedDraft ? tx("احفظ التعديلات أولًا لتصدير القسيمة.", "Save changes first to export payslip.")
                    : data.revision < 1 || noSavedEmployee ? tx("لا توجد قسيمة محفوظة لهذا الموظف بعد.", "No saved payslip for this employee yet.") : "";
                  return (
                    <tr key={entry.userId} className={`mp-payroll-row${isSelected ? " is-selected" : ""}`}>
                      <td className="mp-col-select">
                        <input
                          type="checkbox"
                          className="mp-row-checkbox"
                          aria-label={tx(`تحديد ${name}`, `Select ${name}`)}
                          checked={isSelected}
                          onChange={(event) =>
                            setSelectedRowIds((current) =>
                              event.target.checked
                                ? Array.from(new Set([...current, entry.userId]))
                                : current.filter((id) => id !== entry.userId),
                            )
                          }
                        />
                      </td>
                      <td className="mp-row-number">{number.format(index + 1)}</td>
                      <th scope="row" className="mp-employee-col mp-group-end" title={`${name} · ID ${entry.userId}`}>
                        <div className="mp-employee-identity">
                          <span className="mp-name">{name}</span>
                          {rowMismatch && <small className="mp-mismatch-tag" data-testid={`payroll-row-mismatch-${entry.userId}`}>{tx("يختلف عن سجل الرواتب", "Differs from register")}</small>}
                          {!!rowTotals?.pending && <small className="mp-field-error">{tx("معلق", "Pending")}: {number.format(rowTotals.pending)}</small>}
                        </div>
                      </th>
                      <td className="mp-numeric"><span className="mp-money">{attendDays}</span></td>
                      <td>
                        <div className="mp-input-with-adj">
                          <input data-testid={`payroll-row-overtime-${entry.userId}`} className="mp-inline-input" aria-label={`${tx("ساعات إضافي", "Overtime hours")} — ${name}`} aria-invalid={!!currentMonthly && !decimalInputValid(input.overtime, 744)} aria-describedby={currentMonthly && !decimalInputValid(input.overtime, 744) ? `mp-ot-error-${entry.userId}` : undefined} type="number" min="0" max="744" step="0.01" inputMode="decimal" value={otHours}
                            disabled={!canManage || !!busy} onChange={(event) => handleMonthlyInput(entry.userId, "overtime", event.target.value)} />
                          {canManage && <button className="mp-adj-icon-btn is-reward" type="button" disabled={!!busy}
                            title={tx("إضافة مكافأة إدارية (ساعات)", "Add administrative reward (hours)")}
                            aria-label={`${tx("إضافة مكافأة (ساعات)", "Add reward (hours)")} — ${name}`}
                            onClick={() => openAdjustment(entry.userId, "reward_overtime")}><Gift size={13} aria-hidden="true" /></button>}
                        </div>
                        {currentMonthly && !decimalInputValid(input.overtime, 744) && <small id={`mp-ot-error-${entry.userId}`} className="mp-field-error">{tx("0 إلى 744", "0–744")}</small>}
                        {!!rowTotals?.rewardOvertimeMinutes && <small className="mp-adj-note">{tx("مع المكافأة", "With reward")}: {number.format(rowTotals.overtimeMinutes / 60)}</small>}
                        {rowTotals?.overtimeBySource && (rowTotals.overtimeBySource.officialHolidayMinutes > 0 || rowTotals.overtimeBySource.weeklyRestAndHolidayMinutes > 0 || rowTotals.overtimeBySource.weeklyRestMinutes > 0) && (
                          <small className="mp-sub">
                            {[
                              (rowTotals.overtimeBySource.officialHolidayMinutes + rowTotals.overtimeBySource.weeklyRestAndHolidayMinutes) > 0
                                ? `${tx("عطلة", "Holiday")}: ${number.format((rowTotals.overtimeBySource.officialHolidayMinutes + rowTotals.overtimeBySource.weeklyRestAndHolidayMinutes) / 60)}`
                                : null,
                              rowTotals.overtimeBySource.weeklyRestMinutes > 0
                                ? `${tx("راحة", "Rest")}: ${number.format(rowTotals.overtimeBySource.weeklyRestMinutes / 60)}`
                                : null,
                              rowTotals.overtimeBySource.regularMinutes > 0
                                ? `${tx("اعتيادي", "Regular")}: ${number.format(rowTotals.overtimeBySource.regularMinutes / 60)}`
                                : null,
                            ].filter(Boolean).join(" · ")}
                          </small>
                        )}
                      </td>
                      <td className="mp-group-end">
                        <div className="mp-input-with-adj">
                          <input data-testid={`payroll-row-absence-${entry.userId}`} className="mp-inline-input" aria-label={`${tx("أيام غياب", "Absence days")} — ${name}`} aria-invalid={!!currentMonthly && !decimalInputValid(input.absence, 30)} aria-describedby={currentMonthly && !decimalInputValid(input.absence, 30) ? `mp-absence-error-${entry.userId}` : undefined} type="number" min="0" max="30" step="0.01" inputMode="decimal" value={absenceDays}
                            disabled={!canManage || !!busy} onChange={(event) => handleMonthlyInput(entry.userId, "absence", event.target.value)} />
                          {canManage && <button className="mp-adj-icon-btn is-deduct" type="button" disabled={!!busy}
                            title={tx("إضافة خصم إداري (أيام غياب)", "Add administrative deduction (absence days)")}
                            aria-label={`${tx("إضافة خصم (أيام غياب)", "Add deduction (absence days)")} — ${name}`}
                            onClick={() => openAdjustment(entry.userId, "deduction_absence")}><MinusCircle size={13} aria-hidden="true" /></button>}
                        </div>
                        {currentMonthly && !decimalInputValid(input.absence, 30) && <small id={`mp-absence-error-${entry.userId}`} className="mp-field-error">{tx("0 إلى 30", "0–30")}</small>}
                        {!!rowTotals?.manualDeductionMinutes && <small className="mp-adj-note is-deduct">{tx("مع الخصم", "With deduction")}: {number.format(rowTotals.deductionMinutes / dayMinutes)}</small>}
                      </td>
                      <td className="mp-numeric"><span className="mp-money">{hasCalculation ? money(rowTotals?.overtime) : "—"}</span></td>
                      <td className="mp-numeric mp-net-cell mp-group-end"><strong className="mp-money">{hasCalculation ? money(rowTotals?.net) : "—"}</strong></td>
                      <td className="mp-col-actions">
                        <PayrollRowActions employee={name} ar={ar} disabled={loading || !!busy || protectedDraft || data.revision < 1 || noSavedEmployee} exportReason={exportReason}
                          removeDisabled={!canManage || !!busy} onRemove={() => removeEmployee(entry.userId, name)}
                          onReview={() => { setSelectedId(entry.userId); setDetailsOpen(true); }} onPrint={() => void exportPayslip(entry.userId, "print")} onDownload={() => void exportPayslip(entry.userId, "pdf")} />
                      </td>
                    </tr>
                  );
                })}
                  {canManage && !searchText.trim() && rowFilter === "all" && addRows.map((row, index) => (
                    <PayrollRosterEntry
                      key={row.key}
                      tx={tx}
                      row={row}
                      rowNumber={number.format(entries.length + index + 1)}
                      first={index === 0}
                      choices={choicesForAddRow(row)}
                      employeeName={employeeName}
                      busy={!!busy}
                      preview={false}
                      canManage={!!canManage}
                      onChange={updateAddRow}
                      onSubmit={addEmployee}
                    />
                  ))}
                </tbody>
              </table>
              {!visibleEntries.length && <div className="mp-empty"><Users size={18} aria-hidden="true" /> {entries.length ? tx("لا توجد نتائج مطابقة للبحث أو التصفية.", "No entries match your search or filter.") : tx("لا توجد بنود لهذا الشهر. اسحب من الحضور أو أضف موظفًا يدويًا.", "No payroll entries for this month. Pull from attendance or add manually.")}</div>}
            </div>
          </>}
      </section>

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
        <details
          className="mp-history"
          open={historyOpen}
          onToggle={(event) => {
            const nextOpen = event.currentTarget.open;
            if (nextOpen !== historyOpen) {
              setHistoryOpen(nextOpen);
              if (nextOpen && !reviewsPage && !reviewsLoading) {
                void fetchReviewsPage(month, 0, reviewsActionFilter);
              }
            }
          }}
        >
          <summary data-testid="payroll-reviews-summary">
            {tx("سجل المراجعات المالية", "Financial review history")} ({number.format(reviewsActionFilter === "all" ? (reviewsPage?.total ?? data.reviewCount ?? 0) : (data.reviewCount ?? 0))})
          </summary>
          <div className="mp-history-toolbar">
            <p className="mp-history-note">{tx("يبدأ السجل من تفعيل هذه الميزة؛ لا يعيد إنشاء المراجعات التاريخية السابقة.", "History starts when this feature is enabled; earlier revisions are not reconstructed.")}</p>
            <div className="mp-history-filter">
              <select
                className="mp-filter-select"
                data-testid="payroll-reviews-action-filter"
                aria-label={tx("تصفية سجل المراجعات حسب نوع الإجراء", "Filter review history by action")}
                value={reviewsActionFilter}
                disabled={reviewsLoading}
                onChange={(event) => {
                  const nextFilter = event.target.value as "all" | PayrollReviewAction;
                  setReviewsActionFilter(nextFilter);
                  void fetchReviewsPage(month, 0, nextFilter);
                }}
              >
                <option value="all">{tx("كل الإجراءات", "All actions")}</option>
                <option value="save">{tx("حفظ", "Saved")}</option>
                <option value="approve">{tx("اعتماد وإقفال", "Approved and locked")}</option>
                <option value="reopen">{tx("إعادة فتح", "Reopened")}</option>
              </select>
              {reviewsPage && reviewsActionFilter !== "all" && (
                <span className="mp-status-tag" data-testid="payroll-reviews-filtered-count">
                  {number.format(reviewsPage.total)}
                </span>
              )}
            </div>
          </div>
          {reviewsError && (
            <div className="mp-alert error" role="alert">
              <span>{reviewsError}</span>{" "}
              <button type="button" className="mp-btn" disabled={reviewsLoading} onClick={() => void fetchReviewsPage(month, reviewsOffset, reviewsActionFilter)}>
                {tx("إعادة المحاولة", "Retry")}
              </button>
            </div>
          )}
          {reviewsLoading && !reviewsPage && (
            <p role="status">{tx("جارٍ تحميل سجل المراجعات المالية…", "Loading financial review history…")}</p>
          )}
          {reviewsPage && reviewsPage.reviews.length === 0 && !reviewsLoading && (
            <p>
              {reviewsActionFilter === "all"
                ? tx("لا توجد مراجعات مالية محفوظة لهذا الشهر بعد.", "No saved financial reviews for this month yet.")
                : tx("لا توجد مراجعات مطابقة لنوع الإجراء المختار.", "No financial reviews match the selected action.")}
            </p>
          )}
          {(reviewsPage?.reviews || []).map((review) => {
            const detail = reviewDetails[review.revision];
            const detailLoading = !!reviewDetailLoading[review.revision];
            const detailError = reviewDetailErrors[review.revision];
            return (
              <details
                key={review.id}
                className="mp-change"
                data-testid={`payroll-review-item-${review.revision}`}
                onToggle={(event) => {
                  if (event.currentTarget.open && !detail && !detailLoading) {
                    void fetchReviewDetail(month, review.revision);
                  }
                }}
              >
                <summary>
                  {tx("مراجعة", "Revision")} {number.format(review.revision)} · {review.action === "save" ? tx("حفظ", "Saved") : review.action === "approve" ? tx("اعتماد وإقفال", "Approved and locked") : tx("إعادة فتح", "Reopened")} · {reviewActorName(review)} · {new Intl.DateTimeFormat(intlLocale(), { calendar: "gregory", dateStyle: "medium", timeStyle: "short" }).format(new Date(review.createdAt))}
                </summary>
                {review.reason && <p>{tx("السبب", "Reason")}: {review.reason}</p>}
                {detailLoading && (
                  <p role="status">{tx("جارٍ تحميل تفاصيل المراجعة…", "Loading revision details…")}</p>
                )}
                {detailError && (
                  <div className="mp-alert error" role="alert">
                    <span>{detailError}</span>{" "}
                    <button type="button" className="mp-btn" disabled={detailLoading} onClick={() => void fetchReviewDetail(month, review.revision)}>
                      {tx("إعادة المحاولة", "Retry")}
                    </button>
                  </div>
                )}
                {detail && (
                  <>
                    <p>{tx("صافي الرواتب المسجل", "Recorded net payroll")}: {money(Object.values(detail.totals).reduce((sum, item) => sum + Number(item.net), 0))}</p>
                    <button
                      type="button"
                      className="mp-btn"
                      data-testid={`payroll-review-excel-${review.revision}`}
                      disabled={loading || !!busy || !detail.entries.length}
                      aria-label={`${tx("تنزيل Excel للمراجعة", "Download Excel for revision")} ${number.format(review.revision)}`}
                      title={tx("ينزّل بيانات هذه المراجعة المحفوظة فقط، دون التعديلات غير المحفوظة.", "Downloads only this saved revision, without unsaved changes.")}
                      onClick={() => void exportExcel(review.revision)}
                    >
                      <FileDown size={15} aria-hidden="true" />
                      {busy === `excel-${review.revision}` ? tx("جارٍ التنزيل…", "Downloading…") : tx("تنزيل Excel لهذه المراجعة", "Download this revision as Excel")}
                    </button>
                    <pre>{displayRaw(JSON.stringify(detail.entries))}</pre>
                  </>
                )}
              </details>
            );
          })}
          {reviewsPage && reviewsPage.total > reviewsPage.limit && (
            <div className="mp-history-pager" data-testid="payroll-reviews-pager">
              <span>
                {tx(
                  `عرض ${number.format(reviewsPage.offset + 1)}–${number.format(reviewsPage.offset + reviewsPage.reviews.length)} من ${number.format(reviewsPage.total)}`,
                  `Showing ${number.format(reviewsPage.offset + 1)}–${number.format(reviewsPage.offset + reviewsPage.reviews.length)} of ${number.format(reviewsPage.total)}`,
                )}
              </span>
              <div className="mp-history-pager-actions">
                <button
                  type="button"
                  className="mp-btn"
                  data-testid="payroll-reviews-prev"
                  disabled={reviewsLoading || reviewsPage.offset === 0}
                  onClick={() => void fetchReviewsPage(month, Math.max(0, reviewsPage.offset - reviewsPage.limit), reviewsActionFilter)}
                >
                  {tx("السابق", "Previous")}
                </button>
                <button
                  type="button"
                  className="mp-btn"
                  data-testid="payroll-reviews-next"
                  disabled={reviewsLoading || !reviewsPage.hasMore}
                  onClick={() => void fetchReviewsPage(month, reviewsPage.offset + reviewsPage.limit, reviewsActionFilter)}
                >
                  {tx("التالي", "Next")}
                </button>
              </div>
            </div>
          )}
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
          <fieldset disabled={!canManage || !!busy}>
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
    </div>
  );
}
