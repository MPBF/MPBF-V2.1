/**
 * One measured A4 document per batch of statements. The preview, the printout and the PDF all come from
 * these same pages, and nothing leaves the browser.
 */
import i18n from "../../i18n";
import { api } from "../../lib/app-api";
import { loadReportBranding } from "../../lib/report-branding";

import { amount, balanceText, tx } from "./erp-shared";

export type Move = {
  id: number; date: string; type: string | null; voucher: string | null; description: string | null;
  opposite: string | null; debit: number; credit: number; balance: number;
};
export type Statement = {
  account: { account_key: number; name: string };
  customer: { id: string; name: string | null; name_ar: string | null } | null;
  opening: number; debit: number; credit: number; closing: number; rows: Move[];
  /** Set when only chosen movements are included, so period totals are not shown. */
  partial?: boolean;
};
export type StatementOptions = { from: string; to: string; userName: string };

export const MAX_ACCOUNTS = 50;
export const MAX_ROWS = 5000;

export const customerName = (s: Statement) =>
  (s.customer && (tx(s.customer.name_ar ?? "", s.customer.name ?? "") || s.customer.name_ar || s.customer.name)?.trim()) || s.account.name.trim();

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** Numbers keep their own direction inside the Arabic page; the credit mark is separate text. */
const number = (value: string) => `<span dir="ltr">${escape(value)}</span>`;
const balance = (value: number) => {
  const [digits, mark] = balanceText(value).split(" ");
  return mark ? `${number(digits)} <span>${escape(mark)}</span>` : number(digits);
};

const css = `
@font-face{font-family:Payroll;src:url("/fonts/payroll/DejaVuSans.ttf") format("truetype");font-weight:400;font-display:block}
@font-face{font-family:Payroll;src:url("/fonts/payroll/DejaVuSans-Bold.ttf") format("truetype");font-weight:600 900;font-display:block}
@page{size:A4 portrait;margin:10mm}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;font:10px/1.45 Payroll,sans-serif;color:rgb(24,45,40)}
.page{width:718px;height:1040px;position:relative;overflow:hidden;contain:layout}
.page+.page{break-before:page}
header{display:flex;align-items:center;gap:12px;padding-bottom:8px;border-bottom:3px solid rgb(31,94,74)}
header img{width:62px;height:62px;object-fit:contain}
header div{flex:1}header b{display:block;font-size:15px}header small{display:block;font-size:9px;color:rgb(85,100,95)}
.title{display:flex;justify-content:space-between;align-items:center;margin:8px 0;padding:6px 10px;background:rgb(31,94,74);color:rgb(255,255,255)}
.title h1{margin:0;font-size:15px}
.info{display:flex;justify-content:space-between;gap:12px;border:1px solid rgb(170,190,182);padding:7px 10px;margin-bottom:8px}
.info p{margin:0}.info .customer{font-size:14px;font-weight:700;color:rgb(192,22,28)}
.cards{display:flex;gap:6px;margin-bottom:8px}
.cards div{flex:1;border:1px solid rgb(170,190,182);padding:5px 8px;background:rgb(244,248,246)}
.cards small{display:block;font-size:9px;color:rgb(85,100,95)}.cards strong{font-size:12px}
table{width:100%;border-collapse:collapse;table-layout:fixed}
th,td{border:1px solid rgb(190,202,197);padding:3px 4px;text-align:start;vertical-align:top;overflow-wrap:anywhere}
th{background:rgb(230,239,235);font-weight:700}
tbody tr.alt td{background:rgb(248,250,249)}
tr.strong td{font-weight:700;background:rgb(237,243,240)}
.red{color:rgb(192,22,28);font-weight:700}
.signatures{display:flex;gap:14px;margin-top:14px}
.signatures div{flex:1;border:1px solid rgb(120,145,136);min-height:72px;padding:8px 10px}
.signatures small{display:block;color:rgb(85,100,95);margin-bottom:6px}.signatures strong{font-size:12px}
.line{margin-top:30px;border-bottom:1px solid rgb(120,145,136)}
footer{position:absolute;bottom:0;left:0;right:0;display:flex;justify-content:space-between;border-top:1px solid rgb(170,190,182);padding-top:4px;font-size:9px;color:rgb(85,100,95)}
`;

const columns: [string, string, string][] = [["التاريخ", "Date", "11%"], ["رقم السند", "Voucher", "9%"], ["النوع", "Type", "12%"],
  ["الحساب المقابل", "Opposite account", "23%"], ["مدين", "Debit", "13%"], ["دائن", "Credit", "13%"], ["الرصيد", "Balance", "19%"]];

