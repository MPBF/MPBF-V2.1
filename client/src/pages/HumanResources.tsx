import i18n, { translate } from "../i18n";
import { hrApi as api } from "../lib/hr-api";
import { ClipboardList, FileSpreadsheet, ShieldAlert } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";

import HumanResourcesOperations from "./HumanResourcesOperations";
import SelfServiceAdmin from "./SelfServiceAdmin";
import PageHero from "../components/PageHero";
import "./human-resources.css";
const MonthlyPayroll = lazy(() => import("./MonthlyPayroll"));

type Employee = {
  id: number; username: string | null; display_name: string | null; display_name_ar: string | null;
  section_id: string | null; section_name?: string | null; section_name_ar?: string | null; section_name_en?: string | null;
};
type HrData = { users: Employee[] };

export default function HumanResources({ canReviewRequests, canManageHr = true, canViewPayroll = false, canManagePayroll = false }: {
  canReviewRequests: boolean; canManageHr?: boolean; canViewPayroll?: boolean; canManagePayroll?: boolean;
}) {
  const [data, setData] = useState<HrData>({ users: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"violations" | "requests" | "payroll">(canManageHr ? "violations" : "payroll");
  const [refreshToken, setRefreshToken] = useState(0);
  const [payrollDirty, setPayrollDirty] = useState(false);

  const load = useCallback(async () => {
    if (!canManageHr) { setLoading(false); return; }
    setLoading(true); setError("");
    try { setData(await api<HrData>("/data")); }
    catch (cause) { setError((cause as Error).message); }
    finally { setLoading(false); }
  }, [canManageHr]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!canManageHr && tab !== "payroll") setTab("payroll");
    else if (!canViewPayroll && tab === "payroll") setTab("violations");
  }, [canManageHr, canViewPayroll, tab]);

  return <div className={`hr-page${tab === "payroll" ? " hr-page-payroll" : ""}`} dir={document.documentElement.dir}>
    <PageHero
      kicker={translate("الموارد البشرية · التشغيل")}
      title={translate("الموارد البشرية")}
      description={i18n.language === "en" ? "Manage employee violations, administrative requests, and monthly payroll." : "إدارة المخالفات والطلبات الإدارية ومسير الرواتب من مركز واحد."}
      onRefresh={() => { void load(); setRefreshToken((token) => token + 1); }}
      refreshing={loading}
    />
    <div className="hr-tabs" role="tablist" aria-label={translate("الموارد البشرية")} onClickCapture={event => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (payrollDirty && button?.id !== `hr-tab-${tab}` &&
        !window.confirm(i18n.language === "en" ? "Discard unsaved payroll or salary changes?" : "تجاهل تغييرات الرواتب غير المحفوظة؟")) {
        event.preventDefault(); event.stopPropagation();
      }
    }}>
      {canManageHr && <>
        <button id="hr-tab-violations" aria-controls="hr-panel-violations" className={tab === "violations" ? "active" : ""} role="tab" aria-selected={tab === "violations"} onClick={() => setTab("violations")}><ShieldAlert size={17} />{" "}{translate("مخالفات الموظفين")}</button>
        {canReviewRequests && <button id="hr-tab-requests" aria-controls="hr-panel-requests" className={tab === "requests" ? "active" : ""} role="tab" aria-selected={tab === "requests"} onClick={() => setTab("requests")}><ClipboardList size={17} />{" "}{translate("الطلبات الإدارية")}</button>}
      </>}
      {canViewPayroll && <button id="hr-tab-payroll" aria-controls="hr-panel-payroll" className={tab === "payroll" ? "active" : ""} role="tab" aria-selected={tab === "payroll"} onClick={() => setTab("payroll")}><FileSpreadsheet size={17} />{" "}{i18n.language === "en" ? "Monthly payroll" : "مسير الرواتب"}</button>}
    </div>
    {error && <div className="hr-alert error" role="alert">{error}</div>}

    <div id={`hr-panel-${tab}`} role="tabpanel" aria-labelledby={`hr-tab-${tab}`}>
      {tab === "requests" && canReviewRequests && <SelfServiceAdmin mode="requests" refreshToken={refreshToken} />}
      {tab === "payroll" && canViewPayroll && <Suspense fallback={<p role="status">{i18n.language === "en" ? "Loading payroll…" : "جارٍ تحميل المسير…"}</p>}><MonthlyPayroll canManage={canManagePayroll} refreshToken={refreshToken} onDirtyChange={setPayrollDirty} /></Suspense>}
      {canManageHr && tab === "violations" && <HumanResourcesOperations employees={data.users} refreshToken={refreshToken} />}
    </div>
  </div>;
}
