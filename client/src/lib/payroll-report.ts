import type { PayrollMonth, PayrollPayslip, PayrollPayslipsBatch } from "../../../shared/payroll";
import { loadReportBranding, type ReportBranding } from "./report-branding";
import { payrollReportCss } from "./payroll-report.css";
import { payrollPayslipCss } from "./payroll-payslip.css";
import { openPayrollPrintPreview } from "./payroll-print-preview";

type Language = "ar" | "en";
type PayrollLine = {
  employee: PayrollMonth["employees"][number] | undefined;
  entry: PayrollMonth["entries"][number];
  totals: PayrollMonth["totals"][string] | undefined;
};

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g,
  character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]!);
const label = (language: Language, ar: string, en: string) => language === "en" ? en : ar;
const timeout = async <T>(work: Promise<T>, stage = "assets"): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Payroll report ${stage} timed out`)), 15000);
    })]);
  } finally { clearTimeout(timer!); }
};

function validate(report: PayrollMonth, branding: ReportBranding) {
  if (!Number.isInteger(report.revision) || report.revision < 1) {
    throw new Error("Payroll report requires a saved revision.");
  }
  if (!Array.isArray(report.entries) || report.entries.length === 0) {
    throw new Error("Payroll report has no saved entries.");
  }
  if (!branding || !branding.companyNameAr?.trim() || !branding.companyNameEn?.trim() || !branding.logoSrc?.trim()) {
    throw new Error("Payroll report requires the factory logo and both factory names.");
  }
}

/** Parse decimal currency text without floating-point arithmetic. */
function cents(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const amount = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) ? (match[1] ? -amount : amount) : null;
}

function formatCents(amount: number, language: Language) {
  const sign = amount < 0 ? "−" : "";
  const absolute = Math.abs(amount);
  const integer = Math.floor(absolute / 100).toLocaleString(language === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn");
  const remainder = absolute % 100;
  return remainder === 0
    ? `${sign}${integer} SAR`
    : `${sign}${integer}.${String(remainder).padStart(2, "0")} SAR`;
}

function money(value: unknown, language: Language) {
  const amount = cents(value);
  return amount === null ? "—" : formatCents(amount, language);
}

function quantity(value: number | null | undefined, language: Language, maximumFractionDigits = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString(language === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", { maximumFractionDigits });
}

function overtimeHours(line: PayrollLine) {
  if ((line.entry.calculationVersion ?? 1) >= 3 && Number.isFinite(line.totals?.overtimeMinutes)) {
    return Math.round(Number(line.totals!.overtimeMinutes) / 60);
  }
  const value = line.entry.monthlySummary?.overtimeHours ??
    (Number.isFinite(line.totals?.overtimeMinutes) ? Number(line.totals?.overtimeMinutes) / 60 : null);
  return value === null ? null : Math.round(value);
}

function absenceDays(line: PayrollLine) {
  if ((line.entry.calculationVersion ?? 1) >= 3 && Number.isFinite(line.totals?.deductionMinutes)) {
    const snapshot = (line.entry as typeof line.entry & { ruleSnapshot?: { dailyBasicHours?: number } }).ruleSnapshot;
    const hoursPerDay = Number.isFinite(snapshot?.dailyBasicHours) && Number(snapshot?.dailyBasicHours) > 0
      ? Number(snapshot!.dailyBasicHours) : 8;
    return Math.round(Number(line.totals!.deductionMinutes) / (hoursPerDay * 60));
  }
  if (line.entry.monthlySummary) return Math.round(line.entry.monthlySummary.absenceDays);
  // Include partial-day shortfalls, not only full-day absence records.
  return Number.isFinite(line.totals?.deductionMinutes) ? Math.round(Number(line.totals?.deductionMinutes) / 480) : null;
}

function deductionFormula(entry: PayrollLine["entry"], language: Language) {
  return entry.calculationVersion === 2 || entry.monthlySummary
    ? label(language, "(الأساسي + البدلات) ÷ 30 × الأيام", "(base + allowances) ÷ 30 × days")
    : label(language, "الأساسي ÷ 30 × الأيام (v1)", "base ÷ 30 × days (v1)");
}

function overtimeFormula(entry: PayrollLine["entry"], language: Language) {
  if ((entry.calculationVersion ?? 1) < 3) {
    return label(language, "الأساسي ÷ 30 ÷ 8 × الساعات × 1.5", "Base ÷ 30 ÷ 8 × hours × 1.5");
  }
  const snapshot = (entry as typeof entry & { ruleSnapshot?: { dailyBasicHours?: number; overtimeMultiplier?: number } }).ruleSnapshot;
  const hours = Number.isFinite(snapshot?.dailyBasicHours) ? snapshot!.dailyBasicHours : 8;
  const multiplier = Number.isFinite(snapshot?.overtimeMultiplier) ? snapshot!.overtimeMultiplier : 1.5;
  return label(language,
    `الإضافي: الأجر الأساسي للساعة + (المعامل − 1) × الأجر الأساسي للساعة؛ ساعات الأساس اليومية ${hours}، معامل الإضافي ${multiplier}.`,
    `Overtime: basic hourly wage + (multiplier − 1) × basic hourly wage; saved daily basic hours ${hours}, overtime multiplier ${multiplier}.`);
}

function totalMoney(values: unknown[], language: Language) {
  const parsed = values.map(cents);
  if (parsed.some(value => value === null)) return "—";
  const sum = (parsed as number[]).reduce((total, value) => total + value, 0);
  return Number.isSafeInteger(sum) ? formatCents(sum, language) : "—";
}

function lineName(employee: PayrollLine["employee"], language: Language, userId: number) {
  const isEnglishSafe = (value: string | null | undefined) =>
    Boolean(value?.trim()) && !/[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/u.test(value!);
  const englishCandidate = isEnglishSafe(employee?.nameEn)
    ? employee!.nameEn!.trim()
    : isEnglishSafe(employee?.username) ? employee!.username!.trim() : "";
  const english = englishCandidate || `Employee ${userId}`;
  const arabic = employee?.nameAr?.trim() || employee?.nameEn?.trim() || employee?.username?.trim() || `الموظف ${userId}`;
  return language === "en"
    ? `<strong lang="en" dir="ltr">${escape(english)}</strong>`
    : `<strong lang="ar" dir="rtl">${escape(arabic)}</strong><small lang="en" dir="ltr">${escape(english)}</small>`;
}

function rowHtml(line: PayrollLine, language: Language) {
  return `<td class="payroll-employee-name">${lineName(line.employee, language, line.entry.userId)}</td>
    <td><bdi>${escape(money(line.entry.salary, language))}</bdi></td>
    <td><bdi>${escape(money(line.entry.food, language))}</bdi></td>
    <td><bdi>${escape(money(line.entry.other ?? "0.00", language))}</bdi></td>
    <td><bdi>${escape(money(line.totals?.overtime, language))}</bdi><small class="payroll-detail">${escape(label(language, "الساعات", "Hours"))}: ${escape(quantity(overtimeHours(line), language))}</small></td>
    <td><bdi>${escape(money(line.totals?.deduction, language))}</bdi><small class="payroll-detail payroll-absence">${escape(label(language, "أيام الغياب", "Absence days"))}: ${escape(quantity(absenceDays(line), language))}</small></td>
    <td><bdi>${escape(money(line.totals?.net, language))}</bdi></td>`;
}

function hasCompleteUniqueMonthDays(days: unknown, month: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match || !Array.isArray(days)) return false;
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return false;
  const expectedCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const dates = days.map(day => day && typeof day === "object" ? (day as { date?: unknown }).date : null);
  if (dates.length !== expectedCount || dates.some(date => typeof date !== "string")) return false;
  const expected = new Set(Array.from({ length: expectedCount }, (_, index) =>
    `${match[1]}-${match[2]}-${String(index + 1).padStart(2, "0")}`));
  const actual = dates as string[];
  return actual.every(date => expected.has(date)) && new Set(actual).size === expectedCount;
}

function warningNeeded(lines: PayrollLine[], month: string) {
  return lines.some(({ totals, entry }) => {
    const summaryValid = !!entry.monthlySummary &&
      Number.isFinite(entry.monthlySummary.overtimeHours) && entry.monthlySummary.overtimeHours >= 0 && entry.monthlySummary.overtimeHours <= 744 &&
      Math.abs(entry.monthlySummary.overtimeHours * 100 - Math.round(entry.monthlySummary.overtimeHours * 100)) < 1e-8 &&
      Number.isFinite(entry.monthlySummary.absenceDays) && entry.monthlySummary.absenceDays >= 0 && entry.monthlySummary.absenceDays <= 30 &&
      Math.abs(entry.monthlySummary.absenceDays * 100 - Math.round(entry.monthlySummary.absenceDays * 100)) < 1e-8;
    return (
    !totals || totals.ready !== true || (Number.isFinite(totals.pending) && totals.pending > 0) ||
    (!summaryValid && (!hasCompleteUniqueMonthDays(entry.days, month) ||
      (Array.isArray(entry.days) && entry.days.some(day => day?.status === "pending"))))
    );
  });
}

function pendingCount(lines: PayrollLine[]) {
  if (lines.some(({ totals }) => !totals || !Number.isFinite(totals.pending))) return "—";
  return String(lines.reduce((sum, { totals }) => sum + totals!.pending, 0));
}

function grandRow(lines: PayrollLine[], language: Language) {
  const values = [
    totalMoney(lines.map(line => line.entry.salary), language),
    totalMoney(lines.map(line => line.entry.food), language),
    totalMoney(lines.map(line => line.entry.other ?? "0.00"), language),
    totalMoney(lines.map(line => line.totals?.overtime), language),
    totalMoney(lines.map(line => line.totals?.deduction), language),
    totalMoney(lines.map(line => line.totals?.net), language),
  ];
  return `<th scope="row" colspan="1">${label(language, "الإجمالي الكلي", "Grand totals")}</th>${values.map(value =>
    `<td><bdi>${escape(value)}</bdi></td>`).join("")}`;
}

export function payrollReportHtml(report: PayrollMonth, branding: ReportBranding, language: Language) {
  validate(report, branding);
  const pending = pendingCount(report.entries.map(entry => ({
    entry, totals: report.totals?.[String(entry.userId)],
    employee: report.employees?.find(person => person.id === entry.userId),
  })));
  const generated = new Date().toLocaleString(language === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", {
    timeZone: "Asia/Riyadh",
  });
  const preliminary = warningNeeded(report.entries.map(entry => ({
    entry, totals: report.totals?.[String(entry.userId)],
    employee: report.employees?.find(person => person.id === entry.userId),
  })), report.month);
  return `<!doctype html><html lang="${language}" dir="${language === "en" ? "ltr" : "rtl"}">
  <head><meta charset="utf-8"><title>${escape(label(language, "مسير الرواتب", "Payroll report"))} — ${escape(report.month)}</title>
  <style>${payrollReportCss}</style></head><body><main class="payroll-document">
  <section class="payroll-page"><header class="payroll-header">
  <img class="payroll-logo" alt="${label(language, "شعار المصنع", "Factory logo")}" src="${escape(branding.logoSrc)}">
  <div class="payroll-factory"><strong lang="ar" dir="rtl">${escape(branding.companyNameAr)}</strong>
  <span lang="en" dir="ltr">${escape(branding.companyNameEn)}</span></div></header>
  <div class="payroll-heading"><h1>${label(language, "مسير الرواتب الشهري", "Monthly payroll report")}</h1>
  <span class="payroll-month">${label(language, "الشهر", "Month")}: <bdi>${escape(report.month)}</bdi>
  &nbsp; · &nbsp; ${label(language, "المراجعة", "Revision")}: <bdi>${escape(report.revision)}</bdi></span></div>
  <div class="payroll-meta"><span class="payroll-status">${preliminary
    ? label(language, "أولي / غير معتمد", "Preliminary / unapproved")
    : report.status === "approved"
      ? label(language, "معتمد / مقفل", "Approved / locked")
      : label(language, "مراجَع / غير معتمد", "Reviewed / unapproved")}</span>
  <span>${label(language, "عدد المعلّق", "Pending count")}: <bdi>${escape(pending)}</bdi></span></div>
  ${preliminary ? `<div class="payroll-warning" role="note">${label(language,
     "تنبيه: هذا كشف أولي وغير نهائي؛ توجد إجماليات غير جاهزة أو مفقودة، أو تفاصيل يومية ناقصة/مكررة، أو عناصر معلّقة. راجع القيم قبل استخدامها.",
     "PRELIMINARY — NON-FINAL: totals are missing or not ready, daily details are missing or duplicated, or items remain pending. Review amounts before use.")}</div>` : ""}
  <p class="payroll-formulas">${report.entries.some(entry => (entry.calculationVersion ?? 1) >= 3)
    ? label(language,
      "المادة 107: (أجر الساعة الإجمالي + (المعامل − 1) × أجر الأساسي للساعة) × ساعات الإضافي. المقسوم عليه: 30 × ساعات الأساس اليومية من لقطة إعدادات المصنع. الخصم من الأساسي والبدلات مرة واحدة. الكميات تشمل التعديلات الموثقة. الإصدارات السابقة محفوظة.",
      "Article 107: (total hourly wage + (factor − 1) × basic hourly wage) × overtime hours. Divisor: 30 × daily basic hours from the frozen factory rules. Absence is deducted once from basic and allowances. Quantities include audited adjustments. Historical formulas are preserved.")
    : label(language,
      "الإضافي: الأساسي ÷ 30 ÷ 8 × الساعات × 1.5. خصم الإصدار 1: الأساسي ÷ 30 × أيام الغياب. خصم الإصدار 2: (الأساسي + بدل الطعام + البدلات الأخرى) ÷ 30 × أيام الغياب. يعرض التقرير ساعات/أيام الملخص الشهري عند توفره، ولا يحوّلها إلى أيام حضور يومية.",
      "Overtime: base ÷ 30 ÷ 8 × hours × 1.5. Version 1 deduction: base ÷ 30 × absence days. Version 2 deduction: (base + food + other allowances) ÷ 30 × absence days. Monthly summary hours/days are shown as entered and are not converted into daily attendance records.")}</p>
  <table class="payroll-table"><colgroup>${[26, 14, 10, 12, 12, 12, 14].map(width => `<col style="width:${width}%">`).join("")}</colgroup>
  <thead><tr>${[
    label(language, "الموظف", "Employee"), label(language, "الراتب", "Salary"),
    label(language, "الطعام", "Food"), label(language, "بدلات أخرى", "Other allowances"), label(language, "الإضافي", "Overtime"),
    label(language, "الخصومات", "Deductions"), label(language, "الصافي", "Net"),
  ].map(text => `<th>${text}</th>`).join("")}</tr></thead><tbody></tbody><tfoot></tfoot></table>
  <footer class="payroll-footer"><span>${label(language, "تاريخ الإصدار (الرياض)", "Generated (Riyadh)")}: <bdi>${escape(generated)}</bdi></span>
  <span class="payroll-page-number"></span></footer></section></main></body></html>`;
}

/** Shared measured pagination for printed pages and PDF exports. */
export async function preparePayrollReport(report: PayrollMonth, branding: ReportBranding, language: Language) {
  validate(report, branding);
  const lines: PayrollLine[] = report.entries.map(entry => ({
    entry,
    employee: report.employees?.find(person => person.id === entry.userId),
    totals: report.totals?.[String(entry.userId)],
  }));
  const frame = document.createElement("iframe");
  frame.title = label(language, "مسير الرواتب", "Payroll report");
  frame.dataset.hrPayrollReport = "";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0";
  const loaded = new Promise<void>(resolve => { frame.onload = () => resolve(); });
  frame.srcdoc = payrollReportHtml(report, branding, language);
  document.body.appendChild(frame);
  try {
    await timeout(loaded, "frame");
    const doc = frame.contentDocument!;
    doc.body.getBoundingClientRect();
    await timeout(doc.fonts.ready, "fonts");
    if (Array.from(doc.images).some(image => !image.complete || image.naturalWidth === 0)) {
      throw new Error(label(language, "تعذر تحميل شعار المصنع.", "The factory logo could not be loaded."));
    }
    // iframe load includes embedded images. Off-screen PNG decode() can await
    // a paint indefinitely; use the same complete/naturalWidth check as HR reports.
    const root = doc.querySelector(".payroll-document")!;
    const template = doc.querySelector<HTMLElement>(".payroll-page")!;
    let page = template;
    const addPage = () => {
      page = template.cloneNode(true) as HTMLElement;
      page.querySelector("tbody")!.replaceChildren();
      page.querySelector("tfoot")!.replaceChildren();
      root.appendChild(page);
    };
    const fits = () => {
      const table = page.querySelector(".payroll-table")!;
      const footer = page.querySelector(".payroll-footer")!;
      return table.getBoundingClientRect().bottom + 5 <= footer.getBoundingClientRect().top;
    };
    const total = doc.createElement("tr");
    total.innerHTML = grandRow(lines, language);
    for (const line of lines) {
      const tr = doc.createElement("tr");
      tr.innerHTML = rowHtml(line, language);
      page.querySelector("tbody")!.appendChild(tr);
      page.querySelector("tfoot")!.appendChild(total);
      const fitsWithTotals = fits();
      total.remove();
      if (!fitsWithTotals) {
        tr.remove();
        if (!page.querySelector("tbody")!.children.length) {
          throw new Error(label(language, "بيانات أحد الموظفين أكبر من مساحة الصفحة.", "An employee row exceeds the page area."));
        }
        addPage();
        page.querySelector("tbody")!.appendChild(tr);
        page.querySelector("tfoot")!.appendChild(total);
        if (!fits()) throw new Error(label(language, "بيانات أحد الموظفين أكبر من مساحة الصفحة.", "An employee row exceeds the page area."));
        total.remove();
      }
    }
    page.querySelector("tfoot")!.appendChild(total);
    if (!fits()) throw new Error(label(language, "تعذر احتواء إجمالي الرواتب في الصفحة.", "Grand totals do not fit on the final page."));
    const pages = Array.from(doc.querySelectorAll<HTMLElement>(".payroll-page"));
    pages.forEach((entry, index) => {
      entry.querySelector(".payroll-page-number")!.textContent =
        `${label(language, "صفحة", "Page")} ${index + 1} / ${pages.length}`;
    });
    return { frame, pages, dispose: () => frame.remove() };
  } catch (error) {
    frame.remove();
    throw error;
  }
}

export async function printPayrollReport(report: PayrollMonth, language: Language, previewWindow?: Window, directPrint = false) {
  if (directPrint) {
    previewWindow?.close();
    const branding = await loadReportBranding(language);
    const prepared = await preparePayrollReport(report, branding, language);
    const target = prepared.frame.contentWindow!;
    target.addEventListener("afterprint", prepared.dispose, { once: true });
    window.setTimeout(prepared.dispose, 300000);
    target.focus(); target.print();
    return;
  }
  const target = previewWindow || openPayrollPrintPreview(language);
  try {
  const branding = await loadReportBranding(language);
  if (!branding.companyNameAr?.trim() || !branding.companyNameEn?.trim()) {
    throw new Error(label(language, "يلزم إدخال اسمي المصنع بالعربية والإنجليزية.", "Both Arabic and English factory names are required."));
  }
  const prepared = await preparePayrollReport(report, branding, language);
  try {
    if (target.closed) return;
    const doc = target.document;
    doc.open();
    doc.write(`<!doctype html>${prepared.frame.contentDocument!.documentElement.outerHTML}`);
    doc.close();
    const style = doc.createElement("style");
    style.textContent = `.payroll-preview-tools{position:sticky;top:0;z-index:10;display:flex;align-items:center;justify-content:center;gap:16px;padding:12px;background:#183b3d;color:white;font:14px Payroll,sans-serif}.payroll-preview-tools button{padding:8px 24px;border:0;border-radius:4px;background:#fff;color:#183b3d;font:700 14px Payroll,sans-serif;cursor:pointer}.payroll-preview-tools button:focus-visible{outline:3px solid #b37d2e;outline-offset:3px}@media screen and (max-width:1060px){body{overflow-x:auto}.payroll-preview-tools{position:sticky;left:0;width:100vw}}@media print{.payroll-preview-tools{display:none!important}}`;
    doc.head.append(style);
    const toolbar = doc.createElement("nav");
    toolbar.className = "payroll-preview-tools";
    toolbar.setAttribute("aria-label", label(language, "أدوات المعاينة", "Preview tools"));
    const title = doc.createElement("span");
    title.textContent = label(language, "معاينة المسير المحفوظ", "Saved payroll preview");
    const print = doc.createElement("button");
    print.type = "button";
    print.disabled = true;
    print.textContent = label(language, "طباعة", "Print");
    print.addEventListener("click", () => { target.focus(); target.print(); });
    toolbar.append(title, print);
    doc.body.prepend(toolbar);
    await timeout(doc.fonts.ready, "preview fonts");
    if (!target.closed) { print.disabled = false; target.focus(); }
  } finally { prepared.dispose(); }
  } catch (error) { if (!target.closed) target.close(); throw error; }
}

