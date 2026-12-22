import { AlertCircle, Check, CircleDollarSign, Search, ShieldCheck, UserRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import i18n, { intlLocale, localizedName } from "../i18n";
import { hrApi } from "../lib/hr-api";

import type { EmployeeSalary, SalaryProfile, SalaryRegister } from "../../../shared/payroll";

import "./user-salaries.css";

type Amounts = { salary: string; food: string; other: string };
type Submission = { amounts: Amounts; requestId: string };
type SalaryError =
  | { kind: "validation"; field: keyof Amounts; reason: "format" | "positive" }
  | { kind: "forbidden" | "conflict" | "save" | "load" };
const emptyAmounts: Amounts = { salary: "", food: "0", other: "0" };
const languageIsArabic = () => (i18n.language || "ar").toLowerCase().startsWith("ar");
const amountPattern = /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/;

export default function UserSalaries({ canManage, refreshToken, onDirtyChange }: {
  canManage: boolean; refreshToken?: number; onDirtyChange?: (dirty: boolean) => void;
}) {
  const ar = languageIsArabic();
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  const [register, setRegister] = useState<SalaryRegister | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Amounts>(emptyAmounts);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SalaryError | null>(null);
  const [notice, setNotice] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestSeq = useRef(0);
  const currentSelection = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const busyRef = useRef(false);
  const savedAmounts = useRef<Amounts>(emptyAmounts);
  const submission = useRef<Submission | null>(null);
  const refreshSeen = useRef(refreshToken);

  const employees = register?.employees || [];
  const selected = selectedId === null ? null : employees.find(employee => employee.id === selectedId) || null;
  const isDirty = !!selected && Object.keys(draft).some(key =>
    draft[key as keyof Amounts] !== savedAmounts.current[key as keyof Amounts]);
  dirtyRef.current = isDirty;
  busyRef.current = busy;
  const protectedWork = isDirty || busy;
  const headers = () => ({ "Content-Type": "application/json", "Accept-Language": i18n.language || "ar" });

  const employeeName = (employee: EmployeeSalary) => localizedName(employee.nameAr, employee.nameEn,
    employee.username && (ar || !/[\u0600-\u06ff]/.test(employee.username))
      ? employee.username : `${tx("موظف", "Employee")} ${employee.id}`);
  const employeeUsername = (employee: EmployeeSalary) =>
    employee.username && (ar || !/[\u0600-\u06ff]/.test(employee.username)) ? employee.username : "";
  const fieldLabel = (field: keyof Amounts) => field === "salary"
    ? tx("الراتب الأساسي", "Base salary")
    : field === "food" ? tx("بدل الطعام", "Food allowance") : tx("بدلات أخرى", "Other allowances");
  const errorMessage = error?.kind === "validation"
    ? error.reason === "positive"
      ? tx("يجب أن يكون الراتب الأساسي أكبر من صفر.", "Base salary must be greater than zero.")
      : tx(`أدخل قيمة صحيحة لحقل ${fieldLabel(error.field)} (حتى 9 أرقام ومنزلتين عشريتين).`, `Enter a valid ${fieldLabel(error.field)} amount (up to 9 whole digits and 2 decimal places).`)
    : error?.kind === "forbidden"
      ? tx("غير مصرح لك بإدارة الرواتب. بقيت المسودة كما هي.", "You are not authorized to manage salaries. Your draft was kept.")
      : error?.kind === "conflict"
        ? tx("تغير سجل الراتب منذ تحميله. بقيت المسودة؛ حدّث السجل وراجع التعارض.", "The salary profile changed since it was loaded. Your draft was kept; refresh and review the conflict.")
        : error?.kind === "save"
          ? tx("تعذر حفظ بيانات الراتب. أعد المحاولة.", "Could not save salary profile. Try again.")
          : error?.kind === "load"
            ? tx("تعذر تحميل سجل الرواتب. أعد المحاولة.", "Could not load salary register. Try again.")
          : "";
  const money = new Intl.NumberFormat(intlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const term = search.trim().toLocaleLowerCase();
  const visibleEmployees = term
    ? employees.filter(employee => `${employeeName(employee)} ${employee.username || ""} ${employee.id}`.toLocaleLowerCase().includes(term))
    : employees;

  const load = useCallback(async (isCancelled: () => boolean = () => false) => {
    const request = ++requestSeq.current;
    setLoading(true); setError(null);
    try {
      const result = await hrApi<SalaryRegister>("/salaries", { headers: headers() });
      if (request !== requestSeq.current || isCancelled()) return;
      setRegister(result);
      const next = currentSelection.current ?? result.employees[0]?.id ?? null;
      setSelectedId(next);
      currentSelection.current = next;
      const profile = result.employees.find(person => person.id === next)?.profile;
      const values = profile ? { salary: profile.salary, food: profile.food, other: profile.other } : emptyAmounts;
      savedAmounts.current = values;
      setDraft(values);
      submission.current = null;
    } catch {
      if (request === requestSeq.current && !isCancelled()) setError({ kind: "load" });
    } finally {
      if (request === requestSeq.current && !isCancelled()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void load(() => cancelled);
    return () => { cancelled = true; };
  }, [load, refreshNonce]);

  useEffect(() => {
    if (refreshToken === undefined || refreshSeen.current === refreshToken) return;
    refreshSeen.current = refreshToken;
    if (busyRef.current) return;
    if (dirtyRef.current || busyRef.current) {
      if (!window.confirm(languageIsArabic() ? "توجد بيانات راتب غير محفوظة. تجاهلها وتحديث السجل؟" : "Unsaved salary changes exist. Discard them and refresh the register?")) return;
    }
    submission.current = null;
    setRefreshNonce(value => value + 1);
  }, [refreshToken]);

  useEffect(() => {
    onDirtyChange?.(protectedWork);
    return () => onDirtyChange?.(false);
  }, [protectedWork, onDirtyChange]);

  useEffect(() => {
    if (!protectedWork) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const guardLinks = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!link || link.getAttribute("href")?.startsWith("#")) return;
      if (!window.confirm(languageIsArabic() ? "لديك تغييرات راتب غير محفوظة. مغادرة الصفحة؟" : "You have unsaved salary changes. Leave this page?")) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", guardLinks, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", guardLinks, true);
    };
  }, [protectedWork, ar]);

  const selectEmployee = (employee: EmployeeSalary) => {
    if (busy || loading) return;
    if (isDirty && !window.confirm(tx("توجد تعديلات غير محفوظة. تجاهلها والانتقال إلى موظف آخر؟", "Unsaved changes exist. Discard them and switch employees?"))) return;
    currentSelection.current = employee.id;
    setSelectedId(employee.id);
    const profile = employee.profile;
    const values = profile ? { salary: profile.salary, food: profile.food, other: profile.other } : emptyAmounts;
    savedAmounts.current = values;
    setDraft(values);
    submission.current = null;
    setError(null); setNotice("");
  };

  const changeAmount = (field: keyof Amounts, value: string) => {
    submission.current = null;
    setDraft(current => ({ ...current, [field]: value }));
    setError(null); setNotice("");
  };
  const save = async () => {
    if (!canManage || !selected || busy) return;
    for (const [field, value] of Object.entries(draft) as [keyof Amounts, string][]) {
      if (!amountPattern.test(value)) {
        setError({ kind: "validation", field, reason: "format" });
        return;
      }
      if (field === "salary" && Number(value) <= 0) {
        setError({ kind: "validation", field, reason: "positive" });
        return;
      }
    }
    const amounts = { ...draft };
    const prior = submission.current;
    const request = prior && Object.keys(amounts).every(key => prior.amounts[key as keyof Amounts] === amounts[key as keyof Amounts])
      ? prior : { amounts, requestId: crypto.randomUUID() };
    submission.current = request;
    const target = selected.id;
    const revision = selected.profile?.revision ?? 0;
    const sequence = requestSeq.current;
    setBusy(true); setError(null); setNotice("");
    try {
      const result = await hrApi<{ profile: SalaryProfile }>(`/salaries/${target}`, {
        method: "PUT", headers: headers(),
        body: JSON.stringify({ ...request.amounts, revision, requestId: request.requestId }),
      });
      if (requestSeq.current !== sequence || currentSelection.current !== target) return;
      setRegister(current => current ? {
        ...current,
        employees: current.employees.map(employee => employee.id === target ? { ...employee, profile: result.profile } : employee),
      } : current);
      const values = { salary: result.profile.salary, food: result.profile.food, other: result.profile.other };
      savedAmounts.current = values;
      setDraft(values);
      submission.current = null;
      setNotice(tx("تم حفظ بيانات الراتب.", "Salary profile saved."));
    } catch (cause) {
      const status = (cause as Error & { status?: number }).status;
      if (requestSeq.current === sequence && currentSelection.current === target) {
        setError(status === 403 ? { kind: "forbidden" } : status === 409 ? { kind: "conflict" } : { kind: "save" });
      }
    } finally {
      if (requestSeq.current === sequence) setBusy(false);
    }
  };

  return <div className="user-salaries" dir={ar ? "rtl" : "ltr"}>
    <header className="us-heading">
      <div><span className="us-kicker">{tx("الموارد البشرية · السجل المالي", "HUMAN RESOURCES · FINANCIAL REGISTER")}</span>
        <h2>{tx("رواتب المستخدمين", "Employee salaries")}</h2>
        <p>{tx("ملف شهري لكل موظف. الإجمالي يعرض الأساسي والبدلات المحفوظة معًا.", "A monthly profile per employee. Total combines the saved base and allowances.")}</p>
      </div>
      <div className="us-count"><CircleDollarSign size={20} /><span><strong>{employees.length}</strong>{tx("موظف في السجل", "employees in register")}</span></div>
    </header>
    {errorMessage && <div className="us-alert error" role="alert"><AlertCircle size={18} />{errorMessage}</div>}
    {notice && <div className="us-alert success" role="status"><Check size={18} />{notice}</div>}
    {loading ? <div className="us-loading" role="status" aria-label={tx("جارٍ تحميل سجل الرواتب", "Loading salary register")}><i /><i /><i /></div> :
      !register ? <section className="us-empty"><AlertCircle size={24} /><strong>{tx("تعذر تحميل سجل الرواتب", "Salary register unavailable")}</strong><button type="button" onClick={() => setRefreshNonce(value => value + 1)}>{tx("إعادة المحاولة", "Retry")}</button></section> :
      <div className="us-workspace">
        <aside className="us-roster" aria-label={tx("قائمة الموظفين", "Employee list")}>
          <label className="us-search"><Search size={17} /><span className="sr-only">{tx("بحث عن موظف", "Search employees")}</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder={tx("بحث بالاسم أو المعرّف", "Search name or ID")} /></label>
          <div className="us-roster-list" role="listbox" aria-label={tx("اختر موظفًا", "Select an employee")}>
            {visibleEmployees.map(employee => <button key={employee.id} type="button" role="option" disabled={busy || loading} aria-selected={selectedId === employee.id} className={`us-person ${selectedId === employee.id ? "selected" : ""}`} onClick={() => selectEmployee(employee)}>
              <span className="us-person-mark"><UserRound size={18} /></span><span className="us-person-copy"><strong>{employeeName(employee)}</strong><small>ID {employee.id}{employeeUsername(employee) ? ` · ${employeeUsername(employee)}` : ""}</small></span>
              <span className={`us-profile-state ${employee.profile ? "complete" : ""}`}>{employee.profile ? tx("محفوظ", "Saved") : tx("غير مسجل", "Not set")}</span>
            </button>)}
            {!visibleEmployees.length && <p className="us-list-empty">{tx("لا توجد نتائج مطابقة.", "No matching employees.")}</p>}
          </div>
        </aside>
        {selected ? <section className="us-editor" aria-labelledby="us-editor-title">
          <div className="us-employee-head"><div className="us-avatar"><UserRound size={21} /></div><div><span>{tx("ملف الراتب الشهري", "MONTHLY SALARY PROFILE")}</span><h3 id="us-editor-title">{employeeName(selected)}</h3><small>ID {selected.id}{employeeUsername(selected) ? ` · ${employeeUsername(selected)}` : ""}</small></div>
            <div className={`us-active ${selected.active ? "is-active" : ""}`}>{selected.active ? tx("نشط", "Active") : tx("غير نشط", "Inactive")}</div>
          </div>
          <div className="us-fields">
            {(["salary", "food", "other"] as const).map(field => {
              const invalid = error?.kind === "validation" && error.field === field;
              return <label className="us-field" key={field}>
                <span>{fieldLabel(field)}<small>{field === "salary" ? tx("شهري · مطلوب", "Monthly · required") : field === "food" ? tx("شهري ثابت", "Fixed monthly") : tx("ثابت · لا يؤثر في أساس الإضافي أو الخصم", "Fixed · excluded from overtime and deduction basis")}</small></span>
                <div><input id={`us-amount-${field}`} inputMode="decimal" dir="ltr" aria-label={fieldLabel(field)} aria-invalid={invalid || undefined} aria-describedby={invalid ? `us-error-${field}` : undefined} disabled={!canManage || busy || loading} value={draft[field]} onChange={event => changeAmount(field, event.target.value)} placeholder="0.00" /><b>{tx("ر.س", "SAR")}</b></div>
                {invalid && <small id={`us-error-${field}`} style={{ display: "block", color: "#87372f", fontSize: 11, fontWeight: 750 }}>{errorMessage}</small>}
              </label>;
            })}
          </div>
          <div className="us-total"><div><span>{tx("الإجمالي الشهري", "Monthly total")}</span><small>{tx("الأساسي + بدل الطعام + البدلات الأخرى", "Base + food + other allowances")}</small></div><strong dir="ltr">{money.format((Number(draft.salary) || 0) + (Number(draft.food) || 0) + (Number(draft.other) || 0))}<small> {tx("ر.س", "SAR")}</small></strong></div>
          <div className="us-footer">
            <p><ShieldCheck size={16} />{selected.profile ? `${tx("آخر تحديث", "Last updated")} · ${new Intl.DateTimeFormat(intlLocale(), { calendar: "gregory", timeZone: "Asia/Riyadh", dateStyle: "medium" }).format(new Date(selected.profile.updatedAt))} · ${tx("المراجعة", "Revision")} ${selected.profile.revision}` : tx("لا يوجد ملف محفوظ. لن تُهيّأ القيم تلقائيًا من مسير سابق.", "No saved profile. Values are never initialized from prior payroll.")}</p>
            {canManage ? <button type="button" className="us-save" disabled={!isDirty || busy || loading} onClick={() => void save()}>{busy ? tx("جارٍ الحفظ…", "Saving…") : selected.profile ? tx("حفظ التغييرات", "Save changes") : tx("إنشاء ملف الراتب", "Create salary profile")}</button> :
              <span className="us-readonly">{tx("عرض فقط · لا تملك صلاحية تعديل الرواتب", "Read-only · salary management permission required")}</span>}
          </div>
        </section> : <section className="us-empty"><UserRound size={24} /><strong>{tx("لا يوجد موظفون في السجل.", "No employees in the register.")}</strong></section>}
      </div>}
  </div>;
}