export type PreparedStatements = { frame: HTMLIFrameElement; pages: HTMLElement[]; html: string; dispose: () => void };

export async function prepareStatements(statements: Statement[], options: StatementOptions): Promise<PreparedStatements> {
  const rows = statements.reduce((sum, s) => sum + s.rows.length, 0);
  if (rows > MAX_ROWS) throw new Error(tx(`الحركات ${rows} تتجاوز ${MAX_ROWS}؛ قلّل الفترة أو عدد العملاء.`, `${rows} movements exceed ${MAX_ROWS}; narrow the period or the selection.`));
  const language = i18n.language === "en" ? "en" : "ar";
  const [brand, profile] = await Promise.all([loadReportBranding(language),
    // Contact lines need settings access; the factory identity above them does not.
    api("/company-profile").catch(() => null)]);
  const contacts = [profile?.address, profile?.phone && `${tx("هاتف", "Phone")}: ${profile.phone}`, profile?.email,
    profile?.tax_number && `${tx("الرقم الضريبي", "Tax no.")}: ${profile.tax_number}`].filter(Boolean);
  const issued = new Intl.DateTimeFormat(language === "en" ? "en-GB" : "ar-SA-u-nu-latn",
    { calendar: "gregory", dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date());

  const frame = document.createElement("iframe");
  frame.title = tx("تجهيز كشف الحساب", "Preparing statement");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0";
  const loaded = new Promise<void>(resolve => { frame.onload = () => resolve(); });
  frame.srcdoc = `<!doctype html><html lang="${language}" dir="${language === "en" ? "ltr" : "rtl"}"><head><meta charset="utf-8"><title>${escape(tx("كشف حساب", "Account statement"))}</title><style>${css}</style></head><body></body></html>`;
  document.body.appendChild(frame);
  try {
    await loaded;
    const doc = frame.contentDocument!;
    await Promise.all([doc.fonts.load("10px Payroll", "أب"), doc.fonts.load("700 10px Payroll", "أب")]);
    const add = (parent: Element, tag: string, html: string, className = "") => {
      const node = doc.createElement(tag);
      node.className = className;
      node.innerHTML = html;
      parent.appendChild(node);
      return node;
    };
    const tooBig = () => new Error(tx("أحد الأسطر أكبر من الصفحة.", "A row does not fit on a page."));
    const pages: HTMLElement[] = [];

    for (const statement of statements) {
      const own: HTMLElement[] = [];
      let page!: HTMLElement, body: Element | null = null;
      const newPage = () => {
        page = add(doc.body, "section", "", "page");
        body = null;
        own.push(page);
        add(page, "header", `<img src="${brand.logoSrc}" alt=""><div><b>${escape(brand.companyNameAr)}</b><small>${escape(brand.companyNameEn)}</small><small>${contacts.map(escape).join(" · ")}</small></div>`);
        add(page, "footer", `<span>${escape(tx("تاريخ الإصدار", "Issued"))}: <bdi>${escape(issued)}</bdi></span><span>${escape(customerName(statement))}</span><span class="number"></span>`);
        add(page, "div", `<h1>${escape(tx("كشف حساب", "Account statement"))}</h1><span>${escape(tx("من", "From"))} <bdi>${escape(options.from || tx("بداية السجل", "Beginning"))}</bdi> ${escape(tx("إلى", "To"))} <bdi>${escape(options.to || tx("آخر حركة", "Latest"))}</bdi></span>`, "title");
      };
      const fits = (node: Element) => node.getBoundingClientRect().bottom + 6 <= page.querySelector("footer")!.getBoundingClientRect().top;
      const table = () => {
        const node = add(page, "table", `<colgroup>${columns.map(c => `<col style="width:${c[2]}">`).join("")}</colgroup><thead><tr>${columns.map(c => `<th>${escape(tx(c[0], c[1]))}</th>`).join("")}</tr></thead><tbody></tbody>`);
        body = node.querySelector("tbody")!;
      };
      let index = 0;
      const row = (html: string, className = "") => {
        if (!body) table();
        const node = add(body!, "tr", html, className || (index++ % 2 ? "alt" : ""));
        if (fits(node)) return;
        node.remove();
        newPage(); table();
        body!.appendChild(node);
        if (!fits(node)) throw tooBig();
      };

      newPage();
      add(page, "div", `<div><p>${escape(tx("اسم العميل", "Customer"))}</p><p class="customer">${escape(customerName(statement))}</p></div>
        <div><p>${escape(tx("حساب ERP", "ERP account"))}: <b>${escape(statement.account.name)}</b></p><p>${escape(tx("رقم الحساب", "Account no."))}: <b>${number(String(statement.account.account_key))}</b></p></div>`, "info");
      if (statement.partial) add(page, "p", escape(tx("حركات مختارة فقط — ليست كشفاً كاملاً للفترة.", "Selected movements only — not a full period statement.")), "red");
      else {
        add(page, "div", ([[tx("الرصيد الافتتاحي", "Opening balance"), balance(statement.opening), ""], [tx("إجمالي المدين", "Total debit"), number(amount(statement.debit)), ""],
          [tx("إجمالي الدائن", "Total credit"), number(amount(statement.credit)), ""], [tx("الرصيد الختامي", "Closing balance"), balance(statement.closing), "red"]])
          .map(([label, value, tone]) => `<div><small>${escape(label)}</small><strong class="${tone}">${value}</strong></div>`).join(""), "cards");
        row(`<td colspan="6">${escape(tx("الرصيد الافتتاحي", "Opening balance"))}</td><td class="red">${balance(statement.opening)}</td>`, "strong");
      }
      for (const [i, m] of statement.rows.entries()) {
        if (i % 200 === 199) await new Promise(resolve => setTimeout(resolve));
        row(`<td>${number(m.date)}</td><td>${escape(m.voucher ?? "—")}</td><td>${escape(m.type ?? "—")}</td><td>${escape(m.opposite ?? "—")}</td>
          <td>${number(amount(m.debit))}</td><td>${number(amount(m.credit))}</td><td class="red">${statement.partial ? "—" : balance(m.balance)}</td>`);
      }
      if (!statement.rows.length) row(`<td colspan="7">${escape(tx("لا توجد حركات في الفترة", "No movements in this period"))}</td>`);
      const debit = statement.partial ? statement.rows.reduce((s, m) => s + m.debit, 0) : statement.debit;
      const credit = statement.partial ? statement.rows.reduce((s, m) => s + m.credit, 0) : statement.credit;
      row(`<td colspan="4">${escape(statement.partial ? tx("مجموع المحدد", "Selected total") : tx("المجموع والرصيد الختامي", "Totals and closing balance"))}</td>
        <td>${number(amount(debit))}</td><td>${number(amount(credit))}</td><td class="red">${statement.partial ? "—" : balance(statement.closing)}</td>`, "strong");

      const signatures = add(page, "div", `<div><small>${escape(tx("اسم المستخدم", "User name"))}</small><strong>${escape(options.userName || "—")}</strong></div>
        <div><small>${escape(tx("التوقيع", "Signature"))}</small><div class="line"></div></div>`, "signatures");
      // .signatures>div carries the box; the signing line inside it must stay a plain rule.
      (signatures.querySelector(".line") as HTMLElement).style.cssText = "border-width:0 0 1px;min-height:0;padding:0;flex:none";
      if (!fits(signatures)) {
        signatures.remove();
        newPage();
        page.appendChild(signatures);
        if (!fits(signatures)) throw tooBig();
      }
      own.forEach((p, i) => { p.querySelector(".number")!.textContent = `${tx("صفحة", "Page")} ${i + 1} / ${own.length}`; });
      pages.push(...own);
    }
    // Data-URL logos still load asynchronously.
    await Promise.all(Array.from(doc.images).map(image => image.complete || new Promise(resolve => { image.onload = image.onerror = resolve; })));
    if (Array.from(doc.images).some(image => !image.complete || !image.naturalWidth))
      throw new Error(tx("تعذر تحميل شعار المصنع.", "The factory logo could not be loaded."));
    return { frame, pages, html: `<!doctype html>${doc.documentElement.outerHTML}`, dispose: () => frame.remove() };
  } catch (error) {
    frame.remove();
    throw error;
  }
}

export async function downloadStatements(prepared: PreparedStatements, filename: string) {
  const [{ jsPDF }, { loadPayrollPdfFonts, paintPayrollPdfPage }] = await Promise.all([import("jspdf"), import("../../lib/payroll-pdf")]);
  const fonts = await loadPayrollPdfFonts();
  const pdf = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4", compress: true });
  fonts.forEach(({ name, data }, index) => {
    pdf.addFileToVFS(name, data);
    pdf.addFont(name, "Payroll", index ? "bold" : "normal");
  });
  pdf.setProperties({ title: tx("كشف حساب", "Account statement") });
  for (const [index, page] of prepared.pages.entries()) {
    if (index) pdf.addPage();
    paintPayrollPdfPage(pdf, page);
    if (index % 5 === 4) await new Promise(resolve => setTimeout(resolve));
  }
  pdf.save(filename);
}
