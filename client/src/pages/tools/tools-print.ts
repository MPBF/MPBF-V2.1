import i18n from "../../i18n";

type Branding = { companyNameAr: string; companyNameEn: string; logoSrc: string };
let cachedBranding: Branding | null = null;

export async function loadFactoryBranding(): Promise<Branding> {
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

export function escHtml(value: unknown): string {
  return String(value ?? "—")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nowFormatted(isEn: boolean) {
  return new Intl.DateTimeFormat(isEn ? "en-GB" : "ar-SA-u-nu-latn", {
    dateStyle: "medium",
    timeStyle: "short",
    calendar: "gregory",
    timeZone: "Asia/Riyadh",
  }).format(new Date());
}

export async function printToolReport(params: {
  title: string;
  subtitle?: string;
  metrics?: { label: string; value: string; highlight?: boolean }[];
  sections?: { heading: string; rows: [string, string][] }[];
  table?: { headers: string[]; rows: string[][] };
  swatches?: { hex: string; label: string; detail: string }[];
  notes?: string;
}) {
  const branding = await loadFactoryBranding();
  const isEn = i18n.language === "en";
  const dir = isEn ? "ltr" : "rtl";
  const win = window.open("", "_blank", "width=960,height=780");
  if (!win) return;

  const logoHtml = branding.logoSrc ? `<img src="${escHtml(branding.logoSrc)}" alt="Logo" class="logo" />` : "";
  const metricsHtml = params.metrics?.length
    ? `<div class="metrics">${params.metrics
        .map(
          (m) =>
            `<div class="metric ${m.highlight ? "hl" : ""}"><span>${escHtml(m.label)}</span><strong>${escHtml(m.value)}</strong></div>`,
        )
        .join("")}</div>`
    : "";

  const swatchesHtml = params.swatches?.length
    ? `<div class="swatches">${params.swatches
        .map(
          (s) =>
            `<div class="swatch"><span class="dot" style="background:${escHtml(s.hex)}"></span><div><strong>${escHtml(s.label)}</strong><small>${escHtml(s.detail)}</small></div></div>`,
        )
        .join("")}</div>`
    : "";

  const sectionsHtml = params.sections?.length
    ? params.sections
        .map(
          (sec) =>
            `<h3>${escHtml(sec.heading)}</h3><table><tbody>${sec.rows
              .map(([k, v]) => `<tr><th style="width:38%">${escHtml(k)}</th><td>${escHtml(v)}</td></tr>`)
              .join("")}</tbody></table>`,
        )
        .join("")
    : "";

  const tableHtml = params.table
    ? `<table><thead><tr>${params.table.headers.map((h) => `<th>${escHtml(h)}</th>`).join("")}</tr></thead><tbody>${params.table.rows
        .map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`
    : "";

  const notesHtml = params.notes
    ? `<div class="notes"><strong>${isEn ? "Notes" : "ملاحظات"}:</strong> ${escHtml(params.notes)}</div>`
    : "";

  const html = `<!doctype html>
<html lang="${isEn ? "en" : "ar"}" dir="${dir}">
<head>
<meta charset="utf-8" />
<title>${escHtml(params.title)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: "IBM Plex Sans Arabic", "Segoe UI", Tahoma, sans-serif; color: #1d2f2d; margin: 0; font-size: 11px; line-height: 1.5; }
  .head { display: flex; justify-content: space-between; align-items: center; gap: 14px; border-bottom: 2px solid #28594d; padding-bottom: 10px; margin-bottom: 14px; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .logo { height: 46px; width: auto; max-width: 120px; object-fit: contain; }
  .brand h1 { margin: 0; font-size: 15px; color: #1d3b34; }
  .brand small { display: block; font-size: 10px; color: #5c706b; }
  .meta { text-align: end; font-size: 10px; color: #5c706b; }
  .meta strong { display: block; font-size: 13.5px; color: #1d3b34; margin-bottom: 2px; }
  .metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; }
  .metric { border: 1px solid #cddbd4; background: #f5f9f6; padding: 8px 10px; border-bottom: 3px solid #568573; }
  .metric.hl { background: #e8f3ec; border-bottom-color: #1f5c4a; }
  .metric span { display: block; font-size: 9.5px; color: #546e66; }
  .metric strong { display: block; font-size: 14px; color: #16332c; margin-top: 2px; }
  .swatches { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; }
  .swatch { display: flex; align-items: center; gap: 8px; border: 1px solid #cddbd4; padding: 7px 9px; }
  .swatch .dot { width: 26px; height: 26px; border: 1px solid #999; flex: none; border-radius: 4px; }
  .swatch strong { display: block; font-size: 11px; }
  .swatch small { display: block; font-size: 9.5px; color: #5c706b; }
  h3 { font-size: 12px; color: #1d3b34; margin: 12px 0 6px; border-inline-start: 3px solid #568573; padding-inline-start: 8px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; table-layout: fixed; }
  th, td { border: 1px solid #cddbd4; padding: 6px 8px; text-align: start; word-wrap: break-word; overflow-wrap: anywhere; }
  th { background: #eaf2ed; color: #203b39; font-weight: 700; font-size: 10px; }
  tr:nth-child(even) td { background: #fafcfa; }
  .notes { margin-top: 10px; padding: 8px 10px; border: 1px dashed #9cb7a8; background: #f7faf8; }
  .foot { margin-top: 14px; font-size: 9.5px; color: #6c7f7a; display: flex; justify-content: space-between; border-top: 1px solid #d5e2dc; padding-top: 6px; }
</style>
</head>
<body>
  <header class="head">
    <div class="brand">${logoHtml}<div><h1>${escHtml(branding.companyNameAr)}</h1><small>${escHtml(branding.companyNameEn)}</small></div></div>
    <div class="meta"><strong>${escHtml(params.title)}</strong>${params.subtitle ? `<div>${escHtml(params.subtitle)}</div>` : ""}<div>${nowFormatted(isEn)}</div></div>
  </header>
  ${metricsHtml}
  ${swatchesHtml}
  ${sectionsHtml}
  ${tableHtml}
  ${notesHtml}
  <footer class="foot"><span>${escHtml(branding.companyNameAr)} — ${escHtml(branding.companyNameEn)}</span><span>${isEn ? "Admin Production Tools" : "أدوات الإنتاج الإدارية"}</span></footer>
  <script>window.onload = () => { window.focus(); window.print(); };</script>
</body>
</html>`;

  win.document.open();
  win.document.write(html);
  win.document.close();
}

export type LabelPreset = "zebra_4x6" | "thermal_100x50" | "thermal_50x30" | "a4_3x8" | "a4_2x5";

export async function printBarcodeLabels(params: {
  preset: LabelPreset;
  includeBranding: boolean;
  labels: {
    code: string;
    title?: string;
    subtitle?: string;
    meta?: string;
    svgOrImgHtml: string;
  }[];
}) {
  const branding = await loadFactoryBranding();
  const isEn = i18n.language === "en";
  const dir = isEn ? "ltr" : "rtl";
  const win = window.open("", "_blank", "width=960,height=780");
  if (!win) return;

  const pageCss: Record<LabelPreset, string> = {
    zebra_4x6: `@page { size: 4in 6in portrait; margin: 4mm; } .grid { display: block; } .label { width: 100%; min-height: 5.5in; page-break-after: always; display: flex; flex-direction: column; justify-content: space-between; padding: 10px; border: 1px solid #222; }`,
    thermal_100x50: `@page { size: 100mm 50mm; margin: 2mm; } .grid { display: block; } .label { width: 96mm; height: 46mm; page-break-after: always; display: flex; flex-direction: column; justify-content: center; align-items: center; padding: 4px; }`,
    thermal_50x30: `@page { size: 50mm 30mm; margin: 1.5mm; } .grid { display: block; } .label { width: 47mm; height: 27mm; page-break-after: always; display: flex; flex-direction: column; justify-content: center; align-items: center; padding: 2px; font-size: 9px; }`,
    a4_3x8: `@page { size: A4 portrait; margin: 8mm; } .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5mm; } .label { border: 1px dashed #b9c9c0; padding: 6px; min-height: 32mm; display: flex; flex-direction: column; justify-content: center; align-items: center; break-inside: avoid; }`,
    a4_2x5: `@page { size: A4 portrait; margin: 10mm; } .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6mm; } .label { border: 1px solid #b9c9c0; padding: 10px; min-height: 50mm; display: flex; flex-direction: column; justify-content: space-between; align-items: center; break-inside: avoid; }`,
  };

  const brandBlock = params.includeBranding
    ? `<div class="lbl-brand">${branding.logoSrc ? `<img src="${escHtml(branding.logoSrc)}" class="lbl-logo" alt="Logo" />` : ""}<span>${escHtml(branding.companyNameAr)}</span></div>`
    : "";

  const html = `<!doctype html>
<html lang="${isEn ? "en" : "ar"}" dir="${dir}">
<head>
<meta charset="utf-8" />
<title>${isEn ? "Barcode Labels" : "طباعة ملصقات الباركود"}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "IBM Plex Sans Arabic", "Segoe UI", Tahoma, sans-serif; color: #111; margin: 0; font-size: 11px; text-align: center; }
  ${pageCss[params.preset]}
  .lbl-brand { display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 10px; font-weight: 700; color: #1d3b34; margin-bottom: 4px; }
  .lbl-logo { height: 20px; width: auto; object-fit: contain; }
  .lbl-title { font-weight: 800; font-size: 12px; margin: 2px 0; }
  .lbl-sub { font-size: 10px; color: #444; }
  .lbl-code { margin: 4px 0; max-width: 100%; display: flex; justify-content: center; }
  .lbl-code svg, .lbl-code img { max-width: 100%; height: auto; }
  .lbl-meta { font-size: 10px; color: #333; margin-top: 3px; }
</style>
</head>
<body>
  <div class="grid">
    ${params.labels
      .map(
        (l) => `<article class="label">
          ${brandBlock}
          ${l.title ? `<div class="lbl-title">${escHtml(l.title)}</div>` : ""}
          ${l.subtitle ? `<div class="lbl-sub">${escHtml(l.subtitle)}</div>` : ""}
          <div class="lbl-code">${l.svgOrImgHtml}</div>
          ${l.meta ? `<div class="lbl-meta">${escHtml(l.meta)}</div>` : ""}
        </article>`,
      )
      .join("")}
  </div>
  <script>window.onload = () => { window.focus(); window.print(); };</script>
</body>
</html>`;

  win.document.open();
  win.document.write(html);
  win.document.close();
}
