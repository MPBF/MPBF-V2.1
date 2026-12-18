import { fetchBrandingSnapshot } from "./branding";

export type PlanningPrintColumn = {
  label: string;
  align?: "start" | "center" | "end";
  mono?: boolean;
};

export type PlanningPrintSummaryItem = {
  label: string;
  value: string;
};

export type PlanningPrintOptions = {
  title: string;
  subtitle?: string;
  columns: PlanningPrintColumn[];
  rows: string[][];
  summary?: PlanningPrintSummaryItem[];
  language: "ar" | "en";
  orientation?: "landscape" | "portrait";
};

function escapeHtml(value: string): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Opens a clean A4 print sheet branded with the active Factory Settings logo & name. */
export async function printPlanningTable(options: PlanningPrintOptions): Promise<void> {
  const { title, subtitle, columns, rows, summary = [], language, orientation = "landscape" } = options;
  const en = language === "en";
  const branding = await fetchBrandingSnapshot().catch(() => ({
    companyNameAr: "MPBF",
    companyNameEn: "PLASTIC MANUFACTURING",
    logoSrc: "",
    defaultLanguage: "ar" as const,
  }));

  const printedAt = new Intl.DateTimeFormat(en ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  }).format(new Date());

  const headerHtml = `
    <header class="rpt-head">
      <div class="rpt-brand">
        ${branding.logoSrc ? `<img class="rpt-logo" src="${escapeHtml(branding.logoSrc)}" alt="" />` : ""}
        <div class="rpt-brand-text">
          <strong class="rpt-company-ar">${escapeHtml(branding.companyNameAr)}</strong>
          ${branding.companyNameEn && branding.companyNameEn !== branding.companyNameAr
            ? `<span class="rpt-company-en" lang="en">${escapeHtml(branding.companyNameEn)}</span>`
            : ""}
        </div>
      </div>
      <div class="rpt-meta">
        <h1>${escapeHtml(title)}</h1>
        ${subtitle ? `<p class="rpt-sub">${escapeHtml(subtitle)}</p>` : ""}
        <small>${en ? "Printed" : "تاريخ الطباعة"}: ${escapeHtml(printedAt)} · ${en ? "Rows" : "الصفوف"}: ${rows.length}</small>
      </div>
    </header>
  `;

  const summaryHtml = summary.length
    ? `<section class="rpt-summary">${summary
        .map(item => `<div class="rpt-kpi"><span>${escapeHtml(item.label)}</span><strong>${escapeHtml(item.value)}</strong></div>`)
        .join("")}</section>`
    : "";

  const theadHtml = `<thead><tr>${columns
    .map(col => `<th style="text-align:${col.align ?? "start"}">${escapeHtml(col.label)}</th>`)
    .join("")}</tr></thead>`;

  const tbodyHtml = `<tbody>${
    rows.length
      ? rows
          .map(
            cells =>
              `<tr>${cells
                .map((cell, idx) => {
                  const col = columns[idx];
                  const cls = col?.mono ? ' class="mono"' : "";
                  return `<td${cls} style="text-align:${col?.align ?? "start"}">${escapeHtml(cell)}</td>`;
                })
                .join("")}</tr>`,
          )
          .join("")
      : `<tr><td colspan="${columns.length}" style="text-align:center;padding:18px;color:#64748b">${en ? "No records to print." : "لا توجد سجلات للطباعة."}</td></tr>`
  }</tbody>`;

  const html = `<!doctype html>
<html lang="${en ? "en" : "ar"}" dir="${en ? "ltr" : "rtl"}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: A4 ${orientation}; margin: 10mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: #0f172a;
      background: #ffffff;
      font-family: "IBM Plex Sans Arabic", "Segoe UI", Tahoma, sans-serif;
      font-size: 10.5px;
      line-height: 1.4;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .rpt-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding-bottom: 10px;
      margin-bottom: 10px;
      border-bottom: 2px solid #0f766e;
    }
    .rpt-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .rpt-logo { width: 46px; height: 46px; object-fit: contain; flex: none; }
    .rpt-brand-text { display: grid; gap: 2px; }
    .rpt-company-ar { font-size: 14px; font-weight: 800; color: #0f172a; }
    .rpt-company-en { font-size: 10px; font-weight: 600; color: #475569; letter-spacing: 0.4px; }
    .rpt-meta { text-align: end; }
    .rpt-meta h1 { margin: 0 0 2px; font-size: 15px; font-weight: 800; color: #0f766e; }
    .rpt-sub { margin: 0 0 3px; font-size: 10px; color: #475569; }
    .rpt-meta small { font-size: 9px; color: #64748b; }
    .rpt-summary {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
      gap: 6px;
      margin-bottom: 10px;
    }
    .rpt-kpi {
      padding: 6px 8px;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      background: #f8fafc;
      display: grid;
      gap: 2px;
    }
    .rpt-kpi span { font-size: 9px; color: #475569; }
    .rpt-kpi strong { font-size: 12px; font-weight: 800; color: #0f172a; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.8px;
    }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    th, td {
      padding: 5px 6px;
      border: 1px solid #cbd5e1;
      vertical-align: middle;
      overflow-wrap: anywhere;
    }
    th {
      background: #f1f5f9;
      color: #0f172a;
      font-weight: 800;
      font-size: 9.5px;
    }
    tbody tr:nth-child(even) td { background: #f8fafc; }
    .mono { font-family: "IBM Plex Mono", monospace; direction: ltr; unicode-bidi: embed; }
    .rpt-foot {
      margin-top: 10px;
      padding-top: 6px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      font-size: 8.5px;
      color: #64748b;
    }
  </style>
</head>
<body>
  ${headerHtml}
  ${summaryHtml}
  <table>${theadHtml}${tbodyHtml}</table>
  <footer class="rpt-foot">
    <span>${escapeHtml(branding.companyNameAr)}</span>
    <span>${escapeHtml(printedAt)}</span>
  </footer>
  <script>
    window.addEventListener("load", () => {
      setTimeout(() => { window.print(); }, 180);
    });
  </script>
</body>
</html>`;

  const popup = window.open("", "_blank", "width=1120,height=780");
  if (!popup) return;
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
}
