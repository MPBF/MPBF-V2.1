// Built, signed-in UI with synthetic API fixtures only; never contacts factory data.
require("tsx/cjs");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { randomUUID } = require("node:crypto");
const { monthDays, payrollTotals, payrollChanges, validateEntries, markManualChanges } = require("../server/payroll-engine.ts");
const { createPayrollTemplate, parsePayrollWorkbook } = require("../server/payroll-excel.ts");

(async () => {
  const root = path.resolve("dist/public");
  await fs.access(path.join(root, "index.html"));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "payroll-ui-"));
  let lang = "ar", permissions = ["manage_payroll"], revision = 0, entries = [], status = "draft", reviews = [];
  const employees = [{ id: 41, nameAr: "موظف تجريبي", nameEn: "Synthetic employee", username: "payroll-fixture" }];
  const salaryEmployees = [...employees, { id: 42, nameAr: "موظف ثان تجريبي", nameEn: "Second synthetic employee", username: "second-fixture" }];
  const salaryProfiles = new Map(), salaryRequests = [];
  let loseSalaryReply = false, salaryWrites = 0;
  const previews = new Map(), errors = [], requests = [];
  let loseResponse = false, allowDialog = false, dialogs = 0, commitCalls = 0;
  const current = month => ({ month, revision, status, reviews, canReopen: permissions.includes("reopen_payroll"),
    entries, employees: salaryEmployees, salaryDefaults: Object.fromEntries(salaryProfiles),
    totals: payrollTotals(entries, month) });
  const record = (month, action, reason = "") => reviews.push({ id: reviews.length + 1, revision, action, reason,
    actorId: 999, createdAt: new Date().toISOString(), entries: structuredClone(entries), totals: payrollTotals(entries, month) });
  const json = (res, value, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture.invalid");
    try {
      if (!url.pathname.startsWith("/api/")) {
        const file = /^\/(?:assets|fonts)\//.test(url.pathname) ? path.resolve(root, `.${url.pathname}`) : path.join(root, "index.html");
        assert.ok(file.startsWith(`${root}/`));
        const ext = path.extname(file);
        res.writeHead(200, { "Content-Type": ext === ".js" ? "text/javascript" : ext === ".css" ? "text/css" : ext === ".woff2" ? "font/woff2" : "text/html" });
        res.end(await fs.readFile(file)); return;
      }
      requests.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/api/me") return json(res, { user: { id: 999, username: "synthetic", preferred_language: lang, permissions } });
      if (url.pathname === "/api/me/language") {
        const body = JSON.parse(await bodyText(req)); lang = body.preferred_language || body.language || lang;
        return json(res, { preferred_language: lang });
      }
      if (url.pathname === "/api/public-branding") return json(res, { companyNameAr: "مصنع تجريبي", companyNameEn: "Synthetic factory", defaultLanguage: lang });
      if (url.pathname === "/api/notifications/internal/unread-count") return json(res, { count: 0 });
      if (process.argv.includes("--salary-navigation-only") && url.pathname === "/api/sections") return json(res, []);
      if (url.pathname === "/api/hr/salaries") return json(res, {
        employees: salaryEmployees.map(person => ({ ...person, active: true, profile: salaryProfiles.get(person.id) || null })),
      });
      const salaryId = /^\/api\/hr\/salaries\/(\d+)$/.exec(url.pathname);
      if (salaryId) {
        assert.equal(req.method, "PUT");
        assert.ok(permissions.includes("manage_payroll"));
        assert.equal(req.headers["content-type"], "application/json");
        const input = JSON.parse(await bodyText(req)), id = Number(salaryId[1]), old = salaryProfiles.get(id);
        salaryRequests.push(input);
        assert.ok(salaryEmployees.some(person => person.id === id));
        await new Promise(resolve => setTimeout(resolve, 300));
        if (old?.requestId === input.requestId) return json(res, { profile: old });
        if ((old?.revision || 0) !== input.revision) return json(res, { message: "Salary changed." }, 409);
        const profile = { userId: id, salary: Number(input.salary).toFixed(2), food: Number(input.food).toFixed(2),
          other: Number(input.other).toFixed(2), revision: input.revision + 1, requestId: input.requestId, updatedAt: new Date().toISOString() };
        salaryProfiles.set(id, profile); salaryWrites++;
        if (loseSalaryReply) { loseSalaryReply = false; return json(res, { message: "Synthetic response unavailable after save." }, 503); }
        return json(res, { profile });
      }
      const match = /^\/api\/hr\/payroll\/(\d{4}-\d{2})(\/.*)?$/.exec(url.pathname);
      if (!match) throw Error(`Unexpected API request: ${req.method} ${url.pathname}`);
      const month = match[1], action = match[2] || "";
      if (req.method === "GET" && !action) return json(res, current(month));
      if (action === "/template") {
        res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        return res.end(await createPayrollTemplate(month, salaryEmployees, entries, Object.fromEntries(salaryProfiles)));
      }
      if (action === "/import-preview") {
        const { buffer, base } = await multipart(req);
        assert.equal(Number(base), revision);
        const next = await parsePayrollWorkbook(buffer, month, new Set([41, 42]), entries, Object.fromEntries(salaryProfiles));
        const preview = { id: randomUUID(), month, revision, entries: next, totals: payrollTotals(next, month),
          changes: payrollChanges(entries, next), expiresAt: new Date(Date.now() + 900000).toISOString() };
        previews.set(preview.id, preview);
        return json(res, preview);
      }
      if (action === "/preview") {
        assert.equal(req.headers["content-type"], "application/json");
        const input = JSON.parse(await bodyText(req));
        assert.equal(input.revision, revision);
        let next;
        if (input.kind === "manual") {
          next = validateEntries(month, input.entries, new Set([41, 42])); markManualChanges(entries, next);
          next = next.map(entry => ({ ...entry, calculationVersion: 2 }));
        } else {
          next = [{ userId: 41, salary: "2400.00", food: "200.00", calculationVersion: 2, days: monthDays(month).map((date, i) => ({
            date, status: "worked", minutes: i === 0 ? 600 : i === 1 ? 360 : 480,
            source: "attendance", note: "Verified net attendance",
          })) }];
        }
        const preview = { id: randomUUID(), month, revision, entries: next, totals: payrollTotals(next, month),
          changes: payrollChanges(entries, next), expiresAt: new Date(Date.now() + 900000).toISOString() };
        previews.set(preview.id, preview);
        return json(res, preview);
      }
      if (action === "/commit") {
        commitCalls++;
        const { previewId } = JSON.parse(await bodyText(req)), preview = previews.get(previewId);
        assert.ok(preview);
        if (!preview.committed) { entries = preview.entries; revision++; preview.committed = true; record(month, "save"); }
        if (loseResponse) { loseResponse = false; return json(res, { message: "Synthetic unavailable response after a committed save." }, 503); }
        return json(res, current(month));
      }
      if (action === "/approve" || action === "/reopen") {
        const input = JSON.parse(await bodyText(req));
        assert.equal(input.revision, revision);
        if (action === "/approve") {
          assert.equal(status, "draft");
          assert.ok(Object.values(payrollTotals(entries, month)).every(total => total.ready));
          status = "approved"; revision++; record(month, "approve");
        } else {
          assert.ok(permissions.includes("reopen_payroll")); assert.ok(input.reason.trim());
          assert.equal(status, "approved");
          status = "draft"; revision++; record(month, "reopen", input.reason);
        }
        return json(res, current(month));
      }
      throw Error(`Unexpected payroll request: ${action}`);
    } catch (error) { errors.push(error.message); if (!res.headersSent) json(res, { message: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const chrome = spawn(process.env.CHROMIUM_PATH || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
    ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] });
  let ws, session, serial = 0, checks = 0;
  const pending = new Map();
  const send = (method, params = {}, browser = false) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout ${method}`)); }, 15000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    ws.send(JSON.stringify({ id, method, params, ...(!browser && session ? { sessionId: session } : {}) }));
  });
  const check = (text, actual, expected = true) => { assert.deepEqual(actual, expected, text); checks++; console.log(`PASS ${text}`); };
  try {
    const address = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(Error("Chromium startup timeout")), 20000);
      chrome.stderr.on("data", chunk => {
        output += chunk; const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      chrome.once("error", reject);
    });
    ws = new WebSocket(address);
    await new Promise(resolve => ws.once("open", resolve));
    ws.on("message", raw => {
      const event = JSON.parse(String(raw));
      if (event.id) {
        const handler = pending.get(event.id); if (!handler) return; pending.delete(event.id);
        if (event.error) handler.reject(Error(event.error.message)); else handler.resolve(event.result);
      } else if (event.method === "Runtime.exceptionThrown") errors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
      else if (event.method === "Page.javascriptDialogOpening") {
        dialogs++; void send("Page.handleJavaScriptDialog", { accept: allowDialog });
      }
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" }, true);
    session = (await send("Target.attachToTarget", { targetId, flatten: true }, true)).sessionId;
    await send("Page.enable"); await send("Runtime.enable");
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || expression);
      return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 120; i++) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Error(`Timeout ${expression}; ${JSON.stringify(errors)}; recent requests ${JSON.stringify(requests.slice(-8))}`);
    };
    const click = async selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
    const value = async (selector, input) => evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error("Missing input");Object.getOwnPropertyDescriptor(el.tagName==="SELECT"?HTMLSelectElement.prototype:HTMLInputElement.prototype,"value").set.call(el,${JSON.stringify(input)});el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));})()`);
    const button = async text => {
      if (text === "Review days" || text === "مراجعة الأيام") {
        await pointer(".mp-table tbody tr button[aria-haspopup=menu]");
        await wait("!!document.querySelector('[role=menu]')");
        return evaluate("document.querySelector('[role=menuitem]').click()");
      }
      return evaluate(`[...document.querySelectorAll('.monthly-payroll button')].find(b=>b.textContent.trim()===${JSON.stringify(text)})?.click()`);
    };
    const pointer = async selector => {
      const point = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
    };
    const open = async () => {
      await evaluate("window.__oldPayrollDocument=true");
      await send("Page.navigate", { url: `${origin}/hr` });
      await wait("!window.__oldPayrollDocument&&!!document.querySelector('.monthly-payroll .mp-month')&&!document.querySelector('.mp-skeleton')");
    };
    const snapshot = async name => {
      await fs.mkdir("generated-artifacts/payroll", { recursive: true });
      const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 75, captureBeyondViewport: false });
      await fs.writeFile(`generated-artifacts/payroll/${name}.jpg`, Buffer.from(shot.data, "base64"));
    };
    if (process.argv.includes("--payroll-spacing-only")) {
      entries = [{ userId: 41, salary: "3000.00", food: "400.00", other: "200.00",
        calculationVersion: 2, days: [], monthlySummary: { overtimeHours: 10, absenceDays: 2 } }];
      const baseline = process.argv.includes("--spacing-baseline");
      const metrics = [];
      for (const language of ["ar", "en"]) {
        lang = language;
        await open();
        for (const width of [390, 768, 1440]) {
          await send("Emulation.setDeviceMetricsOverride", { width, height: 930, deviceScaleFactor: 1, mobile: false });
          await evaluate("window.scrollTo(0,0)");
          check(`${language}/${width} payroll page stays within viewport`, await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
          check(`${language}/${width} preserves all seven columns`, await evaluate("document.querySelector('.mp-table tbody tr').cells.length"), 7);
          check(`${language}/${width} keeps named inputs and keyboard focus`, await evaluate(`(()=>{
            const input=document.querySelector('.mp-inline-input');input.focus();
            return !!input.getAttribute('aria-label')&&getComputedStyle(input).outlineStyle!=='none';
          })()`));
          const metric = await evaluate(`(()=>{
            const table=document.querySelector('.mp-table'), row=table.querySelector('tbody tr'),
              cell=row.querySelector('td'), hero=document.querySelector('.hr-page>.page-hero');
            return {tableTop:Math.round(table.getBoundingClientRect().top+scrollY),
              heroHeight:Math.round(hero.getBoundingClientRect().height),rowHeight:Math.round(row.getBoundingClientRect().height),
              cellPadding:getComputedStyle(cell).padding,outerGap:getComputedStyle(document.querySelector('.hr-page')).rowGap};
          })()`);
          metrics.push({ language, width, ...metric });
          if (!baseline) {
            check(`${language}/${width} gives employee rows more breathing room`, metric.rowHeight >= 90);
            check(`${language}/${width} reduces space around the payroll workspace`, parseFloat(metric.outerGap) < 18);
            check(`${language}/${width} compacts the HR header only for payroll`, metric.heroHeight < (width === 1440 ? 148 : width === 768 ? 190 : 212));
          }
          await evaluate(`{
            const body=document.querySelector('.mp-table tbody'), row=body.firstElementChild;
            for(let i=0;i<20;i++){const copy=row.cloneNode(true);copy.dataset.layoutProbe='true';body.append(copy);}
            window.scrollTo(0,0);
          }`);
          await snapshot(`spacing-${baseline ? "before" : "after"}-${language}-${width}`);
          await evaluate("document.querySelectorAll('[data-layout-probe]').forEach(row=>row.remove())");
        }
      }
      check("spacing checks never wrote payroll or salary data", requests.every(request=>request.startsWith("GET ")));
      console.log("SPACING_METRICS", JSON.stringify(metrics));
      console.log(`PASS ${checks} payroll spacing checks`);
      return;
    }
    if (process.argv.includes("--salary-navigation-only")) {
      const navigate = async (path, ready) => {
        await evaluate("window.__oldPayrollDocument=true");
        await send("Page.navigate", { url: `${origin}${path}` });
        await wait(`!window.__oldPayrollDocument&&(${ready})`);
      };
      permissions = ["manage_payroll", "manage_sections"];
      await navigate("/admin", "!!document.querySelector('.us-fields input')");
      check("salary register opens in administration", await evaluate("document.querySelector('#admin-tab-salaries').getAttribute('aria-selected')"), "true");
      check("salary manager sees administration navigation", await evaluate("!!document.querySelector('a[href=\"/admin\"]')"));
      check("salary manager gains no users management tab", await evaluate("!!document.querySelector('#admin-tab-users')"), false);
      const salaryInput = ".us-fields .us-field:nth-child(1) input";
      await value(salaryInput, "3500");
      const beforeDialogs = dialogs;
      allowDialog = false;
      await pointer("#admin-tab-sections");
      check("declining administration tab switch preserves draft", await evaluate("document.querySelector('.us-fields input')?.value"), "3500");
      check("administration warns about unsaved salaries", dialogs > beforeDialogs);
      await click(".us-save"); await wait("!!document.querySelector('.us-alert.success')");
      check("salary register still saves through original API", salaryWrites, 1);
      await value(salaryInput, "3700");
      allowDialog = true; await pointer("#admin-tab-sections");
      await wait("document.querySelector('#admin-tab-sections').getAttribute('aria-selected')==='true'");
      await pointer("#admin-tab-salaries"); await wait("!!document.querySelector('.us-fields input')");
      check("confirmed switch discards only unsaved salary change", await evaluate("document.querySelector('.us-fields input').value"), "3500.00");
      allowDialog = false;
      await open();
      check("HR retains monthly payroll", await evaluate("!!document.querySelector('#hr-tab-payroll')"));
      check("HR no longer contains salary register tab", await evaluate("!!document.querySelector('#hr-tab-salaries')"), false);
      for (const language of ["ar", "en"]) {
        lang = language; permissions = ["view_payroll"];
        await navigate("/admin", "!!document.querySelector('.us-fields input')");
        check(`${language} view-only salary access cannot save`, await evaluate("!document.querySelector('.us-save')&&[...document.querySelectorAll('.us-fields input')].every(input=>input.disabled)"));
        check(`${language} financial viewer sees only salary tab`, await evaluate("[...document.querySelectorAll('.admin-tabs [role=tab]')].map(tab=>tab.id)"), ["admin-tab-salaries"]);
        check(`${language} salary tab has correct label`, await evaluate("document.querySelector('#admin-tab-salaries').textContent.trim()"), language === "ar" ? "الرواتب" : "Employee salaries");
        for (const width of [390, 768, 1440]) {
          await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
          check(`${language} admin salaries fit ${width}px`, await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
          await snapshot(`admin-salaries-${language}-${width}`);
        }
      }
      permissions = [];
      const salaryReads = requests.filter(request => request === "GET /api/hr/salaries").length;
      await navigate("/admin", "!!document.querySelector('[role=alert]')");
      check("unprivileged account sees no salaries tab", await evaluate("!!document.querySelector('#admin-tab-salaries')"), false);
      check("unprivileged account never fetches salary register", requests.filter(request => request === "GET /api/hr/salaries").length, salaryReads);
      console.log(`PASS ${checks} salary-navigation checks`);
      return;
    }
    await open();
    check("payroll-only role has no attendance/shifts access", await evaluate("document.querySelector('#hr-tab-shifts')===null"));
    check("no unauthorized HR data request", requests.includes("GET /api/hr/data"), false);
    await value(".mp-add-row select", "41"); await button("إضافة للمسودة");
    await wait("!!document.querySelector('.mp-employee-fields input')");
    await value(".mp-employee-fields input", "2400");
    await value(".mp-employee-fields label:nth-child(2) input", "200");
    const date = await evaluate("document.querySelector('.mp-month').value+'-01'");
    await value(`[aria-label="حالة اليوم ${date}"]`, "worked");
    await value(`[aria-label="وقت العمل أو الدقائق ${date}"]`, "10:00");
    await evaluate(`document.querySelector(${JSON.stringify(`[aria-label="وقت العمل أو الدقائق ${date}"]`)}).dispatchEvent(new FocusEvent('focusout',{bubbles:true}))`);
    await value(`[aria-label="ملاحظة ${date}"]`, "Synthetic reviewed work");
    await button("معاينة الإدخال اليدوي");
    await wait("!!document.querySelector('.mp-preview')");
    check("manual preview did not commit", revision, 0);
    check("manual preview uses daily overtime30", await evaluate("document.querySelector('.mp-preview').textContent.includes('30')"));
    loseResponse = true;
    await click(".mp-preview .mp-btn.primary");
    await wait("!!document.querySelector('.mp-alert.error')&&!document.querySelector('.mp-preview .mp-btn.primary').disabled");
    check("lost response retained confirmation preview", await evaluate("!!document.querySelector('.mp-preview')"));
    check("lost response committed only once", revision, 1);
    await click(".mp-preview .mp-btn.primary");
    await wait("!!document.querySelector('.mp-alert.success')");
    check("retry did not duplicate committed snapshot", revision, 1);
    check("same commit retried twice", commitCalls, 2);
    await button("مراجعة الأيام");
    await wait("!!document.querySelector('.mp-employee-fields input')");
    check("saved salary reopened", await evaluate("document.querySelector('.mp-employee-fields input').value"), "2400.00");
    check("pending payroll cannot be approved", await evaluate("[...document.querySelectorAll('.monthly-payroll button')].find(b=>b.textContent.includes('اعتماد وإقفال')).disabled"));
    await value(".mp-employee-fields input", "2500");
    const beforeDialogs = dialogs;
    await value(".mp-month", "2026-10");
    check("declining month change preserves draft", await evaluate("document.querySelector('.mp-employee-fields input').value"), "2500");
    check("unsaved navigation asked confirmation", dialogs > beforeDialogs);
    await pointer(".flag-language-selector__trigger");
    await wait("!!document.querySelector('[role=menuitemradio]')");
    await click('[role=menuitemradio][data-language=en]');
    await wait("document.documentElement.lang==='en'&&!document.querySelector('.flag-language-selector__trigger').disabled&&!document.querySelector('[role=menuitemradio]')");
    check("language switch preserves salary draft and selected employee", await evaluate("document.querySelector('.mp-employee-fields input').value"), "2500");
    await pointer(".flag-language-selector__trigger");
    await wait("!!document.querySelector('[role=menuitemradio]')");
    await click('[role=menuitemradio][data-language=ar]');
    await wait("document.documentElement.lang==='ar'&&!document.querySelector('.flag-language-selector__trigger').disabled&&!document.querySelector('[role=menuitemradio]')");
    for (const width of [390, 768, 1440]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      check(`Arabic layout stays within ${width}px`, await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
      await snapshot(`ar-${width}`);
    }
    allowDialog = true;
    lang = "en"; permissions = ["view_payroll"];
    await open(); allowDialog = false;
    check("readonly English has no mutation actions", await evaluate("![...document.querySelectorAll('.monthly-payroll button')].some(b=>/Preview actual|Preview manual|Preview import|Add to draft/.test(b.textContent))"));
    check("English payroll copy stays English", await evaluate("!/[\\u0600-\\u06ff]/.test(document.querySelector('.monthly-payroll').innerText)"));
    await button("Review days"); await wait("!!document.querySelector('.mp-employee-fields input')");
    check("readonly salary cannot be changed", await evaluate("document.querySelector('.mp-employee-fields input').disabled"));
    for (const width of [390, 768, 1440]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      check(`English layout stays within ${width}px`, await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
      await snapshot(`en-${width}`);
    }
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    check("keyboard can focus an interactive control", await evaluate("document.activeElement!==document.body"));
    allowDialog = true; permissions = ["manage_payroll"]; await open(); allowDialog = false;
    await button("Preview actual attendance"); await wait("!!document.querySelector('.mp-preview')");
    check("actual-attendance preview does not save early", revision, 1);
    await click(".mp-preview .mp-btn.primary"); await wait("!!document.querySelector('.mp-alert.success')");
    check("actual attendance deducts shortfall from basic plus allowances", payrollTotals(entries, date.slice(0, 7))["41"].net, "2608.33");
    const ExcelJS = require("exceljs");
    const book = new ExcelJS.Workbook(); await book.xlsx.load(await createPayrollTemplate(date.slice(0, 7), employees, entries));
    check("monthly workbook has three columns only", book.getWorksheet("Payroll").columnCount, 3);
    book.getWorksheet("Payroll").getCell("B2").value = 10;
    book.getWorksheet("Payroll").getCell("C2").value = 2;
    await fs.mkdir("generated-artifacts/payroll", { recursive: true });
    const importFile = path.resolve("generated-artifacts/payroll/import.xlsx");
    await fs.writeFile(importFile, Buffer.from(await book.xlsx.writeBuffer()));
    const { root: documentRoot } = await send("DOM.getDocument");
    const { nodeId } = await send("DOM.querySelector", { nodeId: documentRoot.nodeId, selector: ".mp-add-row input[type=file]" });
    await send("DOM.setFileInputFiles", { nodeId, files: [importFile] });
    await button("Preview import"); await wait("!!document.querySelector('.mp-preview')");
    check("Excel preview keeps saved food unchanged", entries[0].food, "200.00");
    await click(".mp-preview .mp-btn.primary"); await wait("!!document.querySelector('.mp-alert.success')");
    check("confirmed Excel import preserved food", entries[0].food, "200.00");
    check("confirmed Excel import saved monthly totals", entries[0].monthlySummary, { overtimeHours: 10, absenceDays: 2 });
    check("monthly totals calculate salary automatically", payrollTotals(entries, date.slice(0, 7))["41"].net, "2576.67");
    await open();
    check("Excel result survived reloading", await evaluate("document.querySelector('.mp-table tbody tr').textContent.includes('2,576.67')"));
    await button("Review days");
    await wait("!!document.querySelector('input[aria-label=\"Total overtime hours\"]')");
    check("monthly summary hides retained daily inputs", await evaluate("!document.querySelector('input[aria-label^=\"Worked time\"]')&&!document.querySelector('select[aria-label^=\"Day status\"]')"));
    await value('input[aria-label="Total overtime hours"]', "10.001");
    await button("Preview manual draft");
    check("overprecise monthly input is rejected", await evaluate("document.querySelector('.mp-alert.error').textContent.includes('two decimal')"));
    await value('input[aria-label="Total overtime hours"]', "");
    await button("Preview manual draft");
    check("blank monthly input is not silently zero", await evaluate("!!document.querySelector('.mp-alert.error')&&!document.querySelector('.mp-preview')"));
    await value('input[aria-label="Total overtime hours"]', "10");
    await value(".mp-employee-fields input", "2500");
    check("salary editing retains monthly totals", await evaluate("document.querySelector('input[aria-label=\"Total overtime hours\"]').value==='10'&&document.querySelector('input[aria-label=\"Total absence days\"]').value==='2'"));
    await value(".mp-employee-fields input", "2400.00");
    for (const language of ["en", "ar"]) {
      if (language === "ar") {
        await pointer(".flag-language-selector__trigger"); await wait("!!document.querySelector('[role=menuitemradio]')");
        await click('[role=menuitemradio][data-language=ar]');
        await wait("document.documentElement.lang==='ar'&&!document.querySelector('.flag-language-selector__trigger').disabled&&!document.querySelector('[role=menuitemradio]')");
      }
      const hoursLabel = language === "ar" ? "إجمالي ساعات الإضافي" : "Total overtime hours";
      check(`${language} monthly input keeps value`, await evaluate(`document.querySelector('input[aria-label="${hoursLabel}"]').value`), "10");
      for (const width of [390, 768, 1440]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
        check(`${language} monthly summary fits ${width}px`, await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
        await evaluate(`document.querySelector('input[aria-label="${hoursLabel}"]').focus()`);
        check(`${language} summary input supports keyboard focus`, await evaluate(`document.activeElement.getAttribute('aria-label')`), hoursLabel);
        await evaluate("document.querySelector('.mp-employee-detail').scrollIntoView({block:'start'})").catch(() => {});
        await snapshot(`monthly-${language}-${width}`);
      }
    }
    lang = "en"; allowDialog = true; await open(); allowDialog = false;
    check("complete saved payroll can be approved", await evaluate("![...document.querySelectorAll('.monthly-payroll button')].find(b=>b.textContent.includes('Approve and lock')).disabled"));
    const savedEntries = structuredClone(entries), savedRevision = revision;
    allowDialog = true;
    await button("Approve and lock payroll");
    await wait("document.querySelector('.monthly-payroll').textContent.includes('Payroll approved and locked')");
    check("explicit approval increments revision once", revision, savedRevision + 1);
    check("approval leaves all money and hours unchanged", entries, savedEntries);
    check("locked payroll hides all input and import actions", await evaluate("![...document.querySelectorAll('.monthly-payroll button')].some(b=>/Preview actual|Preview manual|Preview import|Add to draft/.test(b.textContent))"));
    check("manager without reopening grant has no reopen action", await evaluate("!document.querySelector('.monthly-payroll').textContent.includes('Authorized reopening')"));
    await button("Review days");
    await wait("!!document.querySelector('.mp-employee-fields input')");
    check("locked payroll is readonly for manager", await evaluate("document.querySelector('.mp-employee-fields input').disabled"));
    check("review history has one approval", reviews.filter(review => review.action === "approve").length, 1);
    await click(".mp-panel[aria-label='Payroll approval and review history'] > details > summary");
    await click(".mp-panel > details > details > summary");
    check("review history displays recorded financial totals", await evaluate("(()=>{const p=[...document.querySelectorAll('.mp-panel p')].find(p=>p.textContent.includes('Recorded net payroll'));return !!p&&p.checkVisibility()})()"));
    await evaluate("document.querySelector('.mp-panel').scrollIntoView({block:'start'})");
    await snapshot("approved-en");
    lang = "ar"; permissions = ["manage_payroll", "reopen_payroll"]; await open();
    check("locked Arabic state is visible", await evaluate("document.querySelector('.monthly-payroll').textContent.includes('معتمد ومقفل')"));
    check("blank reason blocks reopening", await evaluate("[...document.querySelectorAll('.monthly-payroll button')].find(b=>b.textContent.includes('إعادة فتح مصرح بها')).disabled"));
    await value(".mp-panel[aria-label='اعتماد المسير وسجل المراجعات'] .mp-actions input", "   ");
    check("whitespace reason blocks reopening", await evaluate("[...document.querySelectorAll('.monthly-payroll button')].find(b=>b.textContent.includes('إعادة فتح مصرح بها')).disabled"));
    await value(".mp-panel[aria-label='اعتماد المسير وسجل المراجعات'] .mp-actions input", "Synthetic financial correction");
    await evaluate("document.querySelector('.mp-panel').scrollIntoView({block:'start'})");
    await snapshot("approved-ar");
    await button("إعادة فتح مصرح بها");
    await wait("document.querySelector('.monthly-payroll').textContent.includes('أعيد فتح المسير')");
    check("authorized reopening records mandatory reason", reviews.at(-1).reason, "Synthetic financial correction");
    check("reopening does not alter financial entries", entries, savedEntries);
    check("reopened payroll restores attendance input", await evaluate("[...document.querySelectorAll('.monthly-payroll button')].some(b=>b.textContent.includes('معاينة الحضور'))"));
    const originalPayroll = JSON.stringify(entries);
    check("salary register is fetched lazily", requests.includes("GET /api/hr/salaries"), false);
    permissions = ["manage_payroll"]; lang = "ar"; await open();
    await click("#hr-tab-salaries");
    await wait("!!document.querySelector('.user-salaries .us-fields input')");
    check("financial-only user can stay on salary tab", await evaluate("document.querySelector('#hr-tab-salaries').getAttribute('aria-selected')"), "true");
    const salaryInput = ".us-fields .us-field:nth-child(1) input";
    const foodInput = ".us-fields .us-field:nth-child(2) input";
    const otherInput = ".us-fields .us-field:nth-child(3) input";
    await value(salaryInput, "0"); await click(".us-save");
    check("salary validation marks the offending field", await evaluate("document.querySelector('.us-fields input').getAttribute('aria-invalid')"), "true");
    await pointer(".flag-language-selector__trigger"); await wait("!!document.querySelector('[role=menuitemradio]')");
    await click('[role=menuitemradio][data-language=en]');
    await wait("document.documentElement.lang==='en'&&!document.querySelector('.flag-language-selector__trigger').disabled&&!document.querySelector('[role=menuitemradio]')");
    check("salary validation switches language without clearing input", await evaluate("!/[\\u0600-\\u06ff]/.test(document.querySelector('.user-salaries').innerText)&&document.querySelector('.us-fields input').value==='0'"));
    await value(salaryInput, "3500"); await value(foodInput, "200"); await value(otherInput, "125.25");
    check("salary register shows sum of all three components", await evaluate("document.querySelector('.us-total').textContent.includes('3,825.25')"));
    loseSalaryReply = true; allowDialog = false; await click(".us-save");
    await wait("document.querySelector('.us-save').disabled&&document.querySelector('.us-fields input').disabled");
    await wait("!!document.querySelector('.us-alert.error')&&!document.querySelector('.us-save').disabled");
    check("salary error retained all input values", await evaluate("document.querySelectorAll('.us-fields input')[2].value"), "125.25");
    await click(".us-save"); await wait("!!document.querySelector('.us-alert.success')");
    check("salary retry reused operation key", salaryRequests[0].requestId, salaryRequests[1].requestId);
    check("salary retry wrote only one profile revision", salaryWrites, 1);
    check("salary profile did not change saved payroll", JSON.stringify(entries), originalPayroll);
    await value(otherInput, "999");
    const unsavedDialogs = dialogs;
    await evaluate("document.querySelectorAll('.us-person')[1].click()");
    check("declining employee switch retains draft", await evaluate("document.querySelectorAll('.us-fields input')[2].value"), "999");
    await click("#hr-tab-payroll");
    check("declining HR tab switch retains salary editor", await evaluate("!!document.querySelector('.user-salaries')"));
    check("salary draft guards employee and tab switches", dialogs >= unsavedDialogs + 2);
    await value(otherInput, "125.25");
    for (const language of ["en", "ar"]) {
      if (language === "ar") {
        await pointer(".flag-language-selector__trigger"); await wait("!!document.querySelector('[role=menuitemradio]')");
        await click('[role=menuitemradio][data-language=ar]');
        await wait("document.documentElement.lang==='ar'&&!document.querySelector('.flag-language-selector__trigger').disabled&&!document.querySelector('[role=menuitemradio]')");
      }
      for (const width of [390, 768, 1440]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
        check(`${language} salary editor fits ${width}px`, await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
        await evaluate("document.querySelector('.us-editor').scrollIntoView({block:'start'})");
        await snapshot(`salaries-${language}-${width}`);
      }
    }
    await evaluate("document.querySelectorAll('.us-person')[1].click()");
    await value(salaryInput, "2800"); await value(foodInput, "100"); await value(otherInput, "50");
    await click(".us-save"); await wait("!!document.querySelector('.us-alert.success')");
    await click("#hr-tab-payroll"); await wait("!!document.querySelector('.mp-month')&&!document.querySelector('.mp-skeleton')");
    await value(".mp-add-row select", "42"); await button("إضافة للمسودة");
    await wait("!!document.querySelector('.mp-employee-fields input')");
    check("adding employee uses salary register defaults", await evaluate("[...document.querySelectorAll('.mp-employee-fields input')].map(e=>e.value)"), ["2800.00", "100.00", "50.00"]);
    await button("معاينة الإدخال اليدوي"); await wait("!!document.querySelector('.mp-preview')");
    check("new employee preview includes other allowance", [...previews.values()].at(-1).totals["42"].net, "2950.00");
    await click(".mp-preview .mp-btn.primary"); await wait("!!document.querySelector('.mp-alert.success')");
    check("new employee save retains other allowance", entries.find(e => e.userId === 42).other, "50.00");
    check("adding employee never changes saved colleague amounts", JSON.stringify(entries.find(e => e.userId === 41)), JSON.stringify(JSON.parse(originalPayroll)[0]));
    permissions = ["view_payroll"]; lang = "en"; await open();
    await click("#hr-tab-salaries"); await wait("!!document.querySelector('.us-fields input')");
    check("salary readonly blocks all three financial inputs", await evaluate("[...document.querySelectorAll('.us-fields input')].every(e=>e.disabled)&&!document.querySelector('.us-save')"));
    check("no attendance data permission was needed", requests.includes("GET /api/hr/data"), false);
    check("no browser or unhandled API errors", errors, []);
    console.log(`${checks} payroll UI checks passed using synthetic fixtures.`);
  } finally {
    ws?.close();
    const closed = new Promise(resolve => chrome.once("exit", resolve));
    chrome.kill("SIGTERM");
    await closed;
    await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

async function bodyText(req) {
  let body = ""; for await (const chunk of req) body += chunk; return body;
}
function multipart(req) {
  return new Promise((resolve, reject) => {
    const parser = require("busboy")({ headers: req.headers });
    const chunks = []; let base = "";
    parser.on("field", (name, value) => { if (name === "revision") base = value; });
    parser.on("file", (_name, file) => file.on("data", chunk => chunks.push(chunk)));
    parser.on("close", () => resolve({ buffer: Buffer.concat(chunks), base }));
    parser.on("error", reject); req.pipe(parser);
  });
}
