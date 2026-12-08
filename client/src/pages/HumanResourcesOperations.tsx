import { AlertTriangle, Check, Printer, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import i18n, { intlLocale, localizedName, translate } from "../i18n";
import { hrApi } from "../lib/hr-api";

export type HrEmployee = {
  id: number;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  section_id: string | null;
  section_name?: string | null;
  section_name_ar?: string | null;
  section_name_en?: string | null;
};

type Violation = {
  id: number;
  user_id: number;
  username: string | null;
  display_name: string | null;
  display_name_ar: string | null;
  section_id: string | null;
  section_name: string | null;
  title: string;
  details: string;
  created_at: string;
  acknowledged_at: string | null;
};

type ViolationDraft = { user_id: string; title: string; details: string };

const employeeName = (person: { display_name_ar?: string | null; display_name?: string | null; username?: string | null; id?: number; user_id?: number }) =>
  localizedName(person.display_name_ar, person.display_name, person.username || `${translate("مستخدم")} ${person.user_id ?? person.id ?? ""}`);
const sectionName = (person: { section_name_ar?: string | null; section_name?: string | null; section_name_en?: string | null }) =>
  localizedName(person.section_name_ar || person.section_name, person.section_name_en);
const formatDateTime = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
}).format(new Date(value));
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char] || char));

function openPrintWindow(title: string, body: string) {
  const popup = window.open("", "_blank", "width=980,height=720");
  if (!popup) return false;
  popup.document.write(`<!doctype html><html dir="${document.documentElement.dir}" lang="${document.documentElement.lang}"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:Tahoma,Arial,sans-serif;color:#183033;padding:28px}h1{font-size:22px;border-bottom:3px solid #08756e;padding-bottom:12px}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{border:1px solid #cfded9;padding:9px;text-align:center}th{background:#e7f3ef}small{color:#647774}.signature{margin-top:60px;display:flex;justify-content:space-between}</style></head><body><h1>${title}</h1>${body}</body></html>`);
  popup.document.close();
  popup.focus();
  popup.print();
  return true;
}

