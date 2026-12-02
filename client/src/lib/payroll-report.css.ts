export const payrollReportCss = String.raw`
@font-face { font-family: Payroll; src: url("/fonts/payroll/DejaVuSans.ttf") format("truetype"); font-weight: 400; font-display: block; }
@font-face { font-family: Payroll; src: url("/fonts/payroll/DejaVuSans-Bold.ttf") format("truetype"); font-weight: 600 900; font-display: block; }
@page { size: A4 landscape; margin: 10mm; }
:root {
  color-scheme: light;
  --report-ink: #263a37;
  --report-muted: #667773;
  --report-rule: #c5d2cd;
  --report-rule-strong: #82968f;
  --report-tint: #edf2ef;
  --report-paper: #fffefa;
  --report-accent: #345e50;
  --report-warning: #8a4a24;
  --report-warning-tint: #fbf1e6;
}
* { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; color: var(--report-ink); background: var(--report-paper);
  font-family: Payroll, Tahoma, Arial, sans-serif; font-size: 10px; line-height: 1.38;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
body[dir="rtl"] { direction: rtl; text-align: right; }
body[dir="ltr"] { direction: ltr; text-align: left; }
.payroll-document { width: 277mm; margin: 0 auto; }
.payroll-page {
  position: relative; display: flex; flex-direction: column; width: 277mm; height: 177mm;
  margin: 0 auto; padding: 0 0 9mm; break-after: page; page-break-after: always;
}
.payroll-page:last-child { break-after: auto; page-break-after: auto; }
.payroll-header, .payroll-heading, .payroll-meta { flex-shrink: 0; }
.payroll-header {
  display: grid; grid-template-columns: 23mm minmax(0, 1fr); align-items: center; column-gap: 5mm;
  min-height: 25mm; padding: 0 0 2.5mm; border-bottom: 1.2px solid var(--report-accent);
}
.payroll-logo { display: block; width: 21mm; height: 21mm; object-fit: contain; }
.payroll-factory { min-width: 0; text-align: center; overflow-wrap: anywhere; line-height: 1.3; }
.payroll-factory strong, .payroll-factory span {
  display: block; max-width: 100%; overflow-wrap: anywhere;
}
.payroll-factory strong { font-size: 14px; font-weight: 700; }
.payroll-factory span { margin-top: 1mm; color: var(--report-muted); font-size: 10px; font-weight: 600; letter-spacing: .035em; }
.payroll-heading { padding-top: 2.5mm; text-align: center; overflow-wrap: anywhere; }
.payroll-heading h1 { margin: 0; color: var(--report-accent); font-size: 18px; line-height: 1.22; }
.payroll-month { display: inline-block; margin-top: 1mm; color: var(--report-muted); font-size: 10px; font-weight: 600; }
.payroll-meta {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 1.5mm 5mm;
  min-height: 8mm; padding: 1.5mm 0; color: var(--report-muted); font-size: 9px;
}
.payroll-meta > * { min-width: 0; overflow-wrap: anywhere; }
.payroll-status { color: var(--report-accent); font-weight: 700; }
.payroll-formulas {
  flex-shrink: 0; margin: 0 0 2mm; padding: 1.4mm 2mm; border-inline-start: 2px solid var(--report-accent);
  background: #f0f5f1; color: var(--report-muted); font-size: 8px; line-height: 1.35;
}
.payroll-warning {
  flex-shrink: 0; margin: 0 0 2mm; padding: 1.6mm 2.5mm; border-inline-start: 2px solid var(--report-warning);
  background: var(--report-warning-tint); color: var(--report-warning); font-size: 9px; font-weight: 700;
  overflow-wrap: anywhere;
}
.payroll-table {
  flex-shrink: 0; width: 100%; border-collapse: collapse; table-layout: fixed;
  color: var(--report-ink); font-size: 9px; line-height: 1.28;
}
.payroll-table th, .payroll-table td {
  padding: 1.6mm 1.5mm; border: .6px solid var(--report-rule); vertical-align: middle;
  overflow-wrap: anywhere; word-break: normal;
}
.payroll-table thead { display: table-header-group; }
.payroll-table th {
  padding-top: 2mm; padding-bottom: 2mm; border-color: var(--report-rule-strong); background: var(--report-tint);
  color: #304942; font-size: 9px; font-weight: 700; text-align: center;
}
.payroll-table th:first-child, .payroll-table td:first-child { width: 24%; }
.payroll-table th:nth-child(2), .payroll-table td:nth-child(2),
.payroll-table th:nth-child(3), .payroll-table td:nth-child(3),
.payroll-table th:nth-child(4), .payroll-table td:nth-child(4),
.payroll-table th:nth-child(5), .payroll-table td:nth-child(5),
.payroll-table th:nth-child(6), .payroll-table td:nth-child(6),
.payroll-table th:nth-child(7), .payroll-table td:nth-child(7) { width: 12.66%; }
.payroll-table td { text-align: start; }
.payroll-table td:nth-child(n + 2) { text-align: center; font-variant-numeric: tabular-nums; }
.payroll-table tbody tr, .payroll-table tfoot tr { break-inside: avoid; page-break-inside: avoid; }
.payroll-table tbody tr:nth-child(even) { background: #f8faf8; }
.payroll-table td strong, .payroll-table td small { display: block; max-width: 100%; overflow-wrap: anywhere; }
.payroll-table td strong { font-size: 11px; line-height: 1.3; }
.payroll-table td small { margin-top: .6mm; color: var(--report-muted); font-size: 8px; line-height: 1.25; }
.payroll-table tfoot th, .payroll-table tfoot td {
  border-color: var(--report-rule-strong); background: #e8efeb; color: var(--report-ink); font-weight: 700;
}
.payroll-footer {
  position: absolute; inset-inline: 0; bottom: 0; display: flex; align-items: center; justify-content: space-between;
  gap: 5mm; padding-top: 1.5mm; border-top: .6px solid var(--report-rule); color: var(--report-muted); font-size: 8px;
}
.payroll-footer > * { min-width: 0; overflow-wrap: anywhere; }
.payroll-page-number { color: var(--report-ink); font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
bdi, .payroll-month, .payroll-table td:nth-child(n + 2) { font-variant-numeric: tabular-nums; }
@media screen {
  body { background: #e8eeeb; }
  .payroll-page { margin: 10mm auto; background: var(--report-paper); box-shadow: 0 2mm 8mm rgb(38 58 55 / 12%); }
}
@media print {
  html, body { width: 277mm; min-height: 177mm; margin: 0; background: var(--report-paper); }
  .payroll-document, .payroll-page { width: 277mm; height: 177mm; margin: 0; }
  .payroll-page { box-shadow: none; }
  .payroll-table tr, .payroll-header, .payroll-meta, .payroll-warning, .payroll-footer { break-inside: avoid; page-break-inside: avoid; }
}
`;
