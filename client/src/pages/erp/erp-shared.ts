import i18n from "../../i18n";
import { loadReportBranding } from "../../lib/report-branding";
import { api } from "../../lib/app-api";

export const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);
const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const amount = (value: number) => money.format(Math.abs(value) < 0.005 ? 0 : value);
export const balanceText = (value: number) =>
  Math.abs(value) < 0.005 ? "0.00" : value > 0 ? money.format(value) : `${money.format(-value)} ${tx("دائن", "Cr")}`;
/** Statement balances: riyals, with a credit (negative) balance in parentheses. */
export const statementBalance = (value: number) => {
  const digits = money.format(Math.abs(value) < 0.005 ? 0 : Math.abs(value));
  return `${value <= -0.005 ? `(${digits})` : digits} ${tx("ريال", "SAR")}`;
};
export const count = (value: number) => value.toLocaleString("en-US");
export const searchKey = (value: string) =>
  value.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();

export type ErpAccount = {
  account_key: number; name: string; is_active: boolean; movements: number;
  debit: number; credit: number; balance: number; last_date: string | null;
};

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export type PrintColumn = { label: string; width: string; numeric?: boolean; nowrap?: boolean; left?: boolean };
export type PrintReport = {
  title: string; meta: [string, string][]; columns: PrintColumn[]; rows: string[][]; totals: [string, string][];
};

/** A4 report carrying the factory identity from Factory Settings. */
export async function printReport(report: PrintReport) {
  // Open during the click, before any await, so the browser does not block it.
  const popup = window.open("", "_blank");
  if (!popup) throw new Error(tx("اسمح بالنوافذ المنبثقة للطباعة.", "Allow pop-ups to print."));
  popup.opener = null;
  popup.document.body.textContent = tx("جارٍ تجهيز التقرير…", "Preparing report…");
  try {
    const language = i18n.language === "en" ? "en" : "ar";
    const [brand, profile] = await Promise.all([loadReportBranding(language), // Contact lines need settings access; the factory identity above them does not.
      api("/company-profile").catch(() => null)]);
    const factory = [
      profile?.address,
      profile?.phone && `${tx("هاتف", "Phone")}: ${profile.phone}`,
      profile?.email,
      profile?.tax_number && `${tx("الرقم الضريبي", "Tax no.")}: ${profile.tax_number}`,
    ].filter(Boolean);
    const cell = (value: string, index: number, tag = "td") =>
      `<${tag}${report.columns[index].numeric ? ' class="n"' : report.columns[index].left ? ' class="l"' : report.columns[index].nowrap ? ' class="w"' : ""}>${escape(value)}</${tag}>`;
    popup.document.open();
    popup.document.write(`<!doctype html><html lang="${language}" dir="${language === "en" ? "ltr" : "rtl"}"><head><meta charset="utf-8">
<title>${escape(report.title)}</title><style>
@page{size:A4 portrait;margin:10mm}*{box-sizing:border-box}body{margin:0;font:9px Arial,sans-serif;color:#14241f}
header{display:flex;gap:12px;align-items:center;border-bottom:2px solid #28644e;padding-bottom:8px}header img{width:64px;height:64px;object-fit:contain}
header b{font-size:15px;display:block}header small{display:block;color:#555}h1{font-size:16px;margin:10px 0 6px}
.meta,.totals{display:flex;flex-wrap:wrap;gap:6px 18px;margin:8px 0}.totals{font-size:12px;font-weight:bold;break-inside:avoid}
table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #bbb;padding:3px 4px;text-align:start;overflow-wrap:anywhere;vertical-align:top}
th{background:#eef3ef}.n{text-align:end;direction:ltr;unicode-bidi:plaintext;white-space:nowrap}.w{white-space:nowrap}th.l,td.l{text-align:left;direction:ltr}th{white-space:normal}thead{display:table-header-group}tr{break-inside:avoid}
</style></head><body>
<header><img src="${brand.logoSrc}" alt=""><div><b>${escape(brand.companyNameAr)}</b><small>${escape(brand.companyNameEn)}</small><small>${factory.map(escape).join(" · ")}</small></div></header>
<h1>${escape(report.title)}</h1>
<div class="meta">${report.meta.map(([label, value]) => `<span>${escape(label)}: <b>${escape(value)}</b></span>`).join("")}</div>
<table><colgroup>${report.columns.map(c => `<col style="width:${c.width}">`).join("")}</colgroup>
<thead><tr>${report.columns.map((c, i) => cell(c.label, i, "th")).join("")}</tr></thead>
<tbody>${report.rows.map(row => `<tr>${row.map((value, i) => cell(value, i)).join("")}</tr>`).join("")}</tbody></table>
<div class="totals">${report.totals.map(([label, value]) => `<span>${escape(label)}: ${escape(value)}</span>`).join("")}</div>
</body></html>`);
    popup.document.close();
    await popup.document.querySelector("img")?.decode().catch(() => {});
    popup.focus();
    popup.print();
  } catch (error) {
    popup.close();
    throw error;
  }
}
