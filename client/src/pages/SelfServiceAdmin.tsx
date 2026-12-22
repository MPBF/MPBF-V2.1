import i18n, { intlLocale, translate, translateError } from "../i18n";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertCircle, Check, ClipboardList, Clock3, Edit3, MapPin, RefreshCw, Search, ShieldAlert, UserRound } from "lucide-react";
import {
  classifyAttendanceCorrectionRequest,
  countAdminRequestsByFilter,
  filterAdminRequests,
  type AdminRequestFilterType,
  type AdminRequestStatusFilter,
} from "../../../shared/attendance-request-classification";
import "./user-dashboard.css";

type CorrectionAction = "check_in" | "break_start" | "break_end" | "check_out";
type RequestRecord = {
  id: number; user_id: number; user_name: string; type: "leave" | "permission" | "correction" | "other"; title: string;
  details: string; status: "pending" | "approved" | "rejected"; response: string | null; created_at: string;
  leave_start_date?: string | null; leave_end_date?: string | null;
  correction_date?: string | null; correction_action?: CorrectionAction | null; correction_time?: string | null;
};
type Violation = { id: number; user_id: number; user_name: string; title: string; details: string; created_at: string; acknowledged_at: string | null };
type UserOption = { id: number; username: string; display_name: string | null; display_name_ar: string | null; status: string; include_in_attendance?: boolean };

