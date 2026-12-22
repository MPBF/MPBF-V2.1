// Built, signed-in MonthlyPayroll review history UI check with synthetic API fixtures only; never contacts factory data.
require("tsx/cjs");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { randomUUID } = require("node:crypto");
const { payrollTotals, payrollChanges, validateEntries, markManualChanges } = require("../server/payroll-engine.ts");
const { createSavedPayrollWorkbook } = require("../server/payroll-excel.ts");

const DEFAULT_LIMIT = 20;

(async () => {
  const root = path.resolve("dist/public");
  await fs.access(path.join(root, "index.html"));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "payroll-reviews-ui-"));

  const ruleDefaults = {
    configured: true,
    monthlyDays: 30,
    dailyBasicHours: 8,
    overtimeMultiplier: 1.5,
  };
  const employees = [
    { id: 41, nameAr: "أحمد العتيبي", nameEn: "Ahmed Al-Otaibi", username: "ahmed.otaibi" },
    { id: 42, nameAr: "سارة القحطاني", nameEn: "Sara Al-Qahtani", username: "sara.qahtani" },
  ];
  const salaryDefaults = {
    "41": { userId: 41, salary: "3000.00", food: "400.00", other: "200.00", revision: 1, updatedAt: "2026-12-01T08:00:00.000Z" },
    "42": { userId: 42, salary: "3600.00", food: "400.00", other: "300.00", revision: 1, updatedAt: "2026-12-01T08:00:00.000Z" },
  };
  const permissions = ["view_payroll", "manage_payroll", "approve_payroll", "reopen_payroll"];

  let lang = "ar";
  const monthStates = new Map();
  const previews = new Map();
  const requests = [];
  const errors = [];
  let allowDialog = true;
  let dialogs = 0;

  const makeEntry = (userId, overtimeHours, absenceDays = 0) => ({
    userId,
    salary: salaryDefaults[String(userId)].salary,
    food: salaryDefaults[String(userId)].food,
    other: salaryDefaults[String(userId)].other,
    calculationVersion: 3,
    ruleSnapshot: {
      monthlyDays: ruleDefaults.monthlyDays,
      dailyBasicHours: ruleDefaults.dailyBasicHours,
      overtimeMultiplier: ruleDefaults.overtimeMultiplier,
    },
    monthlySummary: { overtimeHours, absenceDays },
    days: [],
  });

  const seedMonth = (month, totalRevisions) => {
    const reviews = [];
    let currentEntries = [];
    for (let rev = 1; rev <= totalRevisions; rev++) {
      const action = rev % 7 === 0 ? "approve" : rev % 7 === 1 && rev > 1 ? "reopen" : "save";
      const reason = action === "reopen" ? `تعديل إداري رقم ${rev}` : "";
      if (rev === 2) {
        // Keep one historical revision with empty entries to verify disabled Excel button when empty
        currentEntries = [];
      } else {
        currentEntries = [
          makeEntry(41, rev, rev % 3),
          makeEntry(42, Math.max(0, rev - 1), 0),
        ];
      }
      const totals = payrollTotals(currentEntries, month);
      reviews.push({
        id: rev,
        revision: rev,
        action,
        actorId: 900 + (rev % 5),
        reason,
        createdAt: new Date(Date.UTC(2026, 11, 1, 8, rev, 0)).toISOString(),
        entries: structuredClone(currentEntries),
        totals,
      });
    }
    const latest = reviews[reviews.length - 1];
    monthStates.set(month, {
      month,
      revision: totalRevisions,
      status: "draft",
      entries: structuredClone(latest ? latest.entries : []),
      reviews,
    });
  };

  const getMonthState = (month) => {
    if (!monthStates.has(month)) {
      seedMonth(month, month === "2026-11" ? 3 : 25);
    }
    return monthStates.get(month);
  };

  const serializeMonth = (state) => ({
    month: state.month,
    revision: state.revision,
    status: state.status,
    canApprove: permissions.includes("approve_payroll"),
    canReopen: permissions.includes("reopen_payroll"),
    ruleDefaults,
    configIssues: [],
    reviewCount: state.reviews.length,
    employees,
    salaryDefaults,
    entries: state.entries,
    totals: payrollTotals(state.entries, state.month),
  });

  const bodyText = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
  const json = (res, value, statusCode = 200) => {
    res.writeHead(statusCode, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture.invalid");
    try {
      if (!url.pathname.startsWith("/api/")) {
        const file = /^\/(?:assets|fonts)\//.test(url.pathname)
          ? path.resolve(root, `.${url.pathname}`)
          : path.join(root, "index.html");
        assert.ok(file.startsWith(`${root}/`) || file === path.join(root, "index.html"));
        const ext = path.extname(file);
        const contentType = ext === ".js" ? "text/javascript"
          : ext === ".css" ? "text/css"
          : ext === ".woff2" ? "font/woff2"
          : ext === ".svg" ? "image/svg+xml"
          : ext === ".png" ? "image/png"
          : "text/html";
        res.writeHead(200, { "Content-Type": contentType });
        res.end(await fs.readFile(file));
        return;
      }

      requests.push(`${req.method} ${url.pathname}${url.search}`);

      if (url.pathname === "/api/me") {
        return json(res, { user: { id: 999, username: "payroll-admin", preferred_language: lang, permissions } });
      }
      if (url.pathname === "/api/me/language") {
        const body = JSON.parse(await bodyText(req));
        lang = body.preferred_language || body.language || lang;
        return json(res, { preferred_language: lang });
      }
      if (url.pathname === "/api/public-branding") {
        return json(res, { companyNameAr: "مصنع تجريبي", companyNameEn: "Synthetic factory", defaultLanguage: lang });
      }
      if (url.pathname === "/api/notifications/internal/unread-count") {
        return json(res, { count: 0 });
      }
      if (url.pathname === "/api/sections") {
        return json(res, []);
      }

      const match = /^\/api\/hr\/payroll\/(\d{4}-\d{2})(\/.*)?$/.exec(url.pathname);
      if (!match) {
        return json(res, { message: `Unhandled fixture endpoint: ${url.pathname}` }, 404);
      }
      const month = match[1];
      const action = match[2] || "";
      const state = getMonthState(month);

      if (req.method === "GET" && action === "") {
        return json(res, serializeMonth(state));
      }

      if (req.method === "GET" && action === "/reviews") {
        const limit = Number(url.searchParams.get("limit") || DEFAULT_LIMIT);
        const offset = Number(url.searchParams.get("offset") || 0);
        const ordered = [...state.reviews].sort((a, b) => b.revision - a.revision);
        const slice = ordered.slice(offset, offset + limit).map(({ entries: _e, totals: _t, ...summary }) => summary);
        return json(res, {
          month,
          total: ordered.length,
          limit,
          offset,
          hasMore: offset + slice.length < ordered.length,
          reviews: slice,
        });
      }

      const reviewExcelMatch = /^\/reviews\/(\d+)\/excel$/.exec(action);
      if (req.method === "GET" && reviewExcelMatch) {
        const rev = Number(reviewExcelMatch[1]);
        const found = state.reviews.find((r) => r.revision === rev);
        if (!found) return json(res, { message: "Review not found" }, 404);
        const english = (req.headers["accept-language"] || "").startsWith("en");
        const workbook = await createSavedPayrollWorkbook(
          { month, revision: found.revision, status: state.status, employees, entries: found.entries, totals: found.totals },
          english ? "en" : "ar",
          {
            nameAr: "مصنع تجريبي",
            nameEn: "Synthetic factory",
            logo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=",
          },
        );
        res.writeHead(200, {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="payroll-saved-${month}-r${found.revision}-${english ? "en" : "ar"}.xlsx"`,
        });
        res.end(workbook);
        return;
      }

      const reviewDetailMatch = /^\/reviews\/(\d+)$/.exec(action);
      if (req.method === "GET" && reviewDetailMatch) {
        const rev = Number(reviewDetailMatch[1]);
        const found = state.reviews.find((r) => r.revision === rev);
        if (!found) return json(res, { message: "Review not found" }, 404);
        return json(res, found);
      }

      if (req.method === "POST" && action === "/preview") {
        const input = JSON.parse(await bodyText(req));
        assert.equal(input.revision, state.revision);
        let next = validateEntries(month, input.entries, new Set([41, 42]));
        markManualChanges(state.entries, next);
        next = next.map((entry) => ({
          ...entry,
          calculationVersion: 3,
          ruleSnapshot: {
            monthlyDays: ruleDefaults.monthlyDays,
            dailyBasicHours: ruleDefaults.dailyBasicHours,
            overtimeMultiplier: ruleDefaults.overtimeMultiplier,
          },
        }));
        const preview = {
          id: randomUUID(),
          month,
          revision: state.revision,
          entries: next,
          totals: payrollTotals(next, month),
          changes: payrollChanges(state.entries, next),
          configIssues: [],
          expiresAt: new Date(Date.now() + 900000).toISOString(),
        };
        previews.set(preview.id, preview);
        return json(res, preview);
      }

      if (req.method === "POST" && action === "/commit") {
        const { previewId } = JSON.parse(await bodyText(req));
        const preview = previews.get(previewId);
        assert.ok(preview, "preview must exist");
        if (!preview.committed) {
          state.entries = structuredClone(preview.entries);
          state.revision += 1;
          preview.committed = true;
          state.reviews.push({
            id: state.reviews.length + 1,
            revision: state.revision,
            action: "save",
            actorId: 999,
            reason: "",
            createdAt: new Date().toISOString(),
            entries: structuredClone(state.entries),
            totals: payrollTotals(state.entries, month),
          });
        }
        return json(res, serializeMonth(state));
      }

      if (req.method === "POST" && (action === "/approve" || action === "/reopen")) {
        const input = JSON.parse(await bodyText(req));
        assert.equal(input.revision, state.revision);
        if (action === "/approve") {
          assert.equal(state.status, "draft");
          state.status = "approved";
          state.revision += 1;
          state.reviews.push({
            id: state.reviews.length + 1,
            revision: state.revision,
            action: "approve",
            actorId: 999,
            reason: "",
            createdAt: new Date().toISOString(),
            entries: structuredClone(state.entries),
            totals: payrollTotals(state.entries, month),
          });
        } else {
          assert.equal(state.status, "approved");
          assert.ok(input.reason && input.reason.trim().length > 0);
          state.status = "draft";
          state.revision += 1;
          state.reviews.push({
            id: state.reviews.length + 1,
            revision: state.revision,
            action: "reopen",
            actorId: 999,
            reason: input.reason.trim(),
            createdAt: new Date().toISOString(),
            entries: structuredClone(state.entries),
            totals: payrollTotals(state.entries, month),
          });
        }
        return json(res, serializeMonth(state));
      }

      return json(res, { message: `Unhandled payroll action: ${req.method} ${action}` }, 404);
    } catch (err) {
      errors.push(err.stack || err.message);
      if (!res.headersSent) json(res, { message: err.message }, 500);
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const chrome = spawn(
    process.env.CHROMIUM_PATH || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
    ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  let ws, session, serial = 0, checks = 0;
  const pending = new Map();
  const send = (method, params = {}, browser = false) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout ${method}`)); }, 15000);
    pending.set(id, {
      resolve: (val) => { clearTimeout(timer); resolve(val); },
      reject: (err) => { clearTimeout(timer); reject(err); },
    });
    ws.send(JSON.stringify({ id, method, params, ...(!browser && session ? { sessionId: session } : {}) }));
  });
  const check = (label, actual, expected = true) => {
    assert.deepEqual(actual, expected, label);
    checks++;
    console.log(`PASS ${label}`);
  };

  try {
    const address = await new Promise((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(Error("Chromium startup timeout")), 20000);
      chrome.stderr.on("data", (chunk) => {
        out += chunk;
        const m = out.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      chrome.once("error", reject);
    });
    ws = new WebSocket(address);
    await new Promise((resolve) => ws.once("open", resolve));
    ws.on("message", (raw) => {
      const event = JSON.parse(String(raw));
      if (event.id) {
        const handler = pending.get(event.id);
        if (!handler) return;
        pending.delete(event.id);
        if (event.error) handler.reject(Error(event.error.message));
        else handler.resolve(event.result);
      } else if (event.method === "Runtime.exceptionThrown") {
        errors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
      } else if (event.method === "Page.javascriptDialogOpening") {
        dialogs++;
        void send("Page.handleJavaScriptDialog", { accept: allowDialog });
      }
    });

    const { targetId } = await send("Target.createTarget", { url: "about:blank" }, true);
    session = (await send("Target.attachToTarget", { targetId, flatten: true }, true)).sessionId;
    await send("Page.enable");
    await send("Runtime.enable");

    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) {
        throw Error(result.exceptionDetails.exception?.description || expression);
      }
      return result.result.value;
    };
    const wait = async (expression, label = expression) => {
      for (let i = 0; i < 120; i++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw Error(`Timeout waiting for ${label}; errors=${JSON.stringify(errors)}; recent=${JSON.stringify(requests.slice(-10))}`);
    };
    const click = async (selector) => evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error("Missing "+${JSON.stringify(selector)});el.scrollIntoView({block:"center"});el.click();})()`);
    const setValue = async (selector, val) => evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error("Missing "+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,${JSON.stringify(val)});el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    const snapshot = async (name) => {
      await fs.mkdir("generated-artifacts/payroll-reviews", { recursive: true });
      const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 80, captureBeyondViewport: false });
      await fs.writeFile(`generated-artifacts/payroll-reviews/${name}.jpg`, Buffer.from(shot.data, "base64"));
    };

    const openHr = async (language, viewport) => {
      lang = language;
      await send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: viewport.mobile,
      });
      requests.length = 0;
      await evaluate("window.__oldPayrollReviewsDoc=true");
      await send("Page.navigate", { url: `${origin}/hr` });
      await wait("!window.__oldPayrollReviewsDoc && !!document.querySelector('.monthly-payroll .mp-month') && !document.querySelector('.mp-skeleton')", "MonthlyPayroll loaded");
    };

    const checkLayoutFit = async (tag, viewportWidth) => {
      const metrics = await evaluate(`(()=>{
        const doc = document.documentElement;
        const hist = document.querySelector('.mp-history');
        const pager = document.querySelector('[data-testid="payroll-reviews-pager"]');
        const histRect = hist ? hist.getBoundingClientRect() : null;
        const pagerRect = pager ? pager.getBoundingClientRect() : null;
        return {
          scrollWidth: doc.scrollWidth,
          clientWidth: doc.clientWidth,
          innerWidth: window.innerWidth,
          histRightOverflow: histRect ? Math.round(histRect.right - doc.clientWidth) : 0,
          pagerRightOverflow: pagerRect ? Math.round(pagerRect.right - doc.clientWidth) : 0,
          historyOpen: hist ? hist.open : false,
        };
      })()`);
      check(`${tag}: no horizontal overflow vs clientWidth`, metrics.scrollWidth <= metrics.clientWidth + 1);
      check(`${tag}: no layout viewport expansion beyond ${viewportWidth}px`, metrics.innerWidth <= viewportWidth + 1);
      check(`${tag}: history panel stays inside viewport`, metrics.histRightOverflow <= 1);
      check(`${tag}: pager stays inside viewport`, metrics.pagerRightOverflow <= 1);
    };

    const matrix = [
      { language: "ar", viewport: { name: "desktop", width: 1440, height: 930, mobile: false } },
      { language: "ar", viewport: { name: "mobile", width: 390, height: 844, mobile: true } },
      { language: "en", viewport: { name: "desktop", width: 1440, height: 930, mobile: false } },
      { language: "en", viewport: { name: "mobile", width: 390, height: 844, mobile: true } },
    ];

    for (const { language, viewport } of matrix) {
      const tag = `${language}/${viewport.name}`;
      // Reset synthetic state cleanly for each matrix run
      monthStates.clear();
      previews.clear();
      seedMonth("2026-12", 25);
      seedMonth("2026-11", 3);

      await openHr(language, viewport);

      // 1. Opening month must NOT request /reviews automatically
      const monthVal = await evaluate("document.querySelector('.monthly-payroll .mp-month').value");
      check(`${tag}: loaded month ${monthVal}`, /^\d{4}-\d{2}$/.test(monthVal));
      const reviewRequestsOnOpen = requests.filter((r) => r.includes("/reviews"));
      check(`${tag}: opening month does NOT request /reviews`, reviewRequestsOnOpen.length, 0);
      check(`${tag}: history panel starts collapsed`, await evaluate("document.querySelector('.mp-history')?.open"), false);
      const summaryInitial = await evaluate("document.querySelector('[data-testid=\"payroll-reviews-summary\"]')?.textContent?.trim()");
      check(`${tag}: summary displays initial reviewCount (25)`, /\(25\)|\(٢٥\)/.test(summaryInitial || ""));

      // 2. Opening history panel fetches page 1 and displays Prev/Next pager when total > limit
      requests.length = 0;
      await click('[data-testid="payroll-reviews-summary"]');
      await wait("document.querySelectorAll('[data-testid^=\"payroll-review-item-\"]').length === 20", `${tag} page 1 items`);

      const page1ReviewCalls = requests.filter((r) => r.includes("/reviews"));
      check(`${tag}: opening history makes exactly 1 reviews list request`, page1ReviewCalls, [
        `GET /api/hr/payroll/${monthVal}/reviews?limit=20&offset=0`,
      ]);
      check(`${tag}: pager is visible on page 1`, await evaluate("!!document.querySelector('[data-testid=\"payroll-reviews-pager\"]')"));
      check(`${tag}: Previous is disabled on page 1`, await evaluate("document.querySelector('[data-testid=\"payroll-reviews-prev\"]').disabled"), true);
      check(`${tag}: Next is enabled on page 1`, await evaluate("document.querySelector('[data-testid=\"payroll-reviews-next\"]').disabled"), false);
      check(`${tag}: no Excel download buttons rendered before opening any revision`, await evaluate("document.querySelectorAll('[data-testid^=\"payroll-review-excel-\"]').length"), 0);

      await checkLayoutFit(`${tag}/page1`, viewport.width);

      // Click Next -> Page 2 (items 21-25)
      requests.length = 0;
      await click('[data-testid="payroll-reviews-next"]');
      await wait("document.querySelectorAll('[data-testid^=\"payroll-review-item-\"]').length === 5", `${tag} page 2 items`);
      check(`${tag}: Next fetches offset=20`, requests.filter((r) => r.includes("/reviews")), [
        `GET /api/hr/payroll/${monthVal}/reviews?limit=20&offset=20`,
      ]);
      check(`${tag}: Previous is enabled on page 2`, await evaluate("document.querySelector('[data-testid=\"payroll-reviews-prev\"]').disabled"), false);
      check(`${tag}: Next is disabled on last page`, await evaluate("document.querySelector('[data-testid=\"payroll-reviews-next\"]').disabled"), true);

      // Scroll to bottom and verify pager is visible above any fixed bottom nav on mobile
      await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight)`);
      await new Promise((r) => setTimeout(r, 80));
      if (viewport.mobile) {
        const clearance = await evaluate(`(()=>{
          const pager = document.querySelector('[data-testid="payroll-reviews-pager"]');
          const nav = document.querySelector('nav.fixed, .mobile-bottom-nav, [data-testid="mobile-bottom-nav"]');
          const fixedNav = nav || [...document.querySelectorAll('nav, footer')].find((el) => getComputedStyle(el).position === 'fixed' && el.getBoundingClientRect().bottom >= window.innerHeight - 5);
          if (!pager) return { ok: false, reason: 'missing pager' };
          const pr = pager.getBoundingClientRect();
          const nr = fixedNav ? fixedNav.getBoundingClientRect() : null;
          return {
            ok: nr ? pr.bottom <= nr.top + 2 : pr.bottom <= window.innerHeight + 2,
            pagerBottom: Math.round(pr.bottom),
            navTop: nr ? Math.round(nr.top) : window.innerHeight,
          };
        })()`);
        check(`${tag}: pager clears mobile bottom nav (bottom=${clearance.pagerBottom} <= navTop=${clearance.navTop})`, clearance.ok, true);
      }
      await snapshot(`reviews-pager-${language}-${viewport.name}`);

      // Verify an empty-entries revision (rev 2) disables its Excel button when opened
      requests.length = 0;
      await click('[data-testid="payroll-review-item-2"] > summary');
      await wait("!!document.querySelector('[data-testid=\"payroll-review-excel-2\"]')", `${tag} rev 2 empty detail`);
      check(`${tag}: empty-entries rev 2 renders disabled Excel button`, await evaluate("document.querySelector('[data-testid=\"payroll-review-excel-2\"]').disabled"), true);

      // Click Previous -> Back to Page 1
      requests.length = 0;
      await click('[data-testid="payroll-reviews-prev"]');
      await wait("document.querySelectorAll('[data-testid^=\"payroll-review-item-\"]').length === 20", `${tag} back to page 1`);
      check(`${tag}: Previous fetches offset=0`, requests.filter((r) => r.includes("/reviews")), [
        `GET /api/hr/payroll/${monthVal}/reviews?limit=20&offset=0`,
      ]);
      check(`${tag}: Previous disabled again on page 1`, await evaluate("document.querySelector('[data-testid=\"payroll-reviews-prev\"]').disabled"), true);

      // 3. Opening a single revision fetches ONLY its detail, shows net total, and enables ONLY its Excel button
      requests.length = 0;
      await click('[data-testid="payroll-review-item-25"] > summary');
      await wait("!!document.querySelector('[data-testid=\"payroll-review-excel-25\"]')", `${tag} rev 25 detail`);
      check(`${tag}: opening rev 25 fetches only rev 25 detail`, requests.filter((r) => r.includes("/reviews")), [
        `GET /api/hr/payroll/${monthVal}/reviews/25`,
      ]);
      const detailCheck = await evaluate(`(()=>{
        const item = document.querySelector('[data-testid="payroll-review-item-25"]');
        const excelButtons = [...document.querySelectorAll('[data-testid^="payroll-review-excel-"]')];
        const text = item ? item.textContent || "" : "";
        return {
          excelIds: excelButtons.map((b) => b.getAttribute("data-testid")),
          rev25Enabled: excelButtons.length === 1 && !excelButtons[0].disabled,
          hasNetLabel: text.includes("صافي الرواتب المسجل") || text.includes("Recorded net payroll"),
          hasPre: !!item?.querySelector("pre"),
        };
      })()`);
      check(`${tag}: ONLY rev 25 Excel button is rendered`, detailCheck.excelIds, ["payroll-review-excel-25"]);
      check(`${tag}: rev 25 Excel button is enabled`, detailCheck.rev25Enabled, true);
      check(`${tag}: rev 25 shows recorded net payroll label`, detailCheck.hasNetLabel, true);
      check(`${tag}: rev 25 shows serialized entries snapshot`, detailCheck.hasPre, true);

      // Verify exact net sum matches server calculation for rev 25
      const expectedRev25Net = Object.values(getMonthState(monthVal).reviews.find((r) => r.revision === 25).totals)
        .reduce((sum, item) => sum + Number(item.net), 0);
      const rev25NetText = await evaluate(`document.querySelector('[data-testid="payroll-review-item-25"]')?.textContent || ""`);
      const formattedExpected = new Intl.NumberFormat(language === "ar" ? "ar-SA-u-nu-latn" : "en-US", { maximumFractionDigits: 2 }).format(expectedRev25Net);
      const formattedExpectedArDigits = new Intl.NumberFormat("ar-SA", { maximumFractionDigits: 2 }).format(expectedRev25Net);
      check(
        `${tag}: rev 25 displays exact net total (${formattedExpected})`,
        rev25NetText.includes(formattedExpected) || rev25NetText.includes(formattedExpectedArDigits),
      );

      await checkLayoutFit(`${tag}/detail-open`, viewport.width);
      await evaluate(`document.querySelector('[data-testid="payroll-review-item-25"]').scrollIntoView({block:"start"})`);
      await snapshot(`reviews-open-${language}-${viewport.name}`);

      // Click rev 25 Excel download button -> requests ONLY /reviews/25/excel
      requests.length = 0;
      await click('[data-testid="payroll-review-excel-25"]');
      await wait("document.querySelector('[data-testid=\"payroll-review-excel-25\"]') && !document.querySelector('[data-testid=\"payroll-review-excel-25\"]').disabled", `${tag} excel download complete`);
      // Small settle wait in case fetch finished right as busy cleared
      await new Promise((r) => setTimeout(r, 150));
      check(`${tag}: rev 25 Excel button requests /reviews/25/excel`, requests.filter((r) => r.includes("/reviews")), [
        `GET /api/hr/payroll/${monthVal}/reviews/25/excel`,
      ]);
      check(`${tag}: rev 25 Excel download succeeded without error alert`, await evaluate("!document.querySelector('.monthly-payroll .mp-alert.error')"), true);

      // 4a. Save mutation updates counter & open list without stale data
      requests.length = 0;
      await setValue('.mp-table tbody tr:first-child input.mp-inline-input', "12");
      await wait("!document.querySelector('[data-testid=\"payroll-save-preview\"]').disabled", `${tag} save enabled`);
      await click('[data-testid="payroll-save-preview"]');
      await wait("!!document.querySelector('[data-testid=\"payroll-review-item-26\"]')", `${tag} rev 26 after save`);

      const summaryAfterSave = await evaluate("document.querySelector('[data-testid=\"payroll-reviews-summary\"]')?.textContent?.trim()");
      check(`${tag}: summary counter updates to 26 after save`, /\(26\)|\(٢٦\)/.test(summaryAfterSave || ""));
      check(`${tag}: save refreshed open list from offset=0`, requests.includes(`GET /api/hr/payroll/${monthVal}/reviews?limit=20&offset=0`));
      check(`${tag}: stale rev 25 detail cleared after save`, await evaluate("document.querySelectorAll('[data-testid^=\"payroll-review-excel-\"]').length"), 0);

      // 4b. Approve mutation updates counter & open list without stale data
      requests.length = 0;
      allowDialog = true;
      await evaluate(`(()=>{
        const btn = [...document.querySelectorAll('.monthly-payroll button')].find((b) =>
          b.textContent.includes("اعتماد وإقفال المسير") || b.textContent.includes("Approve and lock payroll")
        );
        if (!btn) throw Error("Approve button not found");
        btn.scrollIntoView({block:"center"});
        btn.click();
      })()`);
      await wait("!!document.querySelector('[data-testid=\"payroll-review-item-27\"]')", `${tag} rev 27 after approve`);
      const summaryAfterApprove = await evaluate("document.querySelector('[data-testid=\"payroll-reviews-summary\"]')?.textContent?.trim()");
      check(`${tag}: summary counter updates to 27 after approve`, /\(27\)|\(٢٧\)/.test(summaryAfterApprove || ""));
      check(`${tag}: approve refreshed open list from offset=0`, requests.includes(`GET /api/hr/payroll/${monthVal}/reviews?limit=20&offset=0`));
      const rev27Summary = await evaluate(`document.querySelector('[data-testid="payroll-review-item-27"] > summary')?.textContent || ""`);
      check(`${tag}: rev 27 shows approve action`, rev27Summary.includes("اعتماد وإقفال") || rev27Summary.includes("Approved and locked"));

      // 4c. Reopen mutation updates counter & open list without stale data
      requests.length = 0;
      const reopenReasonText = language === "ar" ? "تصحيح بدل طعام بعد المراجعة" : "Correct allowance after audit";
      await evaluate(`(()=>{
        const input = [...document.querySelectorAll('.monthly-payroll input')].find((el) => el.getAttribute("maxlength") === "1000");
        if (!input) throw Error("Reopen reason input not found");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(reopenReasonText)});
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await evaluate(`(()=>{
        const btn = [...document.querySelectorAll('.monthly-payroll button')].find((b) =>
          b.textContent.includes("إعادة فتح مصرح بها") || b.textContent.includes("Authorized reopening")
        );
        if (!btn || btn.disabled) throw Error("Reopen button not found or disabled");
        btn.scrollIntoView({block:"center"});
        btn.click();
      })()`);
      await wait("!!document.querySelector('[data-testid=\"payroll-review-item-28\"]')", `${tag} rev 28 after reopen`);
      const summaryAfterReopen = await evaluate("document.querySelector('[data-testid=\"payroll-reviews-summary\"]')?.textContent?.trim()");
      check(`${tag}: summary counter updates to 28 after reopen`, /\(28\)|\(٢٨\)/.test(summaryAfterReopen || ""));
      check(`${tag}: reopen refreshed open list from offset=0`, requests.includes(`GET /api/hr/payroll/${monthVal}/reviews?limit=20&offset=0`));
      const rev28Text = await evaluate(`document.querySelector('[data-testid="payroll-review-item-28"]')?.textContent || ""`);
      check(`${tag}: rev 28 shows reopen action and reason`, (rev28Text.includes("إعادة فتح") || rev28Text.includes("Reopened")) && rev28Text.includes(reopenReasonText));

      // 4d. Save while history panel is CLOSED updates counter WITHOUT fetching /reviews until reopened
      await click('[data-testid="payroll-reviews-summary"]');
      await wait("!document.querySelector('.mp-history').open", `${tag} history closed`);
      requests.length = 0;
      await setValue('.mp-table tbody tr:first-child input.mp-inline-input', "14");
      await wait("!document.querySelector('[data-testid=\"payroll-save-preview\"]').disabled", `${tag} save enabled while closed`);
      await click('[data-testid="payroll-save-preview"]');
      await wait(`(()=>{
        const t = document.querySelector('[data-testid="payroll-reviews-summary"]')?.textContent || "";
        return /\\(29\\)|\\(٢٩\\)/.test(t);
      })()`, `${tag} counter updated to 29 while closed`);
      check(`${tag}: saving while history closed does NOT request /reviews`, requests.filter((r) => r.includes("/reviews")).length, 0);

      // Now reopen history panel -> must fetch fresh page 1 with rev 29 at top
      await click('[data-testid="payroll-reviews-summary"]');
      await wait("!!document.querySelector('[data-testid=\"payroll-review-item-29\"]')", `${tag} rev 29 after reopening history`);
      check(`${tag}: reopening history fetches fresh page 1`, requests.filter((r) => r.includes("/reviews")), [
        `GET /api/hr/payroll/${monthVal}/reviews?limit=20&offset=0`,
      ]);
      await checkLayoutFit(`${tag}/after-mutations`, viewport.width);

      // 4e. Switching month closes history panel and does NOT request /reviews automatically
      requests.length = 0;
      await setValue('.monthly-payroll .mp-month', "2026-11");
      await wait(`(()=>{
        const t = document.querySelector('[data-testid="payroll-reviews-summary"]')?.textContent || "";
        return /\\(3\\)|\\(٣\\)/.test(t) && !document.querySelector('.mp-history')?.open;
      })()`, `${tag} switched to 2026-11`);
      check(`${tag}: switching month does NOT request /reviews automatically`, requests.filter((r) => r.includes("/reviews")).length, 0);
    }

    assert.equal(errors.length, 0, `Browser/fixture errors: ${JSON.stringify(errors)}`);
    console.log(`ALL PASS: ${checks} payroll review history browser checks succeeded (dialogs handled: ${dialogs}).`);
  } finally {
    try { ws?.close(); } catch {}
    try { chrome.kill("SIGTERM"); } catch {}
    try { server.close(); } catch {}
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
})().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
