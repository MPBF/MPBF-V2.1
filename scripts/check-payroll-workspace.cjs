// Real payroll components + real parser/calculator, synthetic HTTP data only.
require("tsx/cjs");
const { build } = require("esbuild");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const WebSocket = require("ws");
const { randomUUID } = require("node:crypto");
const { payrollTotals, payrollChanges, validateEntries, monthDays } = require("../server/payroll-engine.ts");
const { createPayrollTemplate, createSavedPayrollWorkbook, parsePayrollWorkbook } = require("../server/payroll-excel.ts");
const ExcelJS = require("exceljs");

(async () => {
  const temp = await fs.mkdtemp("/tmp/payroll-workspace-");
  const output = path.resolve("generated-artifacts/payroll-workspace");
  await fs.mkdir(output, { recursive: true });
  const people = [1, 2, 3].map(id => ({ id, nameAr: `موظف تجريبي ${id}`, nameEn: `Synthetic employee ${id}`, username: `fixture${id}` }));
  const profiles = Object.fromEntries([1, 2].map(userId => [userId, { userId, salary: "3000.00", food: "400.00", other: "200.00", revision: 1, updatedAt: "2026-11-01T00:00:00Z" }]));
  const entry = (userId, overtimeHours = 0, absenceDays = 0) => ({ userId, salary: "3000.00", food: "400.00", other: "200.00",
    calculationVersion: 2, days: [], monthlySummary: { overtimeHours, absenceDays } });
  const months = new Map(), previews = new Map(), errors = [], requests = [], exported = [];
  const state = month => {
    if (!months.has(month)) months.set(month, { month, revision: 0, status: "draft", entries: [], reviews: [] });
    return months.get(month);
  };
  const payload = month => structuredClone({ ...state(month), canReopen: true, employees: people, salaryDefaults: profiles,
    totals: payrollTotals(state(month).entries, month) });
  let server, chrome, ws, session, serial = 0, checks = 0;
  let allowDialog = false, lostCommit = false, failNext = null, holdNext = null;
  const held = [], commitIds = [], pending = new Map();
  const json = (res, body, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  const bytes = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks); };
  const respond = async (res, action, body, status = 200) => {
    if (holdNext === action) {
      holdNext = null;
      await new Promise(release => held.push({ release, action }));
    }
    json(res, body, status);
  };
  const check = (title, actual, expected = true) => { assert.deepEqual(actual, expected, title); checks++; console.log("PASS", title); };
  try {
    await build({
      stdin: { contents: `
        import React from 'react';import{createRoot}from'react-dom/client';
        import Payroll from'./client/src/pages/MonthlyPayroll';import i18n from'./client/src/i18n';
        const root=createRoot(document.getElementById('root'));let key=0;
        window.mount=async(lang='ar',manage=true)=>{await i18n.changeLanguage(lang);document.documentElement.lang=lang;document.documentElement.dir=lang==='ar'?'rtl':'ltr';root.render(<Payroll key={++key} canManage={manage}/>);};
        window.language=async lang=>{await i18n.changeLanguage(lang);document.documentElement.lang=lang;document.documentElement.dir=lang==='ar'?'rtl':'ltr';};
        window.downloads=[];const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){window.downloads.push(this.download);if(!this.download)click.call(this);};
        await window.mount();window.ready=true;`,
        resolveDir: process.cwd(), loader: "tsx" },
      bundle: true, platform: "browser", format: "esm", jsx: "automatic",
      outfile: path.join(temp, "check.js"), logLevel: "silent",
    });
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://fixture.invalid");
      try {
        if (!url.pathname.startsWith("/api/")) {
          const file = ["/check.js", "/check.css"].includes(url.pathname) ? temp + url.pathname : null;
          if (file) { res.setHeader("Content-Type", file.endsWith("css") ? "text/css" : "text/javascript"); return res.end(await fs.readFile(file)); }
          return res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/check.css"><style>body{margin:0;padding:12px;font-family:sans-serif}#root{min-width:0}</style></head><body><div id="root"></div><script type="module" src="/check.js"></script></body></html>');
        }
        requests.push(`${req.method} ${url.pathname}`);
        const match = /^\/api\/hr\/payroll\/(\d{4}-\d{2})(\/.*)?$/.exec(url.pathname);
        assert.ok(match, `Unexpected request ${url.pathname}`);
        const month = match[1], action = match[2] || "", current = state(month);
        if (failNext?.action === action) { const failure = failNext; failNext = null; return respond(res, action, { message: failure.message }, failure.status); }
        if (!action) return respond(res, action, payload(month));
        const reviewExport = /^\/reviews\/(\d+)\/excel$/.exec(action);
        if (action === "/excel" || reviewExport) {
          exported.push(action);
          const language = req.headers["accept-language"] === "ar" ? "ar" : "en";
          const review = reviewExport ? current.reviews.find(item => item.revision === Number(reviewExport[1])) : null;
          if (reviewExport && !review) return json(res, { message: "Saved revision not found." }, 404);
          const saved = review ? { ...review, month, employees: people, status: review.action === "approve" ? "approved" : "draft" } : payload(month);
          const buffer = await createSavedPayrollWorkbook(saved, language, {
            nameAr: "مصنع الاختبار", nameEn: "Test Factory",
            logo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGpsAAAAASUVORK5CYII=",
          });
          res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="payroll-saved-${month}-r${saved.revision}-${language}.xlsx"` });
          return res.end(buffer);
        }
        if (action === "/template") {
          const buffer = await createPayrollTemplate(month, people, current.entries, profiles);
          if (holdNext === action) { holdNext = null; await new Promise(release => held.push({ action, release })); }
          res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }); return res.end(buffer);
        }
        if (action === "/report" || action.startsWith("/payslips/")) {
          exported.push(action);
          return json(res, { message: "Synthetic export endpoint reached; document tests run separately." }, 403);
        }
        if (action === "/import-preview" || action === "/preview") {
          let next;
          if (action === "/preview") {
            const body = JSON.parse(String(await bytes(req)));
            assert.equal(body.revision, current.revision);
            if (body.kind === "attendance") {
              assert.equal(body.replaceManual, true);
              next = [1, 2].map(userId => ({
                ...entry(userId), monthlySummary: undefined,
                days: monthDays(month).map((date, index) => ({
                  date, status: userId === 2 && index === 0 ? "pending" : index < 2 ? "worked" : index === 2 ? "absent" : "rest",
                  minutes: userId === 2 && index === 0 ? null : index === 0 ? 600 : index === 1 ? 420 : 0,
                  source: "attendance", scheduled: index < 3, note: "Synthetic verified attendance",
                })),
              }));
            } else {
              assert.equal(body.kind, "manual");
              next = validateEntries(month, body.entries, new Set(people.map(p => p.id)));
            }
          } else {
            const data = await bytes(req), boundary = req.headers["content-type"].match(/boundary=(.*)$/)[1];
            const parts = data.toString("latin1").split("--" + boundary);
            const file = parts.find(p => p.includes('name="file"'));
            const base = parts.find(p => p.includes('name="revision"'));
            assert.equal(Number(base.split("\r\n\r\n")[1].trim()), current.revision);
            const raw = file.slice(file.indexOf("\r\n\r\n") + 4, -2);
            try { next = await parsePayrollWorkbook(Buffer.from(raw, "latin1"), month, new Set(people.map(p => p.id)), current.entries, profiles); }
            catch (error) { return json(res, { message: error.message }, 400); }
          }
          const preview = { id: randomUUID(), month, revision: current.revision, entries: next, totals: payrollTotals(next, month),
            changes: payrollChanges(current.entries, next), expiresAt: new Date(Date.now() + 900000).toISOString() };
          previews.set(preview.id, structuredClone(preview));
          return respond(res, action, preview);
        }
        if (action === "/commit") {
          const { previewId } = JSON.parse(String(await bytes(req))), preview = previews.get(previewId);
          commitIds.push(previewId); assert.ok(preview); assert.equal(preview.month, month);
          if (!preview.committed) {
            assert.equal(preview.revision, current.revision);
            current.entries = preview.entries; current.revision++; preview.committed = true;
            current.reviews.push({ id: current.revision, month, revision: current.revision, action: "save", actorId: 999,
              reason: "", createdAt: new Date().toISOString(), entries: structuredClone(current.entries), totals: payrollTotals(current.entries, month) });
          }
          if (lostCommit) { lostCommit = false; return json(res, { message: "Synthetic lost reply; retry same preview." }, 503); }
          return respond(res, action, payload(month));
        }
        if (action === "/approve" || action === "/reopen") {
          const body = JSON.parse(String(await bytes(req)));
          assert.equal(body.revision, current.revision);
          if (action === "/reopen") assert.ok(body.reason.trim());
          current.status = action === "/approve" ? "approved" : "draft"; current.revision++;
          return respond(res, action, payload(month));
        }
        throw Error(`Unexpected action ${action}`);
      } catch (error) { errors.push(error.stack); if (!res.headersSent) json(res, { message: error.message }, 500); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    chrome = spawn(execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
      ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${temp}/profile`, "about:blank"],
      { stdio: ["ignore", "ignore", "pipe"] });
    const address = await new Promise((resolve, reject) => {
      let text = ""; const timer = setTimeout(() => reject(Error("Chromium startup timeout")), 20000);
      chrome.stderr.on("data", data => { text += data; const match = text.match(/DevTools listening on (ws:\/\/\S+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    });
    ws = new WebSocket(address); await new Promise(resolve => ws.once("open", resolve));
    const send = (method, params = {}, target = session) => new Promise((resolve, reject) => {
      const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout ${method}`)); }, 15000);
      pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject });
      ws.send(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }));
    });
    ws.on("message", raw => {
      const message = JSON.parse(raw);
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      if (message.method === "Page.javascriptDialogOpening") void send("Page.handleJavaScriptDialog", { accept: allowDialog });
      if (!message.id) return;
      const handler = pending.get(message.id); if (!handler) return; pending.delete(message.id);
      message.error ? handler.reject(Error(message.error.message)) : handler.resolve(message.result);
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" }, null);
    session = (await send("Target.attachToTarget", { targetId, flatten: true }, null)).sessionId;
    await send("Page.enable"); await send("Runtime.enable");
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 180; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 40)); }
      throw Error(`Timeout ${expression}; errors ${JSON.stringify(errors)}; requests ${requests.slice(-5)}`);
    };
    const waitForHeld = async () => {
      for (let i = 0; i < 600; i++) {
        if (held.length) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw Error(`No delayed response was captured: ${JSON.stringify(errors)}`);
    };
    const tid = name => `[data-testid="payroll-${name}"]`;
    const click = async selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const value = async (selector, value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const text = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent`);
    const button = async title => evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(title)}).click()`);
    const key = async key => { await send("Input.dispatchKeyEvent", { type: "keyDown", key }); await send("Input.dispatchKeyEvent", { type: "keyUp", key }); };
    const screenshot = async name => {
      const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
      await fs.writeFile(path.join(output, name + ".jpg"), Buffer.from(shot.data, "base64"));
    };
    const mount = async (lang = "ar", manage = true) => {
      await evaluate(`window.mount(${JSON.stringify(lang)},${manage})`);
      await wait("!!document.querySelector('.mp-month')&&!document.querySelector('.mp-skeleton')&&document.querySelectorAll('.mp-table th').length>=7");
    };
    const add = async (id, hours, absence) => {
      await click(tid("add-employee-opener")); await value(tid("employee-search"), String(id));
      await wait("!!document.querySelector('.mp-roster-results [role=option]')");
      await click(".mp-roster-results [role=option]");
      await value(tid("add-overtime"), hours === null ? "" : String(hours));
      await value(tid("add-absence"), absence === null ? "" : String(absence));
      await click(tid("add-employee-submit"));
    };
    const upload = async buffer => {
      await evaluate(`(()=>{const file=new File([Uint8Array.from(atob(${JSON.stringify(buffer.toString("base64"))}),c=>c.charCodeAt(0))],'summary.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});const t=new DataTransfer();t.items.add(file);const e=document.querySelector(${JSON.stringify(tid("import-file"))});e.files=t.files;e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await click(tid("import-preview"));
    };
    await send("Page.navigate", { url: origin });
    await wait("window.ready&&!!document.querySelector('.mp-table')&&!document.querySelector('.mp-skeleton')");
    const month = await evaluate("document.querySelector('.mp-month').value");
    check("starts with empty month, not the entire user roster", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 0);
    check("empty month provides ten functional input rows", await evaluate("document.querySelectorAll('.mp-entry-row').length"), 10);
    check("standalone employee add form is removed", await evaluate("!document.querySelector('.mp-add-grid')&&[...document.querySelectorAll('[data-testid^=payroll-employee-search]')].every(input=>!!input.closest('.mp-table'))"));
    check("Excel export disabled on an unsaved month", await evaluate(`document.querySelector(${JSON.stringify(tid("export-excel"))}).disabled`));
    check("exact requested seven headings", await evaluate("[...document.querySelectorAll('.mp-table thead th')].map(e=>e.textContent.trim())"),
      ["م", "المستخدم", "أيام حضور", "س. إضافي", "أيام غياب", "قيمة إضافي", "صافي الراتب"]);
    const secondSearch = ".mp-entry-row:nth-child(2) input[role=combobox]";
    await value(secondSearch, "2");
    await evaluate(`document.querySelector(${JSON.stringify(secondSearch)}).focus()`);
    await wait("!!document.querySelector('.mp-roster-results [role=option]')");
    await key("ArrowDown"); await key("Enter");
    check("keyboard selection focuses row overtime", await evaluate("document.activeElement===document.querySelectorAll('.mp-entry-row')[1].cells[3].querySelector('input')"));
    await value(".mp-entry-row:nth-child(2) td:nth-child(4) input", "7");
    await value(".mp-entry-row:nth-child(2) td:nth-child(5) input", "2");
    await key("Tab");
    check("leaving employee selection closes dropdown", await evaluate("!document.querySelector('.mp-roster-results')"));
    await add(3, 0, 0);
    check("missing salary gives clear error instead of a zero-pay row", !!(await text(".mp-alert.error")));
    check("missing salary does not add employee", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 0);
    await add(1, null, null);
    check("blank overtime and absence are not silently zero", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 0);
    await value(tid("add-overtime"), "10.25"); await value(tid("add-absence"), "1.5"); await click(tid("add-employee-submit"));
    await wait("document.querySelectorAll('.mp-payroll-row').length===1");
    check("adding one row preserves another row's employee and values", await evaluate(`{
      const row=[...document.querySelectorAll('.mp-entry-row')].find(row=>row.querySelector('[role=combobox]').value.includes('ID 2'));
      !!row&&row.cells[3].querySelector('input').value==='7'&&row.cells[4].querySelector('input').value==='2';
    }`));
    check("one employee still shows ten total rows", await evaluate("document.querySelectorAll('.mp-table tbody tr').length"), 10);
    check("individual entry has attendance28.5 and immediate cents", await evaluate("[...document.querySelector('.mp-table tbody tr').cells].map(e=>e.textContent).slice(2)"),
      ["28.5", "", "", "192.19", "3,612.19"]);
    check("instant edits have not saved", state(month).revision, 0);
    await value(tid("row-overtime-1"), "");
    check("blank invalid hides financial amounts", await evaluate("document.querySelector('.mp-table tbody tr').cells[6].textContent"), "—");
    check("blank is labeled invalid", await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).getAttribute('aria-invalid')`), "true");
    await click(tid("save-preview"));
    check("blank save has no preview", await evaluate("!!document.querySelector('.mp-preview')"), false);
    await value(tid("row-overtime-1"), "10"); await value(tid("row-absence-1"), "2");
    check("inline edit instantly changes final amount", await evaluate("document.querySelector('.mp-table tbody tr').cells[6].textContent"), "3,547.5");
    check("Excel export disabled for a local draft", await evaluate(`document.querySelector(${JSON.stringify(tid("export-excel"))}).disabled`));
    await evaluate("window.language('en')");
    check("language switch preserves inline totals", await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).value`), "10");
    check("language switch changes headers", await text(".mp-table thead th"), "No.");
    const oldMonth = month === "2026-10" ? "2026-09" : "2026-10";
    await value(".mp-month", oldMonth);
    check("declined navigation retains current month", await evaluate("document.querySelector('.mp-month').value"), month);
    await click(tid("save-preview")); await wait("!!document.querySelector('.mp-preview')");
    check("server preview agrees with immediate money", await evaluate("document.querySelector('.mp-table tbody tr').cells[6].textContent"), "3,547.5");
    check("preview does not commit", state(month).revision, 0);
    check("Excel export disabled for an uncommitted preview", await evaluate(`document.querySelector(${JSON.stringify(tid("export-excel"))}).disabled`));
    lostCommit = true;
    await click(tid("commit-preview")); await wait("!!document.querySelector('.mp-alert.error')&&!document.querySelector('[data-testid=payroll-commit-preview]').disabled");
    check("lost reply keeps retryable preview", await evaluate("!!document.querySelector('.mp-preview')"));
    check("lost reply committed once", state(month).revision, 1);
    await click(tid("commit-preview")); await wait("!!document.querySelector('.mp-alert.success')&&!document.querySelector('.mp-preview')");
    check("same confirmation id retried", commitIds[0], commitIds[1]);
    check("retry does not duplicate save", state(month).revision, 1);
    check("unsubmitted row is excluded from saved entries", state(month).entries.map(e => e.userId), [1]);
    check("manual save preserves unsubmitted row draft", await evaluate("document.querySelector('.mp-entry-row [role=combobox]').value.includes('ID 2')"));
    await value(tid("employee-search"), "");
    await add(2, 0, 0); await click(tid("save-preview")); await wait("!!document.querySelector('.mp-preview')");
    await click(tid("commit-preview")); await wait("!!document.querySelector('.mp-alert.success')&&!document.querySelector('.mp-preview')");
    check("individual second employee added with explicit zeros", state(month).entries.map(e => e.userId), [1, 2]);
    await click(tid("add-employee-opener"));
    check("roster excludes duplicates", await evaluate("[...document.querySelectorAll('.mp-roster-results [role=option]')].every(e=>!e.textContent.includes('ID 1')&&!e.textContent.includes('ID 2'))"));
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await createPayrollTemplate(month, people, state(month).entries, profiles));
    // Explicitly clear tail rows: ExcelJS spliceRows at the last row can be a no-op.
    book.getWorksheet("Payroll").getRow(3).values = [];
    book.getWorksheet("Payroll").getRow(4).values = [];
    book.getWorksheet("Payroll").getCell("B2").value = 0; book.getWorksheet("Payroll").getCell("C2").value = 0;
    await upload(Buffer.from(await book.xlsx.writeBuffer())); await wait("!!document.querySelector('.mp-preview')");
    check("replacement preview contains only file employee", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 1);
    check("replacement preview still provides at least ten rows", await evaluate("document.querySelectorAll('.mp-table tbody tr').length>=10"));
    check("replacement preview names the removed employee", (await text(".mp-import-diff")).includes("Synthetic employee 2"));
    check("replacement preview exposes removed count", (await text(".mp-import-counts")).includes("Removed: 1"));
    check("preview still leaves saved two-employee roster", state(month).entries.length, 2);
    await click(tid("cancel-preview"));
    check("cancelling import restores saved roster", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 2);
    await value(tid("row-overtime-1"), "15");
    allowDialog = true;
    await upload(Buffer.from(await book.xlsx.writeBuffer())); await wait("!!document.querySelector('.mp-preview')");
    check("replacement preview overrides hidden draft rather than displaying stale15", await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).value`), "0");
    await click(tid("cancel-preview"));
    check("cancel preserves original inline draft", await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).value`), "15");
    await upload(Buffer.from(await book.xlsx.writeBuffer())); await wait("!!document.querySelector('.mp-preview')");
    failNext = { action: "/commit", status: 401, message: "Synthetic session expired" };
    await click(tid("commit-preview")); await wait("!!document.querySelector('.mp-alert.error')&&!document.querySelector('[data-testid=payroll-commit-preview]').disabled");
    check("expired session retains the confirmation", await evaluate("!!document.querySelector('.mp-preview')"));
    await click(tid("commit-preview")); await wait("!document.querySelector('.mp-preview')&&!!document.querySelector('.mp-alert.success')");
    check("committed replacement has only included employee", state(month).entries.map(e => e.userId), [1]);
    check("explicit zero yields full gross salary", state(month).entries[0].monthlySummary, { overtimeHours: 0, absenceDays: 0 });
    book.getWorksheet("Payroll").getCell("B2").value = "";
    book.getWorksheet("Payroll").getCell("C2").value = "";
    await upload(Buffer.from(await book.xlsx.writeBuffer())); await wait("!!document.querySelector('.mp-alert.error')&&!document.querySelector('[data-testid=payroll-import-preview]').disabled");
    check("empty file cannot clear the saved month", state(month).entries.length, 1);
    check("empty file has no confirmation preview", await evaluate("!!document.querySelector('.mp-preview')"), false);
    await value(tid("row-overtime-1"), "1");
    failNext = { action: "/preview", status: 401, message: "Synthetic sign-in required" };
    await click(tid("save-preview")); await wait("!!document.querySelector('.mp-alert.error')&&!document.querySelector('[data-testid=payroll-save-preview]').disabled");
    check("401 preview error preserves inline edit", await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).value`), "1");
    await value(".mp-month", oldMonth); await wait(`document.querySelector('.mp-month').value==='${oldMonth}'&&!document.querySelector('.mp-skeleton')`);
    check("switching months clears transient draft and roster", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 0);
    const back = async () => { await value(".mp-month", month); await wait(`document.querySelector('.mp-month').value==='${month}'&&!document.querySelector('.mp-skeleton')&&document.querySelectorAll('.mp-payroll-row').length===1`); };
    await back();
    holdNext = "/preview";
    await value(tid("row-overtime-1"), "2"); await click(tid("save-preview"));
    await waitForHeld();
    await value(".mp-month", oldMonth); await wait("!document.querySelector('.mp-skeleton')");
    held.shift().release();
    // The later template request is a response barrier after the stale preview was released.
    await back();
    check("late previous-month preview never takes over restored month", await evaluate("!!document.querySelector('.mp-preview')"), false);
    check("late preview does not save discarded edits", state(month).entries[0].monthlySummary.overtimeHours, 0);
    holdNext = "/template";
    await button("Download template");
    await waitForHeld();
    const downloadsBefore = await evaluate("window.downloads.length");
    await value(".mp-month", oldMonth); await wait("!document.querySelector('.mp-skeleton')");
    held.shift().release(); await back();
    check("late old-month template does not download into another month", await evaluate("window.downloads.length"), downloadsBefore);
    for (const language of ["ar", "en"]) {
      await evaluate(`window.language('${language}')`);
      for (const width of [390, 768, 1440]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 });
        await evaluate("window.scrollTo(0,0)");
        await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
        check(`${language}/${width} has no page overflow`, await evaluate(`document.documentElement.scrollWidth<=document.documentElement.clientWidth+1&&document.documentElement.clientWidth<=${width}`));
        check(`${language}/${width} keeps all seven real cells`, await evaluate("document.querySelector('.mp-table tbody tr').cells.length"), 7);
        check(`${language}/${width} uses compact user and money columns`, await evaluate(`(()=>{
          const cells=document.querySelector('.mp-table thead tr').cells;
          return cells[1].getBoundingClientRect().width<=191&&cells[5].getBoundingClientRect().width<=107&&cells[6].getBoundingClientRect().width<=117;
        })()`));
        if (width >= 768) check(`${language}/${width} table fits available page width`, await evaluate("document.querySelector('.mp-table-scroll').scrollWidth<=document.querySelector('.mp-table-scroll').clientWidth+1"));
        check(`${language}/${width} named inline inputs`, await evaluate("[...document.querySelectorAll('.mp-inline-input')].every(e=>e.getAttribute('aria-label').length>8)"));
        check(`${language}/${width} reserves summary space for the table`, await evaluate("!document.querySelector('.mp-total-strip,.mp-scroll-hint')&&document.querySelector('.mp-table-scroll').firstElementChild.matches('.mp-table')"));
        check(`${language}/${width} shows ten rows with seven aligned cells`, await evaluate("[...document.querySelectorAll('.mp-table tbody tr')].length>=10&&[...document.querySelectorAll('.mp-table tbody tr')].every(row=>row.cells.length===7)"));
        check(`${language}/${width} omits repeated new-user label`, await evaluate("!document.querySelector('.mp-entry-label')"));
        check(`${language}/${width} keeps normal row heights compact`, await evaluate("[...document.querySelectorAll('.mp-table tbody tr')].every(row=>row.getBoundingClientRect().height<=58)"));
        check(`${language}/${width} aligns employee action alongside identity`, await evaluate(`{
          const identity=document.querySelector('.mp-employee-identity').getBoundingClientRect(), action=document.querySelector('.mp-row-controls').getBoundingClientRect();
          Math.abs((identity.top+identity.height/2)-(action.top+action.height/2))<2&&(action.right<=identity.left||action.left>=identity.right);
        }`));
        await evaluate(`document.querySelector('.mp-entry-row:last-child input[role=combobox]').focus()`);
        await wait("!!document.querySelector('.mp-roster-results')");
        check(`${language}/${width} employee choices remain visible at table end`, await evaluate(`{
          const popup=document.querySelector('.mp-roster-results').getBoundingClientRect();
          popup.left>=0&&popup.right<=innerWidth+1&&popup.top>=0&&popup.bottom<=innerHeight+1;
        }`));
        await key("Escape");
        await evaluate("document.activeElement.blur();document.querySelector('.mp-table-scroll').scrollTop=0;window.scrollTo(0,0)");
        await screenshot(`unified-${language}-${width}`);
        // Populate only the rendered table to exercise its height and sticky header;
        // never add fixture employees or write payroll records for layout checks.
        await evaluate(`{
          const body=document.querySelector('.mp-table tbody'), row=body.firstElementChild;
          for(let i=0;i<30;i++){const copy=row.cloneNode(true);copy.dataset.layoutProbe='true';body.append(copy);}
        }`);
        check(`${language}/${width} expands records to 85 percent of viewport height`, await evaluate(`{
          const scroll=document.querySelector('.mp-table-scroll');
          Math.abs(scroll.getBoundingClientRect().height-innerHeight*.85)<2&&scroll.scrollHeight>scroll.clientHeight;
        }`));
        await evaluate("document.querySelector('.mp-table-scroll').scrollTop=200");
        check(`${language}/${width} keeps column headers fixed while scrolling`, await evaluate(`{
          const scroll=document.querySelector('.mp-table-scroll'), header=scroll.querySelector('thead th');
          Math.abs(header.getBoundingClientRect().top-scroll.getBoundingClientRect().top)<2;
        }`));
        await screenshot(`${language}-${width}`);
        await evaluate("document.querySelectorAll('[data-layout-probe]').forEach(row=>row.remove());document.querySelector('.mp-table-scroll').scrollTop=0");
      }
    }
    await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).focus()`);
    await key("Tab");
    check("keyboard moves from overtime to absence", await evaluate(`document.activeElement===document.querySelector(${JSON.stringify(tid("row-absence-1"))})`));
    check("keyboard focus indicator is visible", await evaluate("getComputedStyle(document.activeElement).outlineStyle!=='none'"));
    await evaluate("document.querySelector('.mp-table tbody button[aria-haspopup=menu]').focus()");
    await key("ArrowDown"); await wait("!!document.querySelector('[role=menu]')");
    check("keyboard menu exposes payslip export", (await text("[role=menu]")).includes("Print payslip"));
    await key("Escape"); await wait("!document.querySelector('[role=menu]')");
    check("Escape restores focus to employee actions", await evaluate("document.activeElement.getAttribute('aria-haspopup')"), "menu");
    // A legacy colleague stays a historical daily entry until explicit summary inputs.
    const legacy = { userId: 2, salary: "3000.00", food: "400.00", other: "200.00",
      days: monthDays(month).map((date, i) => ({ date, status: i ? "rest" : "absent", minutes: 0, source: "attendance", note: "" })) };
    state(month).entries.push(legacy);
    await mount("en");
    check("legacy daily entry keeps original basic-only money", await evaluate("document.querySelectorAll('.mp-table tbody tr')[1].cells[6].textContent"), "3,500");
    check("legacy row does not invent monthly quantities", await evaluate(`document.querySelector(${JSON.stringify(tid("row-absence-2"))}).value`), "");
    await value(tid("row-overtime-2"), "0"); await value(tid("row-absence-2"), "1");
    check("explicit legacy conversion uses all allowance deduction", await evaluate("document.querySelectorAll('.mp-table tbody tr')[1].cells[6].textContent"), "3,480");
    await mount("en", false);
    check("read-only role cannot edit inline payroll", await evaluate("[...document.querySelectorAll('.mp-inline-input')].every(e=>e.disabled)"));
    check("read-only role cannot import or add", await evaluate(`document.querySelector(${JSON.stringify(tid("import-opener"))}).disabled&&document.querySelector(${JSON.stringify(tid("add-employee-opener"))}).disabled`));
    for (const language of ["ar", "en"]) {
      await evaluate(`window.language(${JSON.stringify(language)})`);
      const count = await evaluate("window.downloads.length");
      await click(tid("export-excel"));
      await wait(`window.downloads.length===${count + 1}&&!document.querySelector(${JSON.stringify(tid("export-excel"))}).disabled`);
      check(`view-only saved Excel download in ${language}`, await evaluate("window.downloads.at(-1)"),
        `payroll-saved-${month}-r${state(month).revision}-${language}.xlsx`);
    }
    // Historical downloads must remain independent of the current month, draft and salary suggestions.
    const historical = structuredClone(state(month).reviews[0]);
    check("history has a revision older than current", historical.revision < state(month).revision);
    for (const language of ["ar", "en"]) {
      await mount(language, false);
      await click(".mp-history > summary");
      await click(".mp-history .mp-change > summary");
      const selector = tid(`review-excel-${historical.revision}`);
      // Open the selected revision rather than assuming newest-first order.
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).closest('details').open=true`);
      check(`historical Excel label in ${language}`, await evaluate(`document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-label')`),
        `${language === "ar" ? "تنزيل Excel للمراجعة" : "Download Excel for revision"} ${historical.revision}`);
      const count = await evaluate("window.downloads.length");
      await click(selector);
      await wait(`window.downloads.length===${count + 1}&&!document.querySelector(${JSON.stringify(selector)}).disabled`);
      check(`view-only historical download targets selected revision in ${language}`, exported.at(-1), `/reviews/${historical.revision}/excel`);
      check(`historical filename identifies revision in ${language}`, await evaluate("window.downloads.at(-1)"),
        `payroll-saved-${month}-r${historical.revision}-${language}.xlsx`);
    }
    await mount("en", true);
    await value(".mp-inline-input", "11.25");
    const historySelector = tid(`review-excel-${historical.revision}`);
    check("unsaved changes do not block historical saved data", await evaluate(`!document.querySelector(${JSON.stringify(historySelector)}).disabled`));
    const historicalCount = await evaluate("window.downloads.length");
    await click(historySelector);
    await wait(`window.downloads.length===${historicalCount + 1}`);
    check("historical download preserves local draft", await evaluate("document.querySelector('.mp-inline-input').value"), "11.25");
    check("historical download does not write payroll", state(month).reviews[0], historical);
    await mount("en", false);
    const exportsBefore = exported.length;
    failNext = { action: "/excel", status: 403, message: "Payroll permission was removed." };
    await click(tid("export-excel")); await wait("!!document.querySelector('.mp-alert.error')");
    check("Excel permission failure is visible", await text(".mp-alert.error"), "Payroll permission was removed.");
    check("failed export creates no file", exported.length, exportsBefore);
    await mount("en", true);
    await button("Approve and lock payroll"); await wait("document.querySelector('.mp-status-tag').textContent.includes('Approved')");
    check("approved month blocks inline edits", await evaluate("[...document.querySelectorAll('.mp-inline-input')].every(e=>e.disabled)"));
    check("approved month blocks attendance replacement and clearing", await evaluate(`document.querySelector(${JSON.stringify(tid("attendance-import"))}).disabled&&document.querySelector(${JSON.stringify(tid("clear"))}).disabled`));
    check("approved month disables import", await evaluate(`document.querySelector(${JSON.stringify(tid("import-opener"))}).disabled`));
    check("approved month still allows saved Excel", await evaluate(`!document.querySelector(${JSON.stringify(tid("export-excel"))}).disabled`));
    for (let id = 4; id <= 12; id++) {
      people.push({ id, nameAr: `موظف تجريبي ${id}`, nameEn: `Synthetic employee ${id}`, username: `fixture${id}` });
      profiles[id] = { ...profiles[1], userId: id };
    }
    state(month).status = "draft";
    state(month).entries = [1, 2, 4, 5, 6, 7, 8, 9, 10, 11].map(id => entry(id));
    await mount("en", true);
    check("ten populated employees retain a ready blank eleventh row", await evaluate("document.querySelectorAll('.mp-payroll-row').length===10&&document.querySelectorAll('.mp-entry-row').length===1"));
    await add(12, 3, 1);
    check("table grows beyond ten employees and retains another input row", await evaluate("document.querySelectorAll('.mp-payroll-row').length===11&&document.querySelectorAll('.mp-entry-row').length===1"));
    // Requested attendance -> editable monthly draft -> explicit save, never attendance writes.
    await mount("en", true);
    check("only three main action buttons", await evaluate("[...document.querySelectorAll('.mp-toolbar-actions button')].map(b=>b.textContent.trim())"),
      ["Import attendance records", "Clear", "Save"]);
    const beforeAttendance = structuredClone(payload(month));
    allowDialog = false;
    await click(tid("attendance-import"));
    check("declined attendance replacement retains saved roster", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 10);
    allowDialog = true;
    await click(tid("attendance-import"));
    await wait("!!document.querySelector('.mp-alert.success')&&!document.querySelector('[data-testid=payroll-attendance-import]').disabled");
    check("attendance import stages only source employees", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 2);
    check("attendance import is not a commit preview", await evaluate("!document.querySelector('.mp-preview')"));
    check("daily overtime is summed after eight hours", await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).value`), "2");
    check("absence includes full day and shortfall hours", await evaluate(`document.querySelector(${JSON.stringify(tid("row-absence-1"))}).value`), "1.13");
    check("import leaves both monthly fields editable", await evaluate(`!document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).disabled&&!document.querySelector(${JSON.stringify(tid("row-absence-1"))}).disabled`));
    check("pending source days are identified without invented totals", await evaluate(`document.querySelector('.mp-payroll-row:nth-child(2)').textContent.includes('Days to review')&&document.querySelector(${JSON.stringify(tid("row-absence-2"))}).value===''`));
    check("import has not written saved payroll", payload(month), beforeAttendance);
    await value(tid("row-overtime-1"), "3");
    await value(tid("row-overtime-2"), "0");
    await value(tid("row-absence-2"), "2");
    await click(tid("save-preview")); await wait("!!document.querySelector('.mp-preview')");
    check("saving attendance draft includes manual adjustments", await evaluate(`document.querySelector(${JSON.stringify(tid("row-overtime-1"))}).value`), "3");
    await click(tid("commit-preview")); await wait("!document.querySelector('.mp-preview')&&!!document.querySelector('.mp-alert.success')");
    check("confirmed attendance draft persists manual adjustments", state(month).entries[0].monthlySummary, { overtimeHours: 3, absenceDays: 1.13 });
    await evaluate("document.querySelector('.mp-row-menu-trigger').focus()");
    await key("Enter"); await wait("!!document.querySelector('[data-testid=payroll-remove-employee]')");
    allowDialog = false;
    await click(tid("remove-employee")); await wait("!document.querySelector('[role=menu]')");
    check("declined row removal preserves employee", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 2);
    await evaluate("document.querySelector('.mp-row-menu-trigger').focus()"); await key("Enter");
    await wait("!!document.querySelector('[data-testid=payroll-remove-employee]')");
    allowDialog = true; await click(tid("remove-employee"));
    await wait("document.querySelectorAll('.mp-payroll-row').length===1");
    check("remove affects draft only", state(month).entries.length, 2);
    check("row removal retains at least ten total rows", await evaluate("document.querySelectorAll('.mp-table tbody tr').length>=10"));
    await click(tid("save-preview")); await wait("!!document.querySelector('.mp-preview')");
    await click(tid("commit-preview")); await wait("!document.querySelector('.mp-preview')");
    check("confirmed row removal persists only remaining employee", state(month).entries.map(e=>e.userId), [2]);
    allowDialog = false; await click(tid("clear"));
    check("declined clear retains the table", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 1);
    allowDialog = true; await click(tid("clear"));
    check("clear leaves ten usable empty input rows", await evaluate("document.querySelectorAll('.mp-payroll-row').length===0&&document.querySelectorAll('.mp-entry-row').length===10"));
    check("clearing does not immediately change saved payroll", state(month).entries.map(e=>e.userId), [2]);
    await click(tid("save-preview")); await wait("!!document.querySelector('.mp-preview')");
    await click(tid("cancel-preview"));
    check("cancel empty preview retains empty draft", await evaluate("document.querySelectorAll('.mp-payroll-row').length"), 0);
    await click(tid("save-preview")); await wait("!!document.querySelector('.mp-preview')");
    await click(tid("commit-preview")); await wait("!document.querySelector('.mp-preview')");
    check("confirmed clearing saves an empty roster", state(month).entries, []);
    check("clearing and removal preserve accounts and salary profiles", people.length === 12 && !!profiles[1] && !!profiles[2]);
    await mount("ar", false);
    check("view-only attendance, clear and save are disabled", await evaluate("[...document.querySelectorAll('.mp-toolbar-actions button')].every(b=>b.disabled)"));
    check("original attendance module was never called", requests.every(r => r.includes("/payroll/")));
    check("no browser or fixture errors", errors, []);
    console.log(`PASS ${checks} payroll-workspace checks`);
  } finally {
    for (const item of held) item.release();
    ws?.close(); chrome?.kill("SIGKILL"); server?.closeAllConnections(); server?.close();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