export async function downloadPayrollPdf(report: PayrollMonth, language: Language) {
  const branding = await loadReportBranding(language);
  if (!branding.companyNameAr?.trim() || !branding.companyNameEn?.trim()) {
    throw new Error(label(language, "يلزم إدخال اسمي المصنع بالعربية والإنجليزية.", "Both Arabic and English factory names are required."));
  }
  const prepared = await preparePayrollReport(report, branding, language);
  try {
    const [{ jsPDF }, { loadPayrollPdfFonts, paintPayrollPdfPage }] = await Promise.all([
      import("jspdf"), import("./payroll-pdf"),
    ]);
    const fonts = await loadPayrollPdfFonts();
    const pdf = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4", compress: true });
    fonts.forEach(({ name, data }, index) => {
      pdf.addFileToVFS(name, data);
      pdf.addFont(name, "Payroll", index ? "bold" : "normal");
    });
    pdf.setProperties({
      title: `${label(language, "مسير الرواتب", "Payroll report")} — ${report.month} — revision ${report.revision}`,
      author: branding.companyNameAr,
    });
    for (const [index, page] of prepared.pages.entries()) {
      if (index) pdf.addPage();
      paintPayrollPdfPage(pdf, page);
    }
    pdf.save(`${language === "en" ? "payroll" : "مسير-الرواتب"}-${report.month}-r${report.revision}.pdf`);
  } finally {
    prepared.dispose();
  }
}

