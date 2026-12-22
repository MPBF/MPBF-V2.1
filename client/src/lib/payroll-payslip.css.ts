export const payrollPayslipCss = String.raw`
@font-face { font-family: Payroll; src: url("/fonts/payroll/DejaVuSans.ttf") format("truetype"); font-weight: 400; font-display: block; }
@font-face { font-family: Payroll; src: url("/fonts/payroll/DejaVuSans-Bold.ttf") format("truetype"); font-weight: 600 900; font-display: block; }
@page { size: A4 portrait; margin: 10mm; }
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
  font-family: Payroll, Tahoma, Arial, sans-serif; font-size: 10px; line-height: 1.4;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
body[dir="rtl"] { direction: rtl; text-align: right; }
body[dir="ltr"] { direction: ltr; text-align: left; }
.payslip-document { width: 190mm; margin: 0 auto; }
.payslip-page {
  position: relative; display: flex; flex-direction: column; width: 190mm; height: 277mm;
  margin: 0 auto; padding: 0 0 10mm; break-after: page; page-break-after: always;
}
.payslip-page:last-child { break-after: auto; page-break-after: auto; }
.payroll-header, .payroll-heading, .payroll-meta, .payslip-employee { flex-shrink: 0; }
.payroll-header {
  display: grid; grid-template-columns: 22mm minmax(0, 1fr); align-items: center; column-gap: 5mm;
  min-height: 26mm; padding: 0 0 3mm; border-bottom: 1.2px solid var(--report-accent);
}
.payroll-logo { display: block; width: 20mm; height: 20mm; object-fit: contain; }
.payroll-factory {
  min-width: 0; text-align: center; overflow-wrap: anywhere; line-height: 1.3;
}
.payroll-factory strong, .payroll-factory span {
  display: block; max-width: 100%; overflow-wrap: anywhere;
}
.payroll-factory strong { font-size: 14px; font-weight: 700; }
.payroll-factory span {
  margin-top: 1mm; color: var(--report-muted); font-size: 10px; font-weight: 600; letter-spacing: .035em;
}
.payroll-heading { padding-top: 3mm; text-align: center; overflow-wrap: anywhere; }
.payroll-heading h1 { margin: 0; color: var(--report-accent); font-size: 19px; line-height: 1.25; }
.payroll-month {
  display: inline-block; margin-top: 1mm; color: var(--report-muted); font-size: 10px; font-weight: 600;
}
.payroll-meta {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 1.5mm 5mm;
  min-height: 9mm; padding: 1.5mm 0; color: var(--report-muted); font-size: 9px;
}
.payroll-meta > * { min-width: 0; overflow-wrap: anywhere; }
.payroll-status { color: var(--report-accent); font-weight: 700; }
.payroll-warning {
  flex-shrink: 0; margin: 0 0 2.5mm; padding: 1.8mm 2.5mm;
  border-inline-start: 2px solid var(--report-warning); background: var(--report-warning-tint);
  color: var(--report-warning); font-size: 9px; font-weight: 700; overflow-wrap: anywhere;
}
.payslip-employee {
  display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 2mm 5mm;
  margin: 0 0 3mm; padding: 2.5mm 3mm; border: .6px solid var(--report-rule);
  background: #f8faf8; overflow-wrap: anywhere;
}
.payslip-employee strong, .payslip-employee small { display: block; max-width: 100%; }
.payslip-employee strong { color: var(--report-ink); font-size: 12px; line-height: 1.35; }
.payslip-employee small { margin-top: .7mm; color: var(--report-muted); font-size: 8px; line-height: 1.35; }
.payslip-table {
  flex-shrink: 0; width: 100%; border-collapse: collapse; table-layout: fixed;
  color: var(--report-ink); font-size: 10px; line-height: 1.35;
}
.payslip-table th, .payslip-table td {
  width: 50%; padding: 2.2mm 2.5mm; border: .6px solid var(--report-rule);
  vertical-align: middle; overflow-wrap: anywhere; word-break: normal;
}
.payslip-table thead { display: table-header-group; }
.payslip-table th {
  padding-top: 2.5mm; padding-bottom: 2.5mm; border-color: var(--report-rule-strong);
  background: var(--report-tint); color: #304942; font-size: 9px; font-weight: 700; text-align: start;
}
.payslip-table td { text-align: start; }
.payslip-table td:nth-child(2) { text-align: end; font-variant-numeric: tabular-nums; }
.payslip-table tbody tr { break-inside: avoid; page-break-inside: avoid; }
.payslip-table tbody tr:nth-child(even) { background: #f8faf8; }
.payslip-table td strong, .payslip-table td small { display: block; max-width: 100%; overflow-wrap: anywhere; }
.payslip-table td strong { font-size: 11px; line-height: 1.3; }
.payslip-table td small { margin-top: .6mm; color: var(--report-muted); font-size: 8px; line-height: 1.25; }
.payslip-table tr.payslip-net th, .payslip-table tr.payslip-net td {
  border-color: var(--report-rule-strong); background: #e8efeb; color: var(--report-ink);
  font-weight: 700;
}
.payslip-table tr.payslip-net td { font-size: 12px; }
.payslip-note {
  flex-shrink: 0; margin: 4mm 0 0; padding: 2.5mm 3mm; border-inline-start: 2px solid var(--report-rule-strong);
  background: var(--report-tint); color: var(--report-muted); font-size: 8px; line-height: 1.5;
  overflow-wrap: anywhere;
}
.payroll-footer {
  position: absolute; inset-inline: 0; bottom: 0; display: flex; align-items: center; justify-content: space-between;
  gap: 5mm; padding-top: 1.5mm; border-top: .6px solid var(--report-rule); color: var(--report-muted); font-size: 8px;
}
.payroll-footer > * { min-width: 0; overflow-wrap: anywhere; }
bdi, .payroll-month, .payslip-table td:nth-child(2) { font-variant-numeric: tabular-nums; }
@media screen {
  body { background: #e8eeeb; }
  .payslip-page {
    margin: 10mm auto; background: var(--report-paper); box-shadow: 0 2mm 8mm rgb(38 58 55 / 12%);
  }
}
@media print {
  html, body { width: 190mm; min-height: 277mm; margin: 0; background: var(--report-paper); }
  .payslip-document, .payslip-page { width: 190mm; height: 277mm; margin: 0; }
  .payslip-page { box-shadow: none; }
  .payslip-table tr, .payroll-header, .payroll-meta, .payroll-warning, .payslip-employee,
  .payslip-note, .payroll-footer { break-inside: avoid; page-break-inside: avoid; }
}
`;
