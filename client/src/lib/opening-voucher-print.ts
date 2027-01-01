import type { OpeningBalance } from "../../../shared/stock-intake";
import type { ReportBranding } from "./report-branding";

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Official A4 opening-balance form: one page set per voucher, with signature boxes. */
export function openingVoucherHtml(vouchers: OpeningBalance[][], brand: ReportBranding, language: string) {
  const en = language === "en";
  const tr = (ar: string, english: string) => en ? english : ar;
  const pick = (ar: string | null, english: string | null) => (en ? english : ar || english) || "—";
  const kg = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  const signatures = [
    tr("أمين المستودع", "Warehouse keeper"), tr("مدير الإنتاج", "Production manager"),
    tr("المحاسب", "Accountant"), tr("المدير العام", "General manager"),
  ];
  const page = (lines: OpeningBalance[]) => {
    const head = lines[0];
    const live = lines.filter(line => !line.voided_at);
    const total = live.reduce((sum, line) => sum + Number(line.quantity_kg), 0);
    return `<section>
    <header><img src="${escape(brand.logoSrc)}" alt=""><div><b>${escape(brand.companyNameAr)}</b><b dir="ltr">${escape(brand.companyNameEn)}</b></div></header>
    <h1>${tr("سند رصيد افتتاحي للمنتجات التامة", "Finished-goods opening balance voucher")}${live.length ? "" : ` — ${tr("ملغى", "CANCELLED")}`}</h1>
    <div class="meta"><span>${tr("رقم السند", "Voucher number")}: <b dir="ltr">${escape(head.voucher_number)}</b></span>
      <span>${tr("التاريخ", "Date")}: <b dir="ltr">${escape(head.voucher_date)}</b></span>
      <span>${tr("مُدخل السند", "Entered by")}: <b>${escape(head.created_by_name || "—")}</b></span></div>
    <table><thead><tr><th style="width:6%">#</th><th style="width:27%">${tr("العميل", "Customer")}</th><th>${tr("المنتج", "Product")}</th><th style="width:16%">${tr("المقاس", "Size")}</th><th style="width:15%">${tr("الكمية (كجم)", "Quantity (kg)")}</th></tr></thead><tbody>
    ${[...lines].sort((a, b) => a.line_number - b.line_number).map(line => `<tr class="${line.voided_at ? "voided" : ""}"><td>${line.line_number}</td><td>${escape(pick(line.customer_name_ar, line.customer_name))}</td>
      <td>${escape([pick(line.item_name_ar, line.item_name), en ? line.color : line.color_ar || line.color].filter(Boolean).join(" · "))}</td>
      <td dir="ltr">${escape(line.size_caption || "—")}</td><td>${line.voided_at ? tr("ملغى", "Cancelled") : kg(Number(line.quantity_kg))}</td></tr>`).join("")}
    <tr class="total"><td colspan="4">${tr("الإجمالي", "Total")} (${live.length} ${tr("سطر", "lines")})</td><td>${kg(total)}</td></tr></tbody></table>
    <p class="notes"><b>${tr("ملاحظات", "Notes")}:</b> ${escape(head.notes || "—")}</p>
    <p class="statement">${tr("نقرّ بأن الكميات أعلاه جُردت فعليًا وهي موجودة في المستودع بتاريخ السند.", "We confirm the quantities above were physically counted and held in the warehouse on the voucher date.")}</p>
    <footer>${signatures.map(role => `<div><b>${role}</b><span>${tr("الاسم", "Name")}:</span><span>${tr("التوقيع", "Signature")}:</span><span>${tr("التاريخ", "Date")}:</span></div>`).join("")}</footer>
  </section>`;
  };
  return `<!doctype html><html lang="${en ? "en" : "ar"}" dir="${en ? "ltr" : "rtl"}"><head><meta charset="utf-8">
  <title>${escape(vouchers.map(lines => lines[0].voucher_number).join(", "))}</title><style>
  @page{size:A4;margin:12mm}*{box-sizing:border-box}body{margin:0;font:12px Tahoma,Arial,sans-serif;color:#111}
  section+section{break-before:page}header{display:flex;align-items:center;gap:14px;border-bottom:2px solid #174e4a;padding-bottom:8px}
  header img{height:62px;max-width:120px;object-fit:contain}header div{display:grid;gap:3px;font-size:16px}
  h1{text-align:center;font-size:18px;margin:12px 0}.meta{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px}
  table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #777;padding:6px;text-align:center;overflow-wrap:anywhere}
  th{background:#eef3f1}thead{display:table-header-group}tr{break-inside:avoid}.voided td{text-decoration:line-through;color:#777}.total td{font-weight:700;background:#f7f7f7}
  .notes{white-space:pre-wrap;overflow-wrap:anywhere}.statement{margin-top:14px}
  footer{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:22px;break-inside:avoid}
  footer div{display:grid;gap:18px;border:1px solid #777;padding:8px 8px 22px}footer b{text-align:center}
  </style></head><body>${vouchers.map(page).join("")}</body></html>`;
}
