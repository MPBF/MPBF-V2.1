// Browser-only verification fixture. No application accounts, credentials or database.
require("tsx/cjs");
const { build } = require("esbuild");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { payrollTotals, payrollChanges } = require("../server/payroll-engine.ts");

(async () => {
  const output = await fs.mkdtemp("/tmp/payroll-saudi-ui-");
  const rules = { monthlyDays: 30, dailyBasicHours: 8, overtimeMultiplier: 1.5, configured: true };
  const employee = { id: 1, nameAr: "موظف الاختبار", nameEn: "Synthetic Employee", username: "synthetic" };
  const months = new Map(), previews = new Map();
  const current = month => {
    if (!months.has(month)) months.set(month, { month, revision: 1, status: "draft",
      employees: [employee], canApprove: true, canReopen: true, configIssues: [], ruleDefaults: rules,
      salaryDefaults: { "1": { userId: 1, salary: "3000.00", food: "400.00", other: "200.00", revision: 1, updatedAt: "2026-12-01T00:00:00Z" } },
      entries: [{ userId: 1, salary: "3000.00", food: "400.00", other: "200.00", calculationVersion: 3,
        ruleSnapshot: rules, days: [], monthlySummary: { overtimeHours: 10, absenceDays: 2 }, adjustments: [] }], reviews: [] });
    const saved = months.get(month);
    return { ...saved, totals: payrollTotals(saved.entries, month) };
  };
  await build({ stdin: { contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import Payroll from './client/src/pages/MonthlyPayroll';import i18n from './client/src/i18n';
    const params=new URLSearchParams(location.search), lang=params.get('lang')||'ar';
    await i18n.changeLanguage(lang);document.documentElement.dir=lang==='ar'?'rtl':'ltr';
    createRoot(document.getElementById('root')).render(<Payroll canManage={!params.has('readonly')}/>);
  `, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, platform: "browser", format: "esm", jsx: "automatic",
    outfile: path.join(output, "fixture.js"), logLevel: "silent" });
  const server = http.createServer(async (req, res) => {
    const json = (data, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    try {
      const url = new URL(req.url, "http://fixture.invalid");
      if (url.pathname === "/fixture.js" || url.pathname === "/fixture.css") {
        res.setHeader("Content-Type", url.pathname.endsWith("css") ? "text/css" : "text/javascript");
        return res.end(await fs.readFile(path.join(output, url.pathname)));
      }
      if (url.pathname.startsWith("/fonts/payroll/")) return res.end(await fs.readFile(path.join("client/public", url.pathname)));
      if (url.pathname === "/api/public-branding") return json({ companyNameAr: "مصنع الاختبار", companyNameEn: "Synthetic Factory",
        logoSrc: "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#345e50"/></svg>').toString("base64") });
      const match = /^\/api\/hr\/payroll\/(\d{4}-\d{2})(\/.*)?$/.exec(url.pathname);
      if (!match) return res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');
      const month = match[1], action = match[2] || "", saved = current(month);
      if (req.method === "GET") return json(saved);
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      if (action === "/commit") {
        const preview = previews.get(body.previewId);
        if (!preview || preview.revision !== saved.revision || saved.status === "approved") return json({ message: "Stale preview" }, 409);
        saved.entries = preview.entries; saved.revision++;
        saved.reviews.push({ revision: saved.revision, entries: preview.entries, totals: payrollTotals(preview.entries, month),
          actorId: 99, actorName: "Synthetic tester", action: "save", reason: null, createdAt: new Date().toISOString() });
        months.set(month, saved); return json(current(month));
      }
      if (body.revision !== saved.revision) return json({ message: "Payroll changed. Reload." }, 409);
      if (action === "/approve" || action === "/reopen") {
        if (action === "/approve" && saved.status === "approved") return json({ message: "Locked" }, 409);
        if (action === "/reopen" && !body.reason?.trim()) return json({ message: "Reason required" }, 400);
        saved.status = action === "/approve" ? "approved" : "draft"; saved.revision++;
        saved.reviews.push({ revision: saved.revision, entries: saved.entries, totals: saved.totals,
          actorId: 99, actorName: "Synthetic tester", action: action.slice(1), reason: body.reason ?? null, createdAt: new Date().toISOString() });
        months.set(month, saved); return json(current(month));
      }
      if (saved.status === "approved") return json({ message: "Locked" }, 409);
      let entries = structuredClone(saved.entries);
      if (action === "/adjustment-preview") {
        if (!(body.amount > 0) || !body.reason?.trim()) return json({ message: "Quantity and reason required" }, 400);
        entries.find(entry => entry.userId === body.userId).adjustments.push({ id: randomUUID(), type: body.type,
          amount: body.amount, unit: body.unit, reason: body.reason.trim(), actorId: 99, createdAt: new Date().toISOString() });
      } else if (action === "/preview" && body.kind !== "attendance") entries = body.entries;
      const preview = { id: randomUUID(), month, revision: saved.revision, entries,
        expiresAt: new Date(Date.now() + 20 * 60000).toISOString(),
        totals: payrollTotals(entries, month), changes: payrollChanges(saved.entries, entries), configIssues: [] };
      previews.set(preview.id, preview); return json(preview);
    } catch (error) { console.error(error); json({ message: "Fixture request failed." }, 500); }
  });
  server.listen(8081, "0.0.0.0", () => console.log("Synthetic payroll verification at port 8081"));
  const stop = () => { server.close(); void fs.rm(output, { recursive: true, force: true }).then(() => process.exit(0)); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
})().catch(error => { console.error(error); process.exit(1); });