const api = async <T,>(path: string, options: RequestInit = {}): Promise<T> => {
  const response = await fetch(`/api${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(translateError(body.message || "تعذر تنفيذ الطلب"));
  return body as T;
};
const dateTime = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
}).format(new Date(value));
const formatCalendarDate = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium", calendar: "gregory", timeZone: "Asia/Riyadh",
}).format(new Date(`${value}T12:00:00+03:00`));
const leaveRangeLabel = (start?: string | null, end?: string | null) => {
  if (start && end) return translate("الفترة: {{start}} – {{end}}", { start: formatCalendarDate(start), end: formatCalendarDate(end) });
  if (start) return translate("تبدأ الإجازة في {{date}}", { date: formatCalendarDate(start) });
  if (end) return translate("تنتهي الإجازة في {{date}}", { date: formatCalendarDate(end) });
  return "";
};
type RequestDraft = { status: "approved" | "rejected"; response: string; leave_start_date: string; leave_end_date: string };
const isCalendarDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const validLeaveRange = (start: string, end: string) => isCalendarDate(start) && isCalendarDate(end) && start <= end;
const requestTypeNames: Record<RequestRecord["type"], string> = { leave: "إجازة", permission: "استئذان", correction: "تصحيح حضور", other: "أخرى" };
const correctionActionLabel = (action: CorrectionAction) => i18n.language === "en"
  ? (action === "check_in" ? "Check-in" : action === "break_start" ? "Break start" : action === "break_end" ? "Break end" : "Check-out")
  : (action === "check_in" ? "حضور" : action === "break_start" ? "بداية استراحة" : action === "break_end" ? "نهاية استراحة" : "انصراف");

export default function SelfServiceAdmin({
  mode,
  refreshToken = 0,
  onOpenAttendanceDay,
}: {
  mode: "requests" | "violations";
  refreshToken?: number;
  onOpenAttendanceDay?: (date: string, userId: number, requestId?: number) => void;
}) {
  const [requests, setRequests] = useState<RequestRecord[]>([]);
  const [violations, setViolations] = useState<Violation[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [drafts, setDrafts] = useState<Record<number, RequestDraft>>({});
  const [missingLeaveDates, setMissingLeaveDates] = useState(false);
  const [typeFilter, setTypeFilter] = useState<AdminRequestFilterType>("all");
  const [statusFilter, setStatusFilter] = useState<AdminRequestStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [form, setForm] = useState({ user_id: "", title: "", details: "" });
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const requestCounts = useMemo(() => countAdminRequestsByFilter(requests), [requests]);
  const filteredRequests = useMemo(
    () => filterAdminRequests(requests, { type: typeFilter, status: statusFilter, search: searchQuery }),
    [requests, typeFilter, statusFilter, searchQuery],
  );
  const hasActiveFilters = typeFilter !== "all" || statusFilter !== "all" || searchQuery.trim().length > 0;

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      if (mode === "requests") {
        const query = missingLeaveDates ? "?missing_leave_dates=1" : "";
        setRequests(await api<RequestRecord[]>(`/self/admin/requests${query}`));
      }
      else {
        const [records, directory] = await Promise.all([
          api<Violation[]>("/self/admin/violations"),
          api<UserOption[]>("/users?limit=200"),
        ]);
        setViolations(records);
        setUsers(directory.filter((user) => user.status === "active" && user.include_in_attendance !== false));
      }
    } catch (cause) { setError((cause as Error).message); }
    finally { setLoading(false); }
  }, [mode, missingLeaveDates]);
  useEffect(() => { void load(); }, [load, refreshToken]);

  const getDraft = (request: RequestRecord): RequestDraft => drafts[request.id] || {
    status: request.status === "rejected" ? "rejected" : "approved",
    response: request.response || "",
    leave_start_date: request.leave_start_date || "",
    leave_end_date: request.leave_end_date || "",
  };
  const updateDraft = (request: RequestRecord, updates: Partial<RequestDraft>) => {
    setDrafts((current) => {
      const existing = current[request.id] || {
        status: request.status === "rejected" ? "rejected" as const : "approved" as const,
        response: request.response || "",
        leave_start_date: request.leave_start_date || "",
        leave_end_date: request.leave_end_date || "",
      };
      return { ...current, [request.id]: { ...existing, ...updates } };
    });
  };
  const clearDraft = (id: number) => setDrafts((current) => {
    const next = { ...current };
    delete next[id];
    return next;
  });

  const decide = async (request: RequestRecord, draft: RequestDraft) => {
    if (request.type === "leave" && draft.status === "approved" && !validLeaveRange(draft.leave_start_date, draft.leave_end_date)) {
      setError(translate("أدخل تاريخ بداية ونهاية صحيحين للإجازة، وتأكد أن تاريخ النهاية ليس قبل البداية."));
      return;
    }
    setBusy(`request-${request.id}`); setError(""); setNotice("");
    try {
      const payload = {
        status: draft.status,
        response: draft.response,
        ...(request.type === "leave" && draft.status === "approved" ? {
          leave_start_date: draft.leave_start_date,
          leave_end_date: draft.leave_end_date,
        } : {}),
      };
      await api(`/self/admin/requests/${request.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      clearDraft(request.id);
      if (request.type === "correction") {
        window.dispatchEvent(new Event("attendance:updated"));
        window.dispatchEvent(new Event("notifications-changed"));
      }
      setNotice(request.type === "correction" && draft.status === "approved"
        ? (i18n.language === "en" ? "Correction request approved and applied to attendance." : "تمت الموافقة على طلب التصحيح وتطبيقه على سجل الحضور.")
        : translate("تم تحديث حالة الطلب."));
      await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const saveLeaveDates = async (request: RequestRecord, draft: RequestDraft) => {
    if (!validLeaveRange(draft.leave_start_date, draft.leave_end_date)) {
      setError(translate("أدخل تاريخ بداية ونهاية صحيحين للإجازة، وتأكد أن تاريخ النهاية ليس قبل البداية."));
      return;
    }
    setBusy(`request-${request.id}`); setError(""); setNotice("");
    try {
      await api(`/self/admin/requests/${request.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          leave_start_date: draft.leave_start_date,
          leave_end_date: draft.leave_end_date,
        }),
      });
      clearDraft(request.id);
      setNotice(translate("تم حفظ تواريخ الإجازة."));
      await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const createViolation = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("create"); setError(""); setNotice("");
    try {
      await api("/self/admin/violations", { method: "POST", body: JSON.stringify({ ...form, user_id: Number(form.user_id) }) });
      setForm({ user_id: "", title: "", details: "" });
      setNotice(translate("تم تسجيل المخالفة."));
      await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  return (
    <div className="self-page self-admin-page" dir={document.documentElement.dir}>
      <div className="self-welcome">
        <div>
          <div className="self-eyebrow">{translate("الموارد البشرية · إدارة الموظفين")}</div>
          <h2>{mode === "requests" ? translate("الطلبات الإدارية") : translate("سجل المخالفات")}</h2>
          <p>{mode === "requests" ? translate("راجع طلبات الفريق وأرسل قرارًا موثقًا.") : translate("سجّل الملاحظات الإدارية واربطها بملف الموظف.")}</p>
        </div>
        <button className="self-refresh" type="button" onClick={() => void load()} disabled={loading || !!busy}><RefreshCw size={16} />{" "}{translate("تحديث")}</button>
      </div>
      {error && <div className="self-alert self-alert-error" role="alert"><AlertCircle size={18} /><span>{error}</span></div>}
      {notice && <div className="self-alert self-alert-success" role="status"><Check size={18} /><span>{notice}</span></div>}

      {mode === "requests" ? (
        <section className="self-panel">
          <div className="self-panel-heading">
            <div><span className="self-section-kicker"><ClipboardList size={15} />{" "}{translate("صندوق المتابعة")}</span><h3>{translate("طلبات الموظفين")}</h3></div>
            <span className="self-count">{hasActiveFilters ? `${filteredRequests.length} / ${requests.length}` : requests.length}</span>
          </div>
          <div className="self-admin-filters" role="region" aria-label={translate("تصفية حسب النوع")}>
            <label className="self-admin-filter-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={translate("بحث بالموظف أو العنوان…")}
                aria-label={translate("بحث بالموظف أو العنوان…")}
                disabled={loading}
              />
            </label>
            <select
              className="self-admin-filter-select"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value as AdminRequestFilterType)}
              aria-label={translate("تصفية حسب النوع")}
              disabled={loading || missingLeaveDates}
              data-testid="hr-requests-type-filter"
            >
              <option value="all">{translate("جميع الأنواع")} ({requestCounts.all})</option>
              <option value="attendance_correction">{translate("تصحيح حضور")} ({requestCounts.attendance_correction})</option>
              <option value="leave">{translate("إجازة")} ({requestCounts.leave})</option>
              <option value="permission">{translate("استئذان")} ({requestCounts.permission})</option>
              <option value="other">{translate("أخرى")} ({requestCounts.other})</option>
            </select>
            <select
              className="self-admin-filter-select"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as AdminRequestStatusFilter)}
              aria-label={translate("تصفية حسب الحالة")}
              disabled={loading || missingLeaveDates}
              data-testid="hr-requests-status-filter"
            >
              <option value="all">{translate("جميع الحالات")}</option>
              <option value="pending">{translate("قيد المراجعة")}</option>
              <option value="approved">{translate("مقبول")}</option>
              <option value="rejected">{translate("مرفوض")}</option>
            </select>
            <button
              type="button"
              className={`self-admin-correction-chip${typeFilter === "attendance_correction" ? " is-active" : ""}`}
              aria-pressed={typeFilter === "attendance_correction"}
              disabled={loading || missingLeaveDates}
              data-testid="hr-requests-correction-quick-filter"
              onClick={() => setTypeFilter((current) => (current === "attendance_correction" ? "all" : "attendance_correction"))}
            >
              <Clock3 size={14} aria-hidden="true" />
              <span>{translate("تصحيح حضور")} ({requestCounts.attendance_correction})</span>
            </button>
          </div>
          <label className="self-admin-missing-leave-filter">
            <input
              type="checkbox"
              checked={missingLeaveDates}
              disabled={loading || !!busy}
              onChange={(event) => {
                const checked = event.target.checked;
                setMissingLeaveDates(checked);
                if (checked) {
                  setTypeFilter("all");
                  setStatusFilter("all");
                }
              }}
            />
            <span>{translate("إظهار الإجازات المعتمدة بلا تواريخ")}</span>
          </label>
          {loading ? <div className="self-empty">{translate("جارٍ تحميل الطلبات…")}</div> : !filteredRequests.length ? (
            <div className="self-empty">
              <div>{translate(missingLeaveDates ? "لا توجد إجازات معتمدة بلا تواريخ." : hasActiveFilters && requests.length > 0 ? "لا توجد طلبات مطابقة للتصفية الحالية." : "لا توجد طلبات بانتظار العرض.")}</div>
              {hasActiveFilters && requests.length > 0 && (
                <button
                  type="button"
                  className="self-admin-filter-reset"
                  onClick={() => {
                    setTypeFilter("all");
                    setStatusFilter("all");
                    setSearchQuery("");
                  }}
                >
                  {translate("إعادة تعيين التصفية")}
                </button>
              )}
            </div>
          ) : <div className="self-admin-list">
            {filteredRequests.map((request) => {
              const draft = getDraft(request);
              const classification = classifyAttendanceCorrectionRequest(request);
              const displayTypeName = classification.isCorrection ? translate("تصحيح حضور") : translate(requestTypeNames[request.type]);
              return <article className={`self-admin-record${classification.isCorrection ? " is-attendance-correction" : ""}`} key={request.id} data-attendance-correction={classification.isCorrection ? "true" : "false"}>
                <div className="self-admin-record-head">
                  <div className="self-person"><span className="self-person-icon"><UserRound size={16} /></span><div><strong>{request.user_name || `${translate("موظف")} ${request.user_id}`}</strong><small>{displayTypeName} · {dateTime(request.created_at)}</small></div></div>
                  <div className="self-admin-record-badges">
                    {classification.isCorrection && (
                      <span className="self-correction-tag" data-testid="hr-request-correction-badge">
                        <Clock3 size={12} aria-hidden="true" />
                        <span>{translate("تصحيح حضور")}</span>
                      </span>
                    )}
                    {classification.isCorrection && classification.reason === "gps_accuracy" && (
                      <span className="self-correction-reason is-gps" data-testid="hr-request-correction-reason">
                        <MapPin size={12} aria-hidden="true" />
                        <span>{translate("ضعف دقة GPS")}</span>
                      </span>
                    )}
                    {classification.isCorrection && classification.reason === "missing_checkout" && (
                      <span className="self-correction-reason is-missing-checkout" data-testid="hr-request-correction-reason">
                        <AlertCircle size={12} aria-hidden="true" />
                        <span>{translate("انصراف مفقود")}</span>
                      </span>
                    )}
                    <span className={`self-status status-${request.status}`}>{request.status === "pending" ? translate("قيد المراجعة") : request.status === "approved" ? translate("مقبول") : translate("مرفوض")}</span>
                  </div>
                </div>
                <h4>{request.title}</h4><p className="self-admin-details">{request.details}</p>
                {request.type === "leave" && (request.leave_start_date || request.leave_end_date) && <small className="self-request-leave-range">{leaveRangeLabel(request.leave_start_date, request.leave_end_date)}</small>}
                {request.type === "correction" && request.correction_date && request.correction_action && request.correction_time && (
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 6 }}>
                    <small className="self-request-leave-range">
                      {i18n.language === "en" ? "Record" : "السجل"}: {request.correction_date} · {correctionActionLabel(request.correction_action)} ← <bdi dir="ltr">{request.correction_time}</bdi>
                    </small>
                    {onOpenAttendanceDay && (
                      <button
                        type="button"
                        className="self-correction-request"
                        onClick={() => onOpenAttendanceDay(request.correction_date!, request.user_id, request.id)}
                      >
                        <Edit3 size={14} />{" "}
                        {i18n.language === "en" ? "Open day's record to edit" : "فتح سجل اليوم للتعديل"}
                      </button>
                    )}
                  </div>
                )}
                {request.type === "leave" && <div className="self-admin-leave-dates">
                  <label className="self-field" htmlFor={`admin-leave-start-${request.id}`}><span>{translate("بداية الإجازة")}</span><input id={`admin-leave-start-${request.id}`} type="date" value={draft.leave_start_date} max={draft.leave_end_date || undefined} onChange={(event) => updateDraft(request, { leave_start_date: event.target.value })} /></label>
                  <label className="self-field" htmlFor={`admin-leave-end-${request.id}`}><span>{translate("نهاية الإجازة")}</span><input id={`admin-leave-end-${request.id}`} type="date" value={draft.leave_end_date} min={draft.leave_start_date || undefined} onChange={(event) => updateDraft(request, { leave_end_date: event.target.value })} /></label>
                  <button className="self-submit" type="button" disabled={busy === `request-${request.id}`} onClick={() => void saveLeaveDates(request, draft)}><Check size={16} />{busy === `request-${request.id}` ? translate("جارٍ الحفظ…") : translate("حفظ تواريخ الإجازة")}</button>
                </div>}
                <div className="self-admin-decision">
                  <label className="self-field"><span>{translate("القرار")}</span><select value={draft.status} onChange={(event) => updateDraft(request, { status: event.target.value as "approved" | "rejected" })}><option value="approved">{translate("مقبول")}</option><option value="rejected">{translate("مرفوض")}</option></select></label>
                  <label className="self-field"><span>{translate("رد الإدارة")}</span><textarea rows={2} maxLength={3000} value={draft.response} onChange={(event) => updateDraft(request, { response: event.target.value })} placeholder={translate("أضف توضيحًا للموظف…")} /></label>
                  <button className="self-submit" type="button" disabled={busy === `request-${request.id}`} onClick={() => void decide(request, draft)}>
                    <Check size={16} />
                    {busy === `request-${request.id}`
                      ? translate("جارٍ الحفظ…")
                      : request.type === "correction" && draft.status === "approved" && request.status !== "approved"
                        ? (i18n.language === "en" ? "Approve & apply correction" : "موافقة وتطبيق التصحيح")
                        : translate("حفظ القرار")}
                  </button>
                </div>
              </article>;
            })}
          </div>}
        </section>
      ) : <>
        <section className="self-panel">
          <div className="self-panel-heading"><div><span className="self-section-kicker"><ShieldAlert size={15} />{" "}{translate("توثيق ملاحظة")}</span><h3>{translate("تسجيل مخالفة جديدة")}</h3></div></div>
          <form className="self-form self-admin-form" onSubmit={createViolation}>
            <div className="self-form-grid">
              <label className="self-field"><span>{translate("الموظف")}</span><select value={form.user_id} onChange={(event) => setForm({ ...form, user_id: event.target.value })} required><option value="">{translate("اختر الموظف")}</option>{users.map((user) => <option key={user.id} value={user.id}>{user.display_name_ar || user.display_name || user.username}</option>)}</select></label>
              <label className="self-field"><span>{translate("عنوان المخالفة")}</span><input value={form.title} maxLength={200} onChange={(event) => setForm({ ...form, title: event.target.value })} required /></label>
            </div>
            <label className="self-field"><span>{translate("التفاصيل")}</span><textarea rows={3} maxLength={5000} value={form.details} onChange={(event) => setForm({ ...form, details: event.target.value })} required /></label>
            <button className="self-submit" type="submit" disabled={busy === "create" || !users.length}><ShieldAlert size={16} />{busy === "create" ? translate("جارٍ التسجيل…") : translate("تسجيل المخالفة")}</button>
            {!loading && !users.length && <p className="self-form-note">{translate("لا تتوفر قائمة مستخدمين نشطين للتسجيل. تحقق من صلاحية الوصول إلى دليل المستخدمين.")}</p>}
          </form>
        </section>
        <section className="self-panel">
          <div className="self-panel-heading"><div><span className="self-section-kicker"><ShieldAlert size={15} />{" "}{translate("السجل")}</span><h3>{translate("المخالفات المسجلة")}</h3></div><span className="self-count">{violations.length}</span></div>
          {loading ? <div className="self-empty">{translate("جارٍ تحميل المخالفات…")}</div> : !violations.length ? <div className="self-empty">{translate("لا توجد مخالفات مسجلة.")}</div> : <div className="self-admin-list">
            {violations.map((violation) => <article className="self-admin-record self-violation-admin" key={violation.id}>
              <div className="self-admin-record-head"><div className="self-person"><span className="self-person-icon"><UserRound size={16} /></span><div><strong>{violation.user_name || `موظف ${violation.user_id}`}</strong><small>{dateTime(violation.created_at)}</small></div></div></div>
              <h4>{violation.title}</h4><p className="self-admin-details">{violation.details}</p>
              <small>{violation.acknowledged_at ? `أكد الموظف اطلاعه ${dateTime(violation.acknowledged_at)}` : translate("بانتظار تأكيد الاطلاع")}</small>
            </article>)}
          </div>}
        </section>
      </>}
    </div>
  );
}