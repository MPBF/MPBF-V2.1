// Real-browser verification of UserDashboard GPS accuracy badge, rejection alert,
// punch-time immutability on rejection, and responsive RTL/LTR layout using
// built UI assets + intercepted synthetic API fixtures + synthetic geolocation.
// Run via: npm run test:self-gps-accuracy-ui (or after npm run build: node scripts/check-self-gps-accuracy-ui.cjs)
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const root = path.resolve("dist/public");
  await fs.access(path.join(root, "index.html"));

  const leakedAPI = [];
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://fixture.test").pathname;
    if (pathname.startsWith("/api/")) {
      leakedAPI.push(`${req.method} ${pathname}`);
      res.writeHead(500).end("API must be intercepted");
      return;
    }
    try {
      const file = pathname === "/"
        ? path.join(root, "index.html")
        : pathname.includes(".")
          ? path.resolve(root, `.${pathname}`)
          : path.join(root, "index.html");
      assert.ok(file === path.join(root, "index.html") || file.startsWith(`${root}/`));
      const ext = path.extname(file).toLowerCase();
      const types = {
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".woff2": "font/woff2",
        ".woff": "font/woff",
        ".json": "application/json",
      };
      const content = await fs.readFile(file);
      res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
      res.end(content);
    } catch {
      if (!res.headersSent) res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "self-gps-ui-"));
  const chrome = spawn(
    process.env.CHROMIUM_PATH || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
    ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  let ws;
  let session;
  let serial = 0;
  let checks = 0;
  const pending = new Map();
  const errors = [];
  const attendancePosts = [];
  let language = "ar";
  let attendanceFixture = null;
  let postAttendanceHandler = null;

  const verify = (label, condition, detail = "") => {
    assert.ok(condition, detail ? `${label}: ${detail}` : label);
    checks += 1;
    console.log(`PASS ${label}`);
  };

  const send = (method, params = {}, browser = false) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 15000);
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
    ws.send(JSON.stringify({ id, method, params, ...(!browser && session ? { sessionId: session } : {}) }));
  });

  try {
    const address = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("Chromium startup timeout")), 20000);
      chrome.stderr.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      chrome.once("error", (error) => { clearTimeout(timer); reject(error); });
    });

    ws = new WebSocket(address);
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });

    const respond = async ({ requestId, request }) => {
      const pathname = new URL(request.url).pathname;
      let status = 200;
      let body = [];

      if (request.method === "POST" && pathname === "/api/self/attendance") {
        const payload = JSON.parse(request.postData || "{}");
        attendancePosts.push(payload);
        if (!postAttendanceHandler) {
          throw new Error(`Unexpected POST /api/self/attendance: ${JSON.stringify(payload)}`);
        }
        const result = postAttendanceHandler(payload);
        status = result.status ?? 200;
        body = result.body ?? { ok: true };
      } else if (request.method !== "GET") {
        throw new Error(`Unexpected mutation: ${request.method} ${pathname}`);
      } else if (pathname === "/api/me") {
        body = {
          user: {
            id: 42,
            username: "gps-fixture",
            display_name: "Test Employee",
            display_name_ar: "موظف تجريبي",
            preferred_language: language,
            permissions: ["view_user_dashboard"],
          },
        };
      } else if (pathname === "/api/notifications/internal/unread-count") {
        body = { count: 0 };
      } else if (pathname === "/api/public-branding") {
        body = { companyNameAr: "مصنع تجريبي", companyNameEn: "Test Factory", logoSrc: "" };
      } else if (pathname === "/api/self/attendance") {
        body = attendanceFixture;
      } else if (pathname === "/api/self/payslips") {
        body = { payslips: [] };
      } else if (
        pathname === "/api/self/recipients"
        || pathname === "/api/self/messages"
        || pathname === "/api/self/requests"
        || pathname === "/api/self/violations"
      ) {
        body = [];
      } else {
        throw new Error(`Missing API fixture: ${pathname}`);
      }

      await send("Fetch.fulfillRequest", {
        requestId,
        responseCode: status,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(body)).toString("base64"),
      });
    };

    ws.on("message", (raw) => {
      const event = JSON.parse(String(raw));
      if (event.id) {
        const handler = pending.get(event.id);
        if (!handler) return;
        pending.delete(event.id);
        if (event.error) handler.reject(new Error(event.error.message));
        else handler.resolve(event.result);
      } else if (event.method === "Runtime.exceptionThrown") {
        errors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
      } else if (event.method === "Fetch.requestPaused") {
        respond(event.params).catch(async (error) => {
          errors.push(error.message);
          await send("Fetch.fulfillRequest", { requestId: event.params.requestId, responseCode: 500, body: "" });
        });
      }
    });

    const { targetId } = await send("Target.createTarget", { url: "about:blank" }, true);
    session = (await send("Target.attachToTarget", { targetId, flatten: true }, true)).sessionId;
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/*" }] });

    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || expression);
      }
      return result.result.value;
    };

    const wait = async (expression, timeoutMs = 15000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (await evaluate(expression)) return;
        await sleep(50);
      }
      throw new Error(`Timed out waiting for: ${expression}`);
    };

    const installSyntheticGeolocation = async (config) => {
      await evaluate(`(() => {
        const cfg = ${JSON.stringify(config)};
        const makePos = (accuracy) => ({
          coords: {
            latitude: 24.7136,
            longitude: 46.6753,
            accuracy,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
          },
          timestamp: Date.now(),
        });
        window.__geoCalls = { getCurrent: 0, watch: 0, clear: [] };
        const fakeGeo = {
          getCurrentPosition(success) {
            window.__geoCalls.getCurrent += 1;
            setTimeout(() => success(makePos(cfg.initialAccuracy)), 15);
          },
          watchPosition(success, error) {
            window.__geoCalls.watch += 1;
            const id = window.__geoCalls.watch;
            const readings = cfg.watchAccuracies || [];
            readings.forEach((acc, idx) => {
              setTimeout(() => success(makePos(acc)), 25 * (idx + 1));
            });
            if (cfg.endWatchWithError) {
              setTimeout(() => error({ code: 3, message: "synthetic watch timeout" }), 25 * (readings.length + 1));
            }
            return id;
          },
          clearWatch(id) {
            window.__geoCalls.clear.push(id);
          },
        };
        Object.defineProperty(navigator, "geolocation", {
          configurable: true,
          value: fakeGeo,
        });
      })()`);
    };

    const openDashboard = async (width, height) => {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width < 500,
      });
      await evaluate("window.__gpsFixtureNav = true");
      await send("Page.navigate", { url: `${origin}/my-dashboard` });
      await wait("!window.__gpsFixtureNav && !!document.querySelector('.self-page')");
      await wait("!!document.querySelector('.self-page .page-hero-refresh:not([disabled])')");
      await wait(`document.documentElement.lang === ${JSON.stringify(language)}`);
    };

    const inspectLayout = async (viewportWidth) => evaluate(`(() => {
      const docEl = document.documentElement;
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const overlaps = (a, b) => {
        if (!a || !b) return false;
        const pad = 0.5;
        return !(a.right <= b.left + pad || b.right <= a.left + pad || a.bottom <= b.top + pad || b.bottom <= a.top + pad);
      };

      const badge = document.querySelector('[data-testid="session-gps-accuracy-limit"]');
      const shiftContext = document.querySelector('.self-shift-context');
      const shiftTitle = document.querySelector('.self-shift-title');
      const shiftTitleChildren = shiftTitle ? [...shiftTitle.children].map((c) => ({ tag: c.tagName, text: c.textContent?.trim(), rect: rect(c) })) : [];
      let titleChildOverlap = false;
      for (let i = 0; i < shiftTitleChildren.length; i++) {
        for (let j = i + 1; j < shiftTitleChildren.length; j++) {
          if (overlaps(shiftTitleChildren[i].rect, shiftTitleChildren[j].rect)) {
            titleChildOverlap = true;
          }
        }
      }

      const alert = document.querySelector('.self-alert-error');
      const alertIcon = alert?.querySelector('svg') || null;
      const alertCopy = alert?.querySelector('.self-alert-copy') || null;
      const alertStrong = alertCopy?.querySelector('strong') || null;
      const alertSpan = alertCopy?.querySelector('span') || null;
      const summary = document.querySelector('.self-summary');
      const attendancePanel = document.querySelector('.self-attendance');

      const badgeRect = rect(badge);
      const shiftContextRect = rect(shiftContext);
      const alertRect = rect(alert);
      const alertIconRect = rect(alertIcon);
      const alertCopyRect = rect(alertCopy);
      const summaryRect = rect(summary);
      const attendanceRect = rect(attendancePanel);

      const badgeStyle = badge ? getComputedStyle(badge) : null;
      const actionTimes = [...document.querySelectorAll('.self-attendance-action time')].map((t) => t.textContent?.trim() || "");

      return {
        dir: docEl.dir,
        lang: docEl.lang,
        viewportWidth: ${viewportWidth},
        clientWidth: docEl.clientWidth,
        innerWidth: window.innerWidth,
        scrollWidth: docEl.scrollWidth,
        horizontalOverflow: docEl.scrollWidth > ${viewportWidth} + 1 || docEl.scrollWidth > docEl.clientWidth + 1,
        badgeText: badge?.textContent?.trim() || null,
        badgeDirection: badgeStyle?.direction || null,
        badgeRect,
        shiftContextRect,
        badgeInsideContext: !!(badgeRect && shiftContextRect
          && badgeRect.left >= shiftContextRect.left - 1
          && badgeRect.right <= shiftContextRect.right + 1
          && badgeRect.top >= shiftContextRect.top - 1
          && badgeRect.bottom <= shiftContextRect.bottom + 1),
        titleChildOverlap,
        shiftTitleChildren,
        alertText: alert?.textContent?.trim() || null,
        alertTitleText: alertStrong?.textContent?.trim() || null,
        alertBodyText: alertSpan?.textContent?.trim() || null,
        alertRect,
        alertIconRect,
        alertCopyRect,
        alertIconCollapsed: !!(alertIconRect && (alertIconRect.width < 15 || alertIconRect.height < 15)),
        alertIconOverlapsCopy: overlaps(alertIconRect, alertCopyRect),
        alertOverlapsSummary: overlaps(alertRect, summaryRect),
        alertOverlapsAttendance: overlaps(alertRect, attendanceRect),
        alertWithinViewport: !!(alertRect && alertRect.left >= -1 && alertRect.right <= ${viewportWidth} + 1),
        actionTimes,
      };
    })()`);

    const makeBasePolicy = (thresholdMeters, overrides = {}) => ({
      scheduledAttendance: false,
      geofenceEnabled: true,
      configured: true,
      centerLat: 24.7136,
      centerLng: 46.6753,
      radiusMeters: 200,
      sites: [{ radiusMeters: 200 }],
      gpsAccuracyThresholdMeters: thresholdMeters,
      maxSessionMinutes: 900,
      basicWindowMinutes: 480,
      basicBreakMinutes: 60,
      ...overrides,
    });

    // 1. Matrix: Arabic & English × Mobile (390px) & Desktop (1280px)
    // Open frozen session (threshold 200m vs stricter current factory policy 100m) + rejected weak checkout
    const viewports = [
      { label: "mobile-390", width: 390, height: 844 },
      { label: "desktop-1280", width: 1280, height: 900 },
    ];

    for (const lang of ["ar", "en"]) {
      for (const vp of viewports) {
        language = lang;
        attendancePosts.length = 0;
        postAttendanceHandler = null;
        attendanceFixture = {
          events: [{
            id: 501,
            action: "check_in",
            occurred_at: "2026-12-09T07:00:00+03:00",
            shift_date: "2026-12-09",
            latitude: 24.7136,
            longitude: 46.6753,
            accuracy: 35,
          }],
          status: "working",
          month: "2026-12",
          daysPresent: 5,
          currentSession: {
            id: 101,
            shiftDate: "2026-12-09",
            checkInAt: "2026-12-09T07:00:00+03:00",
            windowEndAt: "2026-12-09T22:00:00+03:00",
            sessionStatus: "open",
            incomplete: true,
            gpsAccuracyEnforced: true,
            gpsAccuracyThresholdMeters: 200,
          },
          activeShift: null,
          withinShiftWindow: true,
          allowedActions: ["break_start", "check_out"],
          policy: makeBasePolicy(100),
          serverNow: "2026-12-09T10:30:00+03:00",
          workedSeconds: 12600,
          sessionStartedAt: "2026-12-09T07:00:00+03:00",
          actionTimes: { check_in: "2026-12-09T07:00:00+03:00" },
        };

        await openDashboard(vp.width, vp.height);
        await wait("!document.querySelector('.action-check_out button').disabled");

        const before = await inspectLayout(vp.width);
        const expectedBadge = lang === "ar" ? "دقة GPS ≤ 200 م" : "GPS accuracy ≤ 200 m";
        verify(
          `${lang} ${vp.label}: frozen session badge displays 200m (not newer 100m)`,
          before.badgeText === expectedBadge,
          `got "${before.badgeText}"`,
        );
        verify(
          `${lang} ${vp.label}: badge direction matches document direction`,
          before.badgeDirection === (lang === "ar" ? "rtl" : "ltr"),
          `got "${before.badgeDirection}"`,
        );
        verify(
          `${lang} ${vp.label}: no horizontal overflow before punch`,
          !before.horizontalOverflow,
          `scrollWidth=${before.scrollWidth}, clientWidth=${before.clientWidth}, vp=${vp.width}`,
        );
        verify(
          `${lang} ${vp.label}: badge contained inside shift context without title overlap`,
          before.badgeInsideContext && !before.titleChildOverlap,
          JSON.stringify({ badgeRect: before.badgeRect, shiftContextRect: before.shiftContextRect, titleChildOverlap: before.titleChildOverlap }),
        );

        // Trigger weak GPS checkout (520m -> 260m -> watch ends)
        await installSyntheticGeolocation({
          initialAccuracy: 520,
          watchAccuracies: [260],
          endWatchWithError: true,
        });
        await evaluate("document.querySelector('.action-check_out button').click()");
        await wait("!!document.querySelector('.self-alert-error')");
        await wait("!document.querySelector('.action-check_out button').disabled");

        const after = await inspectLayout(vp.width);
        const geoCalls = await evaluate("window.__geoCalls");

        verify(
          `${lang} ${vp.label}: weak GPS watchPosition ran and cleared cleanly`,
          geoCalls.getCurrent === 1 && geoCalls.watch === 1 && geoCalls.clear.length >= 1,
          JSON.stringify(geoCalls),
        );
        verify(
          `${lang} ${vp.label}: rejection alert title shows effective 200m threshold`,
          lang === "ar"
            ? after.alertTitleText === "دقة الموقع المطلوبة 200 متر أو أفضل"
            : after.alertTitleText === "Location accuracy of 200 m or better is required",
          `got "${after.alertTitleText}"`,
        );
        verify(
          `${lang} ${vp.label}: rejection alert body explains action not recorded with measured 260m`,
          lang === "ar"
            ? after.alertBodyText.includes("لم تُسجّل الحركة") && after.alertBodyText.includes("260")
            : after.alertBodyText.includes("This action was not recorded") && after.alertBodyText.includes("260"),
          `got "${after.alertBodyText}"`,
        );
        if (lang === "en") {
          verify(
            `en ${vp.label}: no Arabic fallback in badge or rejection alert`,
            !/[\u0600-\u06ff]/.test(`${after.badgeText} ${after.alertText}`),
            `found Arabic in "${after.badgeText} | ${after.alertText}"`,
          );
        }
        verify(
          `${lang} ${vp.label}: rejected punch sent zero POST /api/self/attendance requests`,
          attendancePosts.length === 0,
          `posts=${attendancePosts.length}`,
        );
        verify(
          `${lang} ${vp.label}: action times remained identical after rejection`,
          JSON.stringify(after.actionTimes) === JSON.stringify(before.actionTimes) && after.actionTimes[3] === "—",
          `before=${JSON.stringify(before.actionTimes)}, after=${JSON.stringify(after.actionTimes)}`,
        );
        const shot = await send("Page.captureScreenshot", { format: "png" });
        await fs.writeFile(`/tmp/gps-ui-${lang}-${vp.width}.png`, Buffer.from(shot.data, "base64"));

        verify(
          `${lang} ${vp.label}: alert layout has no overflow, overlap, or icon collapse`,
          !after.horizontalOverflow
            && after.alertWithinViewport
            && !after.alertIconCollapsed
            && !after.alertIconOverlapsCopy
            && !after.alertOverlapsSummary
            && !after.alertOverlapsAttendance,
          JSON.stringify({
            scrollWidth: after.scrollWidth,
            clientWidth: after.clientWidth,
            alertRect: after.alertRect,
            alertIconRect: after.alertIconRect,
            alertCopyRect: after.alertCopyRect,
            alertIconCollapsed: after.alertIconCollapsed,
            alertIconOverlapsCopy: after.alertIconOverlapsCopy,
            alertOverlapsSummary: after.alertOverlapsSummary,
            alertOverlapsAttendance: after.alertOverlapsAttendance,
          }),
        );
      }
    }

    // 2. Improving GPS reading succeeds on check-in (new geofenced daily session, 180m limit)
    language = "ar";
    attendancePosts.length = 0;
    attendanceFixture = {
      events: [],
      status: "out",
      month: "2026-12",
      daysPresent: 4,
      currentSession: null,
      activeShift: null,
      withinShiftWindow: true,
      allowedActions: ["check_in"],
      policy: makeBasePolicy(180),
      serverNow: "2026-12-09T07:00:00+03:00",
      workedSeconds: 0,
      sessionStartedAt: null,
      actionTimes: {},
    };
    postAttendanceHandler = (payload) => {
      attendanceFixture = {
        ...attendanceFixture,
        status: "working",
        allowedActions: ["break_start", "check_out"],
        actionTimes: { check_in: "2026-12-09T07:00:10+03:00" },
        currentSession: {
          id: 102,
          shiftDate: "2026-12-09",
          checkInAt: "2026-12-09T07:00:10+03:00",
          windowEndAt: "2026-12-09T22:00:10+03:00",
          sessionStatus: "open",
          incomplete: true,
          gpsAccuracyEnforced: true,
          gpsAccuracyThresholdMeters: 180,
        },
      };
      return { status: 200, body: { ok: true, accuracy: payload.accuracy } };
    };
    await openDashboard(390, 844);
    await wait("!document.querySelector('.action-check_in button').disabled");
    const newSessionLayout = await inspectLayout(390);
    verify(
      "new geofenced daily session displays 180m badge",
      newSessionLayout.badgeText === "دقة GPS ≤ 180 م",
      `got "${newSessionLayout.badgeText}"`,
    );
    await installSyntheticGeolocation({
      initialAccuracy: 450,
      watchAccuracies: [310, 140],
      endWatchWithError: false,
    });
    await evaluate("document.querySelector('.action-check_in button').click()");
    await wait("!!document.querySelector('.self-alert-success')");
    verify(
      "improving GPS reading submits check-in with improved 140m accuracy",
      attendancePosts.length === 1 && attendancePosts[0].action === "check_in" && attendancePosts[0].accuracy === 140,
      JSON.stringify(attendancePosts),
    );

    // 3. Grandfathered open session hides badge and allows checkout with weak reading
    attendancePosts.length = 0;
    attendanceFixture = {
      events: [],
      status: "working",
      month: "2026-12",
      daysPresent: 5,
      currentSession: {
        id: 103,
        shiftDate: "2026-12-09",
        checkInAt: "2026-12-09T07:00:00+03:00",
        windowEndAt: "2026-12-09T22:00:00+03:00",
        sessionStatus: "open",
        incomplete: true,
        gpsAccuracyEnforced: false,
        gpsAccuracyThresholdMeters: 200,
      },
      activeShift: null,
      withinShiftWindow: true,
      allowedActions: ["break_start", "check_out"],
      policy: makeBasePolicy(100),
      serverNow: "2026-12-09T15:00:00+03:00",
      workedSeconds: 28800,
      sessionStartedAt: "2026-12-09T07:00:00+03:00",
      actionTimes: { check_in: "2026-12-09T07:00:00+03:00" },
    };
    postAttendanceHandler = () => ({ status: 200, body: { ok: true } });
    await openDashboard(390, 844);
    await wait("!document.querySelector('.action-check_out button').disabled");
    const grandfatheredLayout = await inspectLayout(390);
    verify(
      "grandfathered open session hides GPS accuracy badge",
      grandfatheredLayout.badgeText === null,
      `got "${grandfatheredLayout.badgeText}"`,
    );
    await installSyntheticGeolocation({
      initialAccuracy: 500,
      watchAccuracies: [],
      endWatchWithError: false,
    });
    await evaluate("document.querySelector('.action-check_out button').click()");
    await wait("!!document.querySelector('.self-alert-success')");
    verify(
      "grandfathered open session submits weak 500m checkout without client block",
      attendancePosts.length === 1 && attendancePosts[0].action === "check_out" && attendancePosts[0].accuracy === 500,
      JSON.stringify(attendancePosts),
    );

    // 4. Server-side 403 LOW_LOCATION_ACCURACY also displays alert and leaves action times unchanged
    attendancePosts.length = 0;
    attendanceFixture = {
      events: [],
      status: "out",
      month: "2026-12",
      daysPresent: 5,
      currentSession: null,
      activeShift: null,
      withinShiftWindow: true,
      allowedActions: ["check_in"],
      policy: makeBasePolicy(180),
      serverNow: "2026-12-09T07:00:00+03:00",
      workedSeconds: 0,
      sessionStartedAt: null,
      actionTimes: {},
    };
    postAttendanceHandler = () => ({
      status: 403,
      body: {
        code: "LOW_LOCATION_ACCURACY",
        message: "لم تُسجّل الحركة لأن الخادم رفض دقة الموقع (180 متر أو أفضل).",
      },
    });
    await openDashboard(390, 844);
    await wait("!document.querySelector('.action-check_in button').disabled");
    const beforeServerReject = await inspectLayout(390);
    await installSyntheticGeolocation({ initialAccuracy: 120, watchAccuracies: [], endWatchWithError: false });
    await evaluate("document.querySelector('.action-check_in button').click()");
    await wait("!!document.querySelector('.self-alert-error')");
    await wait("!document.querySelector('.action-check_in button').disabled");
    const afterServerReject = await inspectLayout(390);
    verify(
      "server 403 LOW_LOCATION_ACCURACY shows effective threshold title and keeps action times unchanged",
      afterServerReject.alertTitleText === "دقة الموقع المطلوبة 180 متر أو أفضل"
        && JSON.stringify(afterServerReject.actionTimes) === JSON.stringify(beforeServerReject.actionTimes)
        && afterServerReject.actionTimes[0] === "—",
      JSON.stringify({ title: afterServerReject.alertTitleText, times: afterServerReject.actionTimes }),
    );

    assert.deepEqual(leakedAPI, [], `Leaked API requests: ${leakedAPI.join(", ")}`);
    assert.deepEqual(errors, [], `Runtime errors: ${errors.join("; ")}`);
    console.log(`ALL ${checks} CHECKS PASSED`);
  } finally {
    ws?.close();
    chrome.kill("SIGKILL");
    server.close();
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
})().catch((error) => {
  console.error("FAIL", error);
  process.exit(1);
});
