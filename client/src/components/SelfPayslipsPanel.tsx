import { AlertCircle, FileDown, FileText, Printer } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { PayrollPayslip, SelfPayslipSummary } from "../../../shared/payroll";
import i18n, { intlLocale, translateError } from "../i18n";
import { NetworkRequestError, resilientFetch } from "../lib/resilient-fetch";

const localized = (arabic: string, english: string) => i18n.language === "en" ? english : arabic;

function formatMonthLabel(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  if (!year || !monthNumber) return month;
  return new Intl.DateTimeFormat(intlLocale(), {
    month: "long",
    year: "numeric",
    calendar: "gregory",
    timeZone: "Asia/Riyadh",
  }).format(new Date(Date.UTC(year, monthNumber - 1, 15, 9)));
}

function formatMoney(value: string | undefined) {
  const text = String(value ?? "").trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return "—";
  const sign = match[1] ? "−" : "";
  const integer = Number(match[2]).toLocaleString(intlLocale());
  const fraction = (match[3] ?? "").padEnd(2, "0");
  return `${sign}${integer}.${fraction} SAR`;
}

function formatQuantity(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString(intlLocale(), { maximumFractionDigits: 2 });
}

function slipOvertimeHours(slip: PayrollPayslip): number | null {
  if ((slip.entry.calculationVersion ?? 1) >= 3 && Number.isFinite(slip.totals.overtimeMinutes)) {
    return slip.totals.overtimeMinutes / 60;
  }
  return slip.entry.monthlySummary?.overtimeHours ??
    (Number.isFinite(slip.totals.overtimeMinutes) ? slip.totals.overtimeMinutes / 60 : null);
}

function slipAbsenceDays(slip: PayrollPayslip): number | null {
  if ((slip.entry.calculationVersion ?? 1) >= 3 && Number.isFinite(slip.totals.deductionMinutes)) {
    const hoursPerDay = Number.isFinite(slip.entry.ruleSnapshot?.dailyBasicHours) && (slip.entry.ruleSnapshot?.dailyBasicHours ?? 0) > 0
      ? Number(slip.entry.ruleSnapshot!.dailyBasicHours)
      : 8;
    return slip.totals.deductionMinutes / (hoursPerDay * 60);
  }
  if (slip.entry.monthlySummary) return slip.entry.monthlySummary.absenceDays;
  return Number.isFinite(slip.totals.deductionMinutes) ? slip.totals.deductionMinutes / 480 : null;
}

async function fetchSelfJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const languageCode = i18n.language === "en" ? "en" : "ar";
  let response: Response;
  try {
    response = await resilientFetch(`/api/self${path}`, {
      credentials: "include",
      signal,
      headers: { "Accept-Language": languageCode },
    });
  } catch (cause) {
    if (cause instanceof NetworkRequestError) {
      throw new Error(localized(
        "تعذر الاتصال بالخادم لتحميل قسيمة الراتب. أعد المحاولة.",
        "Could not reach the server to load your payslip. Please try again.",
      ));
    }
    throw cause;
  }
  const body = await response.json().catch(() => ({})) as { message?: string };
  if (!response.ok) {
    throw new Error(translateError(body.message || localized(
      "تعذر تحميل قسيمة الراتب.",
      "Could not load your payslip.",
    )));
  }
  return body as T;
}

