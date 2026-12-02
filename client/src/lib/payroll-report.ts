import type { PayrollMonth } from "../../../shared/payroll";
import { loadReportBranding, type ReportBranding } from "./hr-monthly-report";
import { payrollReportCss } from "./payroll-report.css";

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
  return `${sign}${integer}.${String(absolute % 100).padStart(2, "0")} SAR`;
}

function money(value: unknown, language: Language) {
  const amount = cents(value);
  return amount === null ? "—" : formatCents(amount, language);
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
  return `<td>${lineName(line.employee, language, line.entry.userId)}</td>
    <td><bdi>${escape(money(line.entry.salary, language))}</bdi></td>
    <td><bdi>${escape(money(line.entry.food, language))}</bdi></td>
    <td><bdi>${escape(money(line.totals?.overtime, language))}</bdi></td>
    <td><bdi>${escape(money(line.totals?.deduction, language))}</bdi></td>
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
  return lines.some(({ totals, entry }) =>
    !totals || totals.ready !== true || (Number.isFinite(totals.pending) && totals.pending > 0) ||
    !hasCompleteUniqueMonthDays(entry.days, month) ||
    (Array.isArray(entry.days) && entry.days.some(day => day?.status === "pending")));
}

function pendingCount(lines: PayrollLine[]) {
  if (lines.some(({ totals }) => !totals || !Number.isFinite(totals.pending))) return "—";
  return String(lines.reduce((sum, { totals }) => sum + totals!.pending, 0));
}

function grandRow(lines: PayrollLine[], language: Language) {
  const values = [
    totalMoney(lines.map(line => line.entry.salary), language),
    totalMoney(lines.map(line => line.entry.food), language),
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
    "تنبيه: هذا كشف أولي وغير نهائي؛ توجد إجماليات غير جاهزة أو مفقودة، أو أيام ناقصة/مكررة، أو عناصر معلّقة. راجع القيم قبل استخدامها.",
    "PRELIMINARY — NON-FINAL: totals are missing or not ready, dates are missing or duplicated, or items remain pending. Review amounts before use.")}</div>` : ""}
  <table class="payroll-table"><colgroup><col style="width:24%">${Array.from({ length: 5 }, () => '<col style="width:15.2%">').join("")}</colgroup>
  <thead><tr>${[
    label(language, "الموظف", "Employee"), label(language, "الراتب", "Salary"),
    label(language, "الطعام", "Food"), label(language, "الإضافي", "Overtime"),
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
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1123px;height:794px;border:0";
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

export async function printPayrollReport(report: PayrollMonth, language: Language) {
  const branding = await loadReportBranding(language);
  if (!branding.companyNameAr?.trim() || !branding.companyNameEn?.trim()) {
    throw new Error(label(language, "يلزم إدخال اسمي المصنع بالعربية والإنجليزية.", "Both Arabic and English factory names are required."));
  }
  const prepared = await preparePayrollReport(report, branding, language);
  const target = prepared.frame.contentWindow!;
  target.addEventListener("afterprint", prepared.dispose, { once: true });
  window.setTimeout(prepared.dispose, 300000);
  target.focus();
  target.print();
}

export async function downloadPayrollPdf(report: PayrollMonth, language: Language) {
  const branding = await loadReportBranding(language);
  if (!branding.companyNameAr?.trim() || !branding.companyNameEn?.trim()) {
    throw new Error(label(language, "يلزم إدخال اسمي المصنع بالعربية والإنجليزية.", "Both Arabic and English factory names are required."));
  }
  const prepared = await preparePayrollReport(report, branding, language);
  try {
    const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import("html2canvas"), import("jspdf")]);
    const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
    pdf.setProperties({
      title: `${label(language, "مسير الرواتب", "Payroll report")} — ${report.month} — revision ${report.revision}`,
      author: branding.companyNameAr,
    });
    for (const [index, page] of prepared.pages.entries()) {
      const canvas = await html2canvas(page, {
        scale: 2, backgroundColor: "#fffefa", windowWidth: 1123, windowHeight: 794,
      });
      if (index) pdf.addPage();
      pdf.addImage(canvas.toDataURL("image/png"), "PNG", 10, 10, 277, 177, undefined, "FAST");
    }
    pdf.save(`${language === "en" ? "payroll" : "مسير-الرواتب"}-${report.month}-r${report.revision}.pdf`);
  } finally {
    prepared.dispose();
  }
}