/** A payslip consumes only its employee-scoped, committed server payload. */
export function payrollPayslipHtml(slip: PayrollPayslip, branding: ReportBranding, language: Language) {
  if (!Number.isInteger(slip.revision) || slip.revision < 1 ||
      !Number.isInteger(slip.entry?.userId) || slip.entry.userId !== slip.employee?.id ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(slip.month) || !slip.totals) {
    throw new Error(label(language, "يلزم بند راتب محفوظ وصالح للموظف.", "A valid saved employee payroll entry is required."));
  }
  if (!branding?.companyNameAr?.trim() || !branding.companyNameEn?.trim() || !branding.logoSrc?.trim()) {
    throw new Error(label(language, "يلزم شعار المصنع واسماه بالعربية والإنجليزية.", "The factory logo and both factory names are required."));
  }
  const preliminary = warningNeeded([{ entry: slip.entry, employee: slip.employee, totals: slip.totals }], slip.month);
  const slipLine: PayrollLine = { entry: slip.entry, employee: slip.employee, totals: slip.totals };
  const hoursValue = overtimeHours(slipLine);
  const absenceValue = absenceDays(slipLine);
  const hoursDisplay = hoursValue === null
    ? "—" : `${quantity(hoursValue, language)} ${label(language, "ساعة", "hours")}`;
  const rows = [
    [label(language, "الراتب الأساسي الشهري", "Monthly base salary"), money(slip.entry.salary, language)],
    [label(language, "بدل الطعام الشهري الثابت", "Fixed monthly food allowance"), money(slip.entry.food, language)],
    [label(language, "بدلات أخرى شهرية", "Other monthly allowances"), money(slip.entry.other ?? "0.00", language)],
    [label(language, "إجمالي ساعات الإضافي", "Total overtime hours"), hoursDisplay],
     [label(language, "معادلة الإضافي", "Overtime formula"), overtimeFormula(slip.entry, language)],
    [label(language, "قيمة الإضافي", "Overtime pay"), money(slip.totals.overtime, language)],
    [label(language, "أيام الغياب", "Absence days"), absenceValue === null ? "—" : quantity(absenceValue, language)],
    [label(language, "قاعدة خصم الغياب", "Absence deduction basis"), deductionFormula(slip.entry, language)],
    [label(language, "الخصومات", "Deductions"), money(slip.totals.deduction, language)],
    [label(language, "صافي الراتب", "Net salary"), money(slip.totals.net, language)],
  ];
  const generated = new Date().toLocaleString(language === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", { timeZone: "Asia/Riyadh" });
  return `<!doctype html><html lang="${language}" dir="${language === "en" ? "ltr" : "rtl"}"><head>
  <meta charset="utf-8"><title>${label(language, "قسيمة راتب", "Payslip")} — ${escape(slip.month)} — ${escape(slip.employee.id)}</title>
  <style>${payrollPayslipCss}</style></head><body><main class="payslip-document"><section class="payslip-page">
  <header class="payroll-header"><img class="payroll-logo" alt="${label(language, "شعار المصنع", "Factory logo")}" src="${escape(branding.logoSrc)}">
  <div class="payroll-factory"><strong lang="ar" dir="rtl">${escape(branding.companyNameAr)}</strong>
  <span lang="en" dir="ltr">${escape(branding.companyNameEn)}</span></div></header>
  <div class="payroll-heading"><h1>${label(language, "قسيمة الراتب الشهرية", "Monthly payslip")}</h1>
  <span class="payroll-month">${label(language, "الشهر", "Month")}: <bdi>${escape(slip.month)}</bdi> ·
  ${label(language, "المراجعة المحفوظة", "Saved revision")}: <bdi>${escape(slip.revision)}</bdi></span></div>
  <div class="payslip-employee">${lineName(slip.employee, language, slip.entry.userId)}
  <small>${label(language, "معرّف الموظف", "Employee ID")}: <bdi>${escape(slip.employee.id)}</bdi></small></div>
  <div class="payroll-meta"><span class="payroll-status">${preliminary
    ? label(language, "أولي / غير نهائي", "Preliminary / non-final")
    : label(language, "مراجَع", "Reviewed")}</span>
  <span>${slip.status === "approved" ? label(language, "المسير معتمد / مقفل", "Payroll approved / locked")
    : label(language, "المسير غير معتمد", "Payroll unapproved")}</span>
  <span>${label(language, "أيام معلّقة", "Pending days")}: <bdi>${escape(Number.isFinite(slip.totals.pending) ? slip.totals.pending : "—")}</bdi></span></div>
  ${preliminary ? `<div class="payroll-warning">${label(language,
     "قسيمة أولية وغير نهائية: توجد تفاصيل يومية غير مكتملة أو معلّقة أو قيم تحتاج المراجعة. لا تعتمد الصافي قبل إتمام المراجعة.",
     "PRELIMINARY — NON-FINAL: incomplete or pending daily details or amounts need review. Do not rely on net salary until review is complete.")}</div>` : ""}
  <table class="payslip-table"><thead><tr><th scope="col">${label(language, "البند", "Item")}</th><th scope="col">${label(language, "القيمة", "Value")}</th></tr></thead><tbody>
  ${rows.map(([title, value], index) => `<tr${index === rows.length - 1 ? ' class="payslip-net"' : ""}><th scope="row">${title}</th><td><bdi>${escape(value)}</bdi></td></tr>`).join("")}
  </tbody></table><p class="payslip-note">${label(language,
    "صادرة من مسير محفوظ. هذه القسيمة ليست إثبات دفع أو تحويل بنكي.",
    "Issued from saved payroll. This payslip is not proof of payment or bank transfer.")}</p>
  <footer class="payroll-footer"><span>${label(language, "تاريخ الإصدار (الرياض)", "Generated (Riyadh)")}: <bdi>${escape(generated)}</bdi></span>
  <span>${label(language, "صفحة", "Page")} 1 / 1</span></footer></section></main></body></html>`;
}

export async function preparePayrollPayslip(slip: PayrollPayslip, branding: ReportBranding, language: Language) {
  const html = payrollPayslipHtml(slip, branding, language);
  const frame = document.createElement("iframe");
  frame.title = label(language, "قسيمة الراتب", "Payslip");
  frame.dataset.hrPayrollPayslip = "";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0";
  const loaded = new Promise<void>(resolve => { frame.onload = () => resolve(); });
  frame.srcdoc = html;
  document.body.appendChild(frame);
  try {
    await timeout(loaded, "frame");
    const doc = frame.contentDocument!;
    await timeout(doc.fonts.ready, "fonts");
    if (Array.from(doc.images).some(image => !image.complete || image.naturalWidth === 0)) {
      throw new Error(label(language, "تعذر تحميل شعار المصنع.", "The factory logo could not be loaded."));
    }
    const page = doc.querySelector<HTMLElement>(".payslip-page")!;
    const footer = page.querySelector(".payroll-footer")!;
    const note = page.querySelector(".payslip-note")!;
    if (note.getBoundingClientRect().bottom + 5 > footer.getBoundingClientRect().top ||
        page.scrollHeight > page.clientHeight + 1) {
      throw new Error(label(language, "بيانات القسيمة أكبر من مساحة الصفحة.", "Payslip content exceeds the page area."));
    }
    return { frame, page, dispose: () => frame.remove() };
  } catch (cause) { frame.remove(); throw cause; }
}

export async function printPayrollPayslip(slip: PayrollPayslip, language: Language) {
  const prepared = await preparePayrollPayslip(slip, await loadReportBranding(language), language);
  try {
    const target = prepared.frame.contentWindow!;
    target.addEventListener("afterprint", prepared.dispose, { once: true });
    window.setTimeout(prepared.dispose, 300000);
    target.focus();
    target.print();
  } catch (cause) { prepared.dispose(); throw cause; }
}

type PayslipPdfDeps = {
  jsPDF: typeof import("jspdf").jsPDF;
  fonts: Awaited<ReturnType<typeof import("./payroll-pdf").loadPayrollPdfFonts>>;
  paintPayrollPdfPage: typeof import("./payroll-pdf").paintPayrollPdfPage;
};

const payslipPdfFilename = (slip: PayrollPayslip, language: Language) =>
  `payslip-${slip.month}-${slip.employee.id}-r${slip.revision}-${language}.pdf`;

async function renderPayslipPdf(
  slip: PayrollPayslip,
  branding: ReportBranding,
  language: Language,
  deps: PayslipPdfDeps,
) {
  const prepared = await preparePayrollPayslip(slip, branding, language);
  try {
    const pdf = new deps.jsPDF({ orientation: "portrait", unit: "pt", format: "a4", compress: true });
    deps.fonts.forEach(({ name, data }, index) => {
      pdf.addFileToVFS(name, data);
      pdf.addFont(name, "Payroll", index ? "bold" : "normal");
    });
    pdf.setProperties({ title: `Payslip — ${slip.month} — ${slip.employee.id} — r${slip.revision}`, author: branding.companyNameEn });
    deps.paintPayrollPdfPage(pdf, prepared.page);
    return pdf;
  } finally { prepared.dispose(); }
}

export async function downloadPayrollPayslipPdf(slip: PayrollPayslip, language: Language) {
  const branding = await loadReportBranding(language);
  const [{ jsPDF }, { loadPayrollPdfFonts, paintPayrollPdfPage }] = await Promise.all([
    import("jspdf"), import("./payroll-pdf"),
  ]);
  const fonts = await loadPayrollPdfFonts();
  const pdf = await renderPayslipPdf(slip, branding, language, { jsPDF, fonts, paintPayrollPdfPage });
  pdf.save(payslipPdfFilename(slip, language));
}

export type BulkPayslipsZipOptions = {
  isCancelled?: () => boolean;
  onProgress?: (completed: number, total: number) => void;
};

export type BulkPayslipsZipResult =
  | { downloaded: true; count: number; filename: string }
  | { downloaded: false; count: 0 };

function validatePayslipsBatch(batch: PayrollPayslipsBatch, language: Language) {
  if (!batch || !Number.isInteger(batch.revision) || batch.revision < 1 ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(batch.month) ||
      !Array.isArray(batch.payslips) || batch.payslips.length === 0) {
    throw new Error(label(language,
      "يلزم مسير محفوظ يحتوي على قسائم صالحة قبل إنشاء ملف ZIP.",
      "A saved payroll with valid payslips is required before creating a ZIP archive."));
  }
  if (batch.count !== batch.payslips.length) {
    throw new Error(label(language,
      "عدد القسائم المستلمة لا يطابق العدد المتوقع في المسير المحفوظ.",
      "The received payslip count does not match the saved payroll count."));
  }
  const seenIds = new Set<number>();
  for (const slip of batch.payslips) {
    if (!slip || slip.month !== batch.month || slip.revision !== batch.revision ||
        slip.status !== batch.status || !Number.isInteger(slip.entry?.userId) ||
        slip.entry.userId !== slip.employee?.id || !slip.totals) {
      throw new Error(label(language,
        "تحتوي حزمة القسائم على بيانات غير متطابقة مع المسير المحفوظ. أُوقف الإنشاء لتجنب ملف ناقص.",
        "The payslip batch contains data that does not match the saved payroll. Generation stopped to avoid an incomplete archive."));
    }
    if (seenIds.has(slip.employee.id)) {
      throw new Error(label(language,
        `يوجد تكرار للموظف رقم ${slip.employee.id} في حزمة القسائم. أُوقف الإنشاء لتجنب ملف ناقص.`,
        `Duplicate employee ID ${slip.employee.id} found in the payslip batch. Generation stopped to avoid an incomplete archive.`));
    }
    seenIds.add(slip.employee.id);
  }
}

export async function downloadPayrollPayslipsZip(
  batch: PayrollPayslipsBatch,
  language: Language,
  options?: BulkPayslipsZipOptions,
): Promise<BulkPayslipsZipResult> {
  validatePayslipsBatch(batch, language);
  const cancelled = () => Boolean(options?.isCancelled?.());
  if (cancelled()) return { downloaded: false, count: 0 };

  const branding = await loadReportBranding(language);
  if (!branding?.companyNameAr?.trim() || !branding?.companyNameEn?.trim() || !branding?.logoSrc?.trim()) {
    throw new Error(label(language, "يلزم شعار المصنع واسماه بالعربية والإنجليزية.", "The factory logo and both factory names are required."));
  }
  if (cancelled()) return { downloaded: false, count: 0 };

  const [{ jsPDF }, { loadPayrollPdfFonts, paintPayrollPdfPage }, { default: JSZip }] = await Promise.all([
    import("jspdf"), import("./payroll-pdf"), import("jszip"),
  ]);
  const fonts = await loadPayrollPdfFonts();
  if (cancelled()) return { downloaded: false, count: 0 };

  const zip = new JSZip();
  const total = batch.payslips.length;
  let completed = 0;
  options?.onProgress?.(0, total);

  for (const slip of batch.payslips) {
    if (cancelled()) return { downloaded: false, count: 0 };
    try {
      const pdf = await renderPayslipPdf(slip, branding, language, { jsPDF, fonts, paintPayrollPdfPage });
      if (cancelled()) return { downloaded: false, count: 0 };
      const bytes = new Uint8Array(pdf.output("arraybuffer"));
      if (bytes.byteLength === 0) {
        throw new Error(label(language, "ملف PDF الناتج فارغ.", "The generated PDF file is empty."));
      }
      zip.file(payslipPdfFilename(slip, language), bytes);
      completed += 1;
      options?.onProgress?.(completed, total);
    } catch (cause) {
      if (cancelled()) return { downloaded: false, count: 0 };
      const reason = cause instanceof Error && cause.message ? cause.message
        : label(language, "خطأ غير متوقع.", "Unexpected error.");
      throw new Error(label(language,
        `تعذر إنشاء قسيمة الموظف رقم ${slip.employee.id}: ${reason} لم يُنزّل ملف ZIP ناقص.`,
        `Could not generate payslip for employee ID ${slip.employee.id}: ${reason} No incomplete ZIP was downloaded.`));
    }
  }

  if (completed !== total) {
    throw new Error(label(language,
      "لم تكتمل جميع قسائم الشهر. لم يُنزّل ملف ZIP ناقص.",
      "Not all monthly payslips were generated. No incomplete ZIP was downloaded."));
  }
  if (cancelled()) return { downloaded: false, count: 0 };

  const blob = await zip.generateAsync({ type: "blob" });
  if (cancelled()) return { downloaded: false, count: 0 };

  const filename = `payslips-${batch.month}-r${batch.revision}-${language}.zip`;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { downloaded: true, count: completed, filename };
}