export default function HumanResourcesOperations({ employees, refreshToken = 0 }: { employees: HrEmployee[]; refreshToken?: number }) {
  const [filters, setFilters] = useState({ section: "", user: "" });
  const [violations, setViolations] = useState<Violation[]>([]);
  const [violationDraft, setViolationDraft] = useState<ViolationDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const sections = useMemo(() => {
    const map = new Map<string, string>();
    employees.forEach((employee) => {
      if (employee.section_id) map.set(employee.section_id, sectionName(employee) || employee.section_id);
    });
    return Array.from(map.entries());
  }, [employees]);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const params = new URLSearchParams();
    if (filters.section) params.set("section_id", filters.section);
    if (filters.user) params.set("user_id", filters.user);
    try {
      const qs = params.toString();
      setViolations(await hrApi<Violation[]>(`/violations${qs ? `?${qs}` : ""}`));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }, [filters.section, filters.user]);

  useEffect(() => { void load(); }, [load, refreshToken]);

  const saveViolation = async (event: FormEvent) => {
    event.preventDefault();
    if (!violationDraft || !violationDraft.user_id) return;
    setBusy("violation"); setError(""); setNotice("");
    try {
      await hrApi("/violations", {
        method: "POST",
        body: JSON.stringify({
          user_id: Number(violationDraft.user_id),
          title: violationDraft.title.trim(),
          details: violationDraft.details.trim(),
        }),
      });
      setViolationDraft(null);
      setNotice(translate("تم تسجيل المخالفة بنجاح."));
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  };

  const printViolation = (violation: Violation) => {
    const title = i18n.language === "en" ? "Employee Violation Notice" : "إشعار مخالفة موظف";
    openPrintWindow(title, `
      <p><strong>${translate("الموظف")}:</strong> ${escapeHtml(employeeName(violation))}</p>
      <p><strong>${translate("التاريخ")}:</strong> ${escapeHtml(formatDateTime(violation.created_at))}</p>
      <p><strong>${translate("عنوان المخالفة")}:</strong> ${escapeHtml(violation.title)}</p>
      <p><strong>${translate("تفاصيل المخالفة")}:</strong><br/>${escapeHtml(violation.details).replace(/\n/g, "<br/>")}</p>
      <div class="signature"><span>${translate("توقيع الموظف")}: ________________</span><span>${translate("إدارة الموارد البشرية")}: ________________</span></div>
    `);
  };

  return <>
    {error && <div className="hr-alert error" role="alert"><AlertTriangle size={16} />{error}</div>}
    {notice && <div className="hr-alert success" role="status"><Check size={16} />{notice}</div>}

    <section className="hr-ops-panel">
      <div className="hr-ops-filters">
        <label><span>{translate("القسم")}</span><select value={filters.section} onChange={(event) => setFilters({ ...filters, section: event.target.value })}><option value="">{translate("جميع الأقسام")}</option>{sections.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label><span>{translate("الموظف")}</span><select value={filters.user} onChange={(event) => setFilters({ ...filters, user: event.target.value })}><option value="">{translate("جميع الموظفين")}</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)}</option>)}</select></label>
      </div>

      <div className="hr-ops-head">
        <div><span>{translate("امتثال الموظفين")}</span><h3>{translate("مخالفات الموظفين")}</h3><p>{translate("سجل المخالفات وحالة اطلاع الموظف عليها.")}</p></div>
        <button className="hr-primary" type="button" onClick={() => setViolationDraft({ user_id: filters.user, title: "", details: "" })}><ShieldAlert size={17} />{" "}{translate("إعطاء مخالفة")}</button>
      </div>
      <div className="hr-violations-grid">
        {violations.map((violation) => <article className="hr-violation-card" key={violation.id}>
          <div className="hr-violation-mark"><ShieldAlert size={20} /></div>
          <div>
            <div className="hr-violation-meta"><strong>{employeeName(violation)}</strong><time>{formatDateTime(violation.created_at)}</time></div>
            <h4>{violation.title}</h4>
            <p>{violation.details}</p>
            <footer>
              <span className={violation.acknowledged_at ? "seen" : "pending"}>{violation.acknowledged_at ? `تم الاطلاع ${formatDateTime(violation.acknowledged_at)}` : translate("بانتظار اطلاع الموظف")}</span>
              <button type="button" onClick={() => printViolation(violation)}><Printer size={15} />{" "}{translate("طباعة المخالفة")}</button>
            </footer>
          </div>
        </article>)}
        {!loading && !violations.length && <div className="hr-empty">{translate("لا توجد مخالفات مطابقة للفلاتر.")}</div>}
      </div>
    </section>

    {violationDraft && <div className="hr-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setViolationDraft(null)}><form className="hr-modal hr-compact-modal" onSubmit={saveViolation}><header><div><span>EMPLOYEE VIOLATION</span><h3>{translate("إعطاء مخالفة")}</h3></div><button type="button" onClick={() => setViolationDraft(null)} aria-label={translate("إغلاق")}><X /></button></header><div className="hr-form-grid hr-violation-form">
      <label><span>{translate("الموظف")}</span><select required value={violationDraft.user_id} onChange={(event) => setViolationDraft({ ...violationDraft, user_id: event.target.value })}><option value="">{translate("اختر الموظف")}</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)} — {sectionName(employee)}</option>)}</select></label>
      <label><span>{translate("عنوان المخالفة")}</span><input required maxLength={200} value={violationDraft.title} onChange={(event) => setViolationDraft({ ...violationDraft, title: event.target.value })} /></label>
      <label className="full"><span>{translate("تفاصيل المخالفة")}</span><textarea required rows={5} maxLength={5000} value={violationDraft.details} onChange={(event) => setViolationDraft({ ...violationDraft, details: event.target.value })} /></label>
    </div><footer><button className="hr-primary" disabled={busy === "violation"}>{busy === "violation" ? translate("جارٍ الحفظ…") : translate("تسجيل المخالفة")}</button><button type="button" onClick={() => setViolationDraft(null)}>{translate("إلغاء")}</button></footer></form></div>}
  </>;
}
