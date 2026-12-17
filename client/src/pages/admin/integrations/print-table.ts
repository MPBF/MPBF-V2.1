import i18n from "../../../i18n";

type Branding = {
  companyNameAr: string;
  companyNameEn: string;
  logoSrc: string;
};

let cachedBranding: Branding | null = null;

async function fetchBranding(): Promise<Branding> {
  if (cachedBranding) return cachedBranding;
  try {
    const res = await fetch("/api/public-branding", { credentials: "same-origin" });
    if (res.ok) {
      const data = await res.json();
      cachedBranding = {
        companyNameAr: String(data.companyNameAr || "مصنع الأكياس البلاستيكية الحديثة"),
        companyNameEn: String(data.companyNameEn || "MPBF"),
        logoSrc: String(data.logoSrc || ""),
      };
      return cachedBranding;
    }
  } catch { /* fallback below */ }
  return { companyNameAr: "MPBF", companyNameEn: "MPBF", logoSrc: "" };
}

function escapeHtml(value: unknown): string {
  return String(value ?? "—")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function printA4FactoryTable(params: {
  title: string;
  subtitle?: string;
  headers: string[];
  rows: string[][];
}) {
  const branding = await fetchBranding();
  const isEn = i18n.language === "en";
  const dir = isEn ? "ltr" : "rtl";
  const printedAt = new Intl.DateTimeFormat(isEn ? "en-GB" : "ar-SA-u-nu-latn", {
    dateStyle: "medium",
    timeStyle: "short",
    calendar: "gregory",
    timeZone: "Asia/Riyadh",
  }).format(new Date());

  const win = window.open("", "_blank", "width=960,height=720");
  if (!win) return;

  const logoHtml = branding.logoSrc
    ? `<img src="${escapeHtml(branding.logoSrc)}" alt="Logo" class="brand-logo" />`
    : "";

  const html = `<!doctype html>
<html lang="${isEn ? "en" : "ar"}" dir="${dir}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(params.title)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: "IBM Plex Sans Arabic", "Segoe UI", Tahoma, sans-serif; color: #1d2f2d; margin: 0; font-size: 11px; }
  .print-head { display: flex; justify-content: space-between; align-items: center; gap: 14px; border-bottom: 2px solid #28594d; padding-bottom: 10px; margin-bottom: 14px; }
  .brand-wrap { display: flex; align-items: center; gap: 12px; }
  .brand-logo { height: 46px; width: auto; max-width: 120px; object-fit: contain; }
  .brand-names h1 { margin: 0; font-size: 15px; color: #1d3b34; }
  .brand-names small { display: block; font-size: 10px; color: #5c706b; }
  .doc-meta { text-align: end; font-size: 10px; color: #5c706b; }
  .doc-meta strong { display: block; font-size: 13px; color: #1d3b34; margin-bottom: 2px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #cddbd4; padding: 6px 7px; text-align: start; word-wrap: break-word; overflow-wrap: anywhere; vertical-align: top; }
  th { background: #eaf2ed; color: #203b39; font-weight: 700; font-size: 10px; }
  tr:nth-child(even) td { background: #fafcfa; }
  .print-foot { margin-top: 12px; font-size: 9.5px; color: #6c7f7a; display: flex; justify-content: space-between; border-top: 1px solid #d5e2dc; padding-top: 6px; }
</style>
</head>
<body>
  <header class="print-head">
    <div class="brand-wrap">
      ${logoHtml}
      <div class="brand-names">
        <h1>${escapeHtml(branding.companyNameAr)}</h1>
        <small>${escapeHtml(branding.companyNameEn)}</small>
      </div>
    </div>
    <div class="doc-meta">
      <strong>${escapeHtml(params.title)}</strong>
      ${params.subtitle ? `<div>${escapeHtml(params.subtitle)}</div>` : ""}
      <div>${isEn ? "Printed" : "تاريخ الطباعة"}: ${escapeHtml(printedAt)}</div>
    </div>
  </header>
  <table>
    <thead><tr>${params.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
    <tbody>
      ${params.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}
    </tbody>
  </table>
  <footer class="print-foot">
    <span>${escapeHtml(branding.companyNameAr)} — ${escapeHtml(branding.companyNameEn)}</span>
    <span>${isEn ? "Rows" : "عدد السجلات"}: ${params.rows.length}</span>
  </footer>
  <script>window.onload = () => { window.focus(); window.print(); };</script>
</body>
</html>`;

  win.document.open();
  win.document.write(html);
  win.document.close();
}