export default function SelfPayslipsPanel({ refreshToken = 0 }: { refreshToken?: number }) {
  const [summaries, setSummaries] = useState<SelfPayslipSummary[]>([]);
  const [selectedMonth, setSelectedMonth] = useState("");
  const [slip, setSlip] = useState<PayrollPayslip | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingSlip, setLoadingSlip] = useState(false);
  const [exporting, setExporting] = useState<"" | "print" | "pdf">("");
  const [error, setError] = useState("");
  const listController = useRef<AbortController | null>(null);
  const slipController = useRef<AbortController | null>(null);
  const slipRequestSeq = useRef(0);

  const loadList = useCallback(async () => {
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    setLoadingList(true);
    setError("");
    try {
      const result = await fetchSelfJson<{ payslips: SelfPayslipSummary[] }>("/payslips", controller.signal);
      if (controller.signal.aborted) return;
      const items = Array.isArray(result.payslips) ? result.payslips : [];
      setSummaries(items);
      setSelectedMonth((current) => {
        if (current && items.some((item) => item.month === current)) return current;
        return items[0]?.month ?? "";
      });
      if (!items.length) setSlip(null);
    } catch (cause) {
      if ((cause as Error)?.name === "AbortError" || controller.signal.aborted) return;
      setError((cause as Error)?.message || localized("تعذر تحميل قائمة قسائم الراتب.", "Could not load your payslips list."));
    } finally {
      if (!controller.signal.aborted) {
        listController.current = null;
        setLoadingList(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadList();
    return () => { listController.current?.abort(); };
  }, [loadList, refreshToken]);

  useEffect(() => {
    slipController.current?.abort();
    if (!selectedMonth) {
      setSlip(null);
      setLoadingSlip(false);
      return;
    }
    const controller = new AbortController();
    slipController.current = controller;
    const seq = ++slipRequestSeq.current;
    setLoadingSlip(true);
    setError("");
    void (async () => {
      try {
        const result = await fetchSelfJson<PayrollPayslip>(`/payslips/${encodeURIComponent(selectedMonth)}`, controller.signal);
        if (controller.signal.aborted || slipRequestSeq.current !== seq) return;
        setSlip(result);
      } catch (cause) {
        if ((cause as Error)?.name === "AbortError" || controller.signal.aborted || slipRequestSeq.current !== seq) return;
        setSlip(null);
        setError((cause as Error)?.message || localized("تعذر تحميل قسيمة الراتب.", "Could not load your payslip."));
      } finally {
        if (!controller.signal.aborted && slipRequestSeq.current === seq) {
          slipController.current = null;
          setLoadingSlip(false);
        }
      }
    })();
    return () => { controller.abort(); };
  }, [selectedMonth, refreshToken]);

  const handleExport = async (kind: "print" | "pdf") => {
    if (!selectedMonth || exporting || loadingSlip) return;
    setExporting(kind);
    setError("");
    const languageCode: "ar" | "en" = i18n.language === "en" ? "en" : "ar";
    try {
      const [freshSlip, report] = await Promise.all([
        fetchSelfJson<PayrollPayslip>(`/payslips/${encodeURIComponent(selectedMonth)}`),
        import("../lib/payroll-report"),
      ]);
      setSlip(freshSlip);
      if (kind === "print") await report.printPayrollPayslip(freshSlip, languageCode);
      else await report.downloadPayrollPayslipPdf(freshSlip, languageCode);
    } catch (cause) {
      setError((cause as Error)?.message || localized("تعذر تجهيز قسيمة الراتب.", "Could not prepare your payslip."));
    } finally {
      setExporting("");
    }
  };

  const overtimeHoursValue = slip ? slipOvertimeHours(slip) : null;
  const absenceDaysValue = slip ? slipAbsenceDays(slip) : null;

  return (
    <section className="self-panel self-payslips" aria-labelledby="self-payslips-title" data-testid="self-payslips-panel">
      <div className="self-panel-heading">
        <div>
          <span className="self-section-kicker"><FileText size={15} />{" "}{localized("الخدمة الذاتية للرواتب", "Payroll self-service")}</span>
          <h3 id="self-payslips-title">{localized("قسائم الراتب", "My payslips")}</h3>
        </div>
        <span className="self-count">{summaries.length}</span>
      </div>

      {error && (
        <div className="self-alert self-alert-error self-payslip-alert" role="alert">
          <AlertCircle size={17} />
          <span>{error}</span>
        </div>
      )}

      {loadingList && !summaries.length ? (
        <div className="self-empty">{localized("جارٍ تحميل قسائم الراتب المعتمدة…", "Loading your approved payslips…")}</div>
      ) : !summaries.length ? (
        <div className="self-empty">{localized("لا توجد قسائم راتب معتمدة متاحة لك حتى الآن.", "No approved payslips are available for you yet.")}</div>
      ) : (
        <div className="self-payslip-body">
          <div className="self-payslip-controls">
            <div className="self-field self-payslip-month-field">
              <label htmlFor="self-payslip-month">{localized("الشهر المعتمد", "Approved month")}</label>
              <select
                id="self-payslip-month"
                value={selectedMonth}
                onChange={(event) => setSelectedMonth(event.target.value)}
                disabled={loadingList || !!exporting}
              >
                {summaries.map((item) => (
                  <option key={item.month} value={item.month}>
                    {formatMonthLabel(item.month)} ({item.month}) — {localized("المراجعة", "Rev.")} {item.revision}
                  </option>
                ))}
              </select>
            </div>

            <div className="self-payslip-actions">
              <button
                type="button"
                className="self-payslip-btn"
                onClick={() => void handleExport("print")}
                disabled={!slip || loadingSlip || !!exporting}
              >
                <Printer size={15} aria-hidden="true" />
                {exporting === "print"
                  ? localized("جارٍ التجهيز…", "Preparing…")
                  : localized("طباعة القسيمة", "Print payslip")}
              </button>
              <button
                type="button"
                className="self-payslip-btn is-primary"
                onClick={() => void handleExport("pdf")}
                disabled={!slip || loadingSlip || !!exporting}
              >
                <FileDown size={15} aria-hidden="true" />
                {exporting === "pdf"
                  ? localized("جارٍ التجهيز…", "Preparing…")
                  : localized("تنزيل PDF", "Download PDF")}
              </button>
            </div>
          </div>

          {loadingSlip && !slip ? (
            <div className="self-empty">{localized("جارٍ تحميل تفاصيل القسيمة…", "Loading payslip details…")}</div>
          ) : slip ? (
            <div className="self-payslip-card" data-testid="self-payslip-card">
              <div className="self-payslip-meta">
                <span className="self-status status-approved">{localized("معتمد / مقفل", "Approved / locked")}</span>
                <span className="self-muted">
                  {formatMonthLabel(slip.month)} · {localized("المراجعة المحفوظة", "Saved revision")}: <bdi>{slip.revision}</bdi>
                </span>
              </div>

              <dl className="self-payslip-grid">
                <div className="self-payslip-row">
                  <dt>{localized("الراتب الأساسي الشهري", "Monthly base salary")}</dt>
                  <dd><bdi>{formatMoney(slip.entry.salary)}</bdi></dd>
                </div>
                <div className="self-payslip-row">
                  <dt>{localized("بدل الطعام الشهري الثابت", "Fixed monthly food allowance")}</dt>
                  <dd><bdi>{formatMoney(slip.entry.food)}</bdi></dd>
                </div>
                <div className="self-payslip-row">
                  <dt>{localized("بدلات أخرى شهرية", "Other monthly allowances")}</dt>
                  <dd><bdi>{formatMoney(slip.entry.other ?? "0.00")}</bdi></dd>
                </div>
                <div className="self-payslip-row">
                  <dt>
                    {localized("قيمة الإضافي", "Overtime pay")}
                    {overtimeHoursValue !== null && (
                      <small> ({formatQuantity(overtimeHoursValue)} {localized("ساعة", "Hour")})</small>
                    )}
                  </dt>
                  <dd><bdi>{formatMoney(slip.totals.overtime)}</bdi></dd>
                </div>
                <div className="self-payslip-row">
                  <dt>
                    {localized("الخصومات", "Deductions")}
                    {absenceDaysValue !== null && (
                      <small> ({formatQuantity(absenceDaysValue)} {localized("يوم", "day")})</small>
                    )}
                  </dt>
                  <dd><bdi>{formatMoney(slip.totals.deduction)}</bdi></dd>
                </div>
                <div className="self-payslip-row is-net">
                  <dt>{localized("صافي الراتب", "Net salary")}</dt>
                  <dd><bdi>{formatMoney(slip.totals.net)}</bdi></dd>
                </div>
              </dl>

              <p className="self-payslip-note">
                {localized(
                  "صادرة من مسير معتمد خاص بحسابك فقط. هذه القسيمة ليست إثبات دفع أو تحويل بنكي.",
                  "Issued from approved payroll for your account only. This payslip is not proof of payment or bank transfer.",
                )}
              </p>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
