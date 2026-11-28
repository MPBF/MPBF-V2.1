/**
 * Built NotificationsPage in Chromium, not static markup or a replacement component.
 * Passwords, sessions and permission checks use server/auth.ts, against disposable PG.
 * Only domain read responses are synthetic. No app server, workers or providers start.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import session from "express-session";
import bcrypt from "bcrypt";
import { Pool } from "pg";
import { getTableConfig } from "drizzle-orm/pg-core";
import { users, roles, system_settings } from "../shared/schema";
import { authenticate, populateUser, enforcePasswordChange, requireAnyPermission } from "../server/auth";
import { WHATSAPP_PERMISSIONS } from "../shared/internal-notifications";
const { openBrowser } = require("./helpers/isolated-browser.cjs");

jest.mock("../server/db", () => {
  const socket = process.env.NOTIFICATIONS_TEST_SOCKET;
  // Ordinary npm test must never try to connect to any application database.
  if (!socket) return { pool: {}, db: {} };
  if (!/^\/tmp\/notifications-test-[\w-]+$/.test(socket))
    throw new Error("Run the disposable PostgreSQL wrapper; live DB access is forbidden");
  const { Pool } = require("pg");
  const { drizzle } = require("drizzle-orm/node-postgres");
  const pool = new Pool({ host: socket, database: "postgres", user: "runner", max: 4 });
  return { pool, db: drizzle(pool) };
});

const panel = 'section[aria-labelledby="attendance-readiness-title"]';
const dateInput = "#attendance-readiness-date", searchInput = "#attendance-readiness-search";
const refresh = `${panel} > button`, previous = `${panel} .notify-pagination button:first-child`;
const next = `${panel} .notify-pagination button:last-child`;
const records = Array.from({ length: 52 }, (_, n) => ({
  user_id: n + 100, name: `Synthetic Worker ${String(n + 1).padStart(2, "0")}`,
  name_ar: `موظف اصطناعي ${String(n + 1).padStart(2, "0")}`,
  assignment_id: n + 1, shift_date: "2026-11-12", kind: "end",
  event_at: "2026-11-13T00:00:00Z", reasons: n % 2 ? ["consent_missing"] : [],
  message_status: n % 3 ? null : "queued",
}));
const original = JSON.stringify(records);
const copy = {
  en: { loading: "Loading readiness…", empty: "No matching employees.", date: "Choose a date to preview.",
    error: "Could not load attendance readiness.", name: "Synthetic Worker 01" },
  ar: { loading: "جارٍ تحميل الجاهزية…", empty: "لا يوجد موظفون مطابقون.", date: "اختر تاريخًا لعرض المعاينة.",
    error: "تعذر تحميل جاهزية الحضور.", name: "موظف اصطناعي 01" },
};
type Held = { res: express.Response; data: unknown; url: string };

(process.env.NOTIFICATIONS_TEST_SOCKET ? describe : describe.skip)("isolated attendance readiness browser", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>, origin: string, pool: Pool;
  let held: Held[] = [], mode: "normal" | "hold" | "error" | "forbidden" = "normal", revision = 0;
  const requests: { path: string; method: string; query: Record<string, unknown>; user?: string }[] = [];
  const violations: string[] = [];
  const browserErrors: string[] = [];
  let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
  let databaseSnapshot: unknown;
  const release = (item: Held, status = 200) => item.res.status(status).json(status === 200 ? item.data : { message: "Synthetic failure" });
  const until = async (condition: () => boolean) => {
    const deadline = Date.now() + 10000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for synthetic request");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const releaseReceived = async (item: Held, status = 200) => {
    const start = browser!.completed.length;
    release(item, status);
    await until(() => browser!.completed.slice(start).some((r: { url: string; status: number }) =>
      r.url === `${origin}${item.url}` && r.status === status));
    // A server write or a response header is not evidence React consumed the body.
    await browser!.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  };
  const reads = () => requests.filter(r => r.path === "/notifications/attendance/readiness");
  const text = () => browser!.evaluate(`document.querySelector(${JSON.stringify(panel)})?.innerText||""`);
  const waitText = (value: string) => browser!.wait(`document.querySelector(${JSON.stringify(panel)})?.innerText.includes(${JSON.stringify(value)})`);
  const rows = () => browser!.evaluate(`document.querySelectorAll('${panel} tbody tr').length`);
  const ready = async (count = 25) => {
    await browser!.wait(`document.querySelectorAll('${panel} tbody tr').length===${count}&&!document.querySelector('${panel} [role=status]')`);
  };
  const disabled = (selector: string) => browser!.evaluate(`document.querySelector(${JSON.stringify(selector)})?.disabled`);
  const readQuery = () => reads().at(-1)!.query;

  beforeAll(async () => {
    pool = (await import("../server/db")).pool as unknown as Pool;
    // Build just the auth tables from the actual Drizzle column definitions.
    // Nullable test columns avoid copying unrelated application migrations.
    for (const table of [roles, users, system_settings]) {
      const config = getTableConfig(table);
      await pool.query(`CREATE TABLE "${config.name}" (${config.columns.map(c => `"${c.name}" ${c.getSQLType()}`).join(",")})`);
    }
    const hash = await bcrypt.hash("synthetic-browser-password", 4);
    for (const [id, grants] of [[1, ["view_alerts"]], [2, ["view_notifications"]], [3, ["view_user_dashboard"]]] as const) {
      await pool.query("INSERT INTO roles(id,name,permissions) VALUES($1,$2,$3)", [id, `Synthetic ${id}`, JSON.stringify(grants)]);
      await pool.query("INSERT INTO system_settings(setting_key,setting_value) VALUES($1,$2)",
        [`production_role_binding:${id}`, JSON.stringify({ mode: "general", stages: [] })]);
      for (const lang of ["ar", "en"]) {
        await pool.query(`INSERT INTO users(id,username,password,status,role_id,preferred_language,must_change_password)
          VALUES($1,$2,$3,'active',$4,$5,false)`, [id * 10 + (lang === "en" ? 1 : 0), `synthetic-${id}-${lang}`, hash, id, lang]);
      }
    }
    databaseSnapshot = await authSnapshot();
    const app = express();
    app.use(express.json());
    app.use(session({ secret: "disposable-browser-session-only", resave: false, saveUninitialized: false,
      name: "plastic-bag-session", cookie: { httpOnly: true, sameSite: "lax" } }));
    app.use("/api", populateUser, enforcePasswordChange);
    app.use("/api", (req, res, next) => {
      requests.push({ path: req.path, method: req.method, query: { ...req.query }, user: req.user?.username ?? undefined });
      // The only permitted write is password login to the in-memory test session.
      if (req.method !== "GET" && !(req.path === "/login" && req.method === "POST")) {
        violations.push(`${req.method} ${req.path}`);
        return res.status(405).json({ message: "Mutations forbidden by isolated test" });
      }
      next();
    });
    app.get("/api/me", (req, res) => req.user ? res.json({ user: req.user }) : res.status(401).json({}));
    // Same credential verification and session establishment used by the app login.
    // No injected /me responses, test headers, cookies or client auth overrides.
    app.post("/api/login", async (req, res, next) => {
      try {
        const user = await authenticate(String(req.body.username ?? "").trim(), String(req.body.password ?? ""));
        if (!user) return res.status(401).json({ message: "Invalid synthetic credentials" });
        req.session.userId = user.id;
        req.session.save(error => error ? next(error) : res.json({ success: true, user }));
      } catch (error) { next(error); }
    });
    app.get("/api/public-branding", (_req, res) => res.json({}));
    app.use("/api/notifications", requireAnyPermission("view_notifications", ...WHATSAPP_PERMISSIONS));
    app.get("/api/notifications/internal/unread-count", (_req, res) => res.json({ count: 0 }));
    app.get("/api/notifications/internal", (_req, res) => res.json({ rows: [], total: 0 }));
    app.use("/api/notifications", requireAnyPermission(...WHATSAPP_PERMISSIONS));
    app.get("/api/notifications/overview", (_req, res) => res.json({ counts: {}, total: 0, opted_in_users: 0, approved_templates: 0, channels: { whatsapp: false } }));
    app.get("/api/notifications/settings", (_req, res) => res.json({ enabled: false }));
    app.get("/api/notifications/templates", (_req, res) => res.json([]));
    app.get("/api/notifications/attendance", (_req, res) => res.json({ enabled: false, confirmations: false,
      reminders: false, start_minutes: 30, end_minutes: 15, check_in_template: null, check_out_template: null,
      start_template: null, end_template: null }));
    app.get("/api/notifications/attendance/readiness", (req, res) => {
      const search = String(req.query.search || ""), offset = Number(req.query.offset), limit = Number(req.query.limit);
      const filtered = records.filter(row => `${row.name} ${row.name_ar}`.includes(search));
      const data = { date: req.query.date, evaluated_at: "2026-11-12T12:00:00Z", total: filtered.length,
        rows: filtered.slice(offset, offset + limit).map(row => ({ ...row, shift_date: req.query.date,
          name: revision ? `${row.name} revised` : row.name, name_ar: revision ? `${row.name_ar} محدث` : row.name_ar })) };
      if (mode === "hold") { held.push({ res, data, url: req.originalUrl }); return; }
      if (mode !== "normal") { res.status(mode === "forbidden" ? 403 : 500).json({ message: "Synthetic failure" }); return; }
      res.json(data);
    });
    app.use("/api", (req, res) => { violations.push(`Unlisted API: ${req.method} ${req.path}`); res.status(500).json({}); });
    app.use(express.static("dist/public"));
    app.get("*", (_req, res) => res.sendFile("index.html", { root: "dist/public" }));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    console.info(`Isolated browser fixture: ${origin}`);
  }, 30000);

  afterAll(async () => {
    for (const item of held.splice(0)) if (!item.res.writableEnded) release(item);
    await browser?.close();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await pool?.end();
  });
  afterEach(async () => {
    for (const item of held.splice(0)) if (!item.res.writableEnded) release(item);
    await browser?.close(); browser = undefined;
  });

  async function login(role: number, lang: "ar" | "en", mobile: boolean) {
    mode = "normal"; revision = 0; held = [];
    browser = await openBrowser(origin, mobile ? 390 : 1365, mobile ? 844 : 900);
    await browser!.navigate(`${origin}/notifications`);
    await browser!.wait("!!document.querySelector('#login-username')");
    expect(await browser!.evaluate("!!document.querySelector('#attendance-readiness-title')")).toBe(false);
    // Negative credential check goes through the real bcrypt verifier too.
    await browser!.fill("#login-username", `synthetic-${role}-${lang}`);
    await browser!.fill("#login-password", "wrong-password");
    await browser!.click(".login-redesign__form button[type=submit]");
    await browser!.wait("!!document.querySelector('.login-redesign__form [role=alert]')");
    expect(await browser!.evaluate("!!document.querySelector('#login-username')")).toBe(true);
    await browser!.fill("#login-password", "synthetic-browser-password");
    await browser!.click(".login-redesign__form button[type=submit]");
    await browser!.wait("!document.querySelector('#login-username')&&!!document.querySelector('.shell')");
    // Reload proves server-resolved cookie session, not just onLogin's React state.
    await browser!.evaluate("window.__oldAttendanceDocument=true");
    await browser!.navigate(`${origin}/notifications`);
    await browser!.wait("!window.__oldAttendanceDocument&&!document.querySelector('#login-username')&&!!document.querySelector('.shell')");
  }
  async function authSnapshot() {
    return Promise.all(["users", "roles", "system_settings"].map(async table =>
      (await pool.query(`SELECT * FROM ${table} ORDER BY ${table === "system_settings" ? "setting_key" : "id"}`)).rows));
  }
  async function finish() {
    browserErrors.push(...browser!.errors);
    // External resources may be attempted by global CSS, but are never allowed through.
    expect(browser!.blocked.some((url: string) => /graph\.facebook|whatsapp|twilio/i.test(url))).toBe(false);
    await browser!.close(); browser = undefined;
  }

  it.each([["en", false], ["ar", false], ["en", true], ["ar", true]] as const)(
    "%s / mobile=%s: filters, pagination, refresh, races, localized loading/errors", async (lang, mobile) => {
      const c = copy[lang];
      await login(1, lang, mobile); // Minimum read grant, never admin.
      await browser!.wait("!!document.querySelector('#notify-tab-attendance')");
      mode = "hold";
      await browser!.click("#notify-tab-attendance");
      await until(() => held.length === 1);
      await waitText(c.loading);
      expect(await disabled(refresh)).toBe(true);
      expect(await rows()).toBe(0);
      release(held.shift()!); mode = "normal";
      await ready(); await waitText(c.name);
      expect(await disabled(previous)).toBe(true);
      expect(await disabled(next)).toBe(false);
      expect(await text()).toContain(lang === "en" ? "not proof of sending" : "لا يثبت الإرسال");
      expect(await browser!.evaluate("document.documentElement.dir")).toBe(lang === "ar" ? "rtl" : "ltr");
      if (lang === "en") expect(await text()).not.toMatch(/[\u0600-\u06ff]/);
      // Real pointer navigation through 25 + 25 + 2 employees.
      await browser!.click(next); await ready();
      expect(readQuery().offset).toBe("25");
      await browser!.click(next); await ready(2);
      expect(readQuery().offset).toBe("50"); expect(await disabled(next)).toBe(true);
      await browser!.click(previous); await ready();
      expect(readQuery().offset).toBe("25");
      await browser!.date(dateInput, "2026-11-11"); await ready();
      expect(readQuery()).toEqual({ date: "2026-11-11", search: "", limit: "25", offset: "0" });
      await browser!.click(next); await ready();
      const query = lang === "en" ? "Worker 01" : "اصطناعي 01";
      await browser!.fill(searchInput, query); await ready(1);
      expect(readQuery()).toEqual({ date: "2026-11-11", search: query, limit: "25", offset: "0" });
      expect(await disabled(previous)).toBe(true); expect(await disabled(next)).toBe(true);
      const specialSearch = lang === "ar" ? "تجريبي & +%?" : "Synthetic & +%?";
      await browser!.fill(searchInput, specialSearch); await waitText(c.empty);
      expect(readQuery().search).toBe(specialSearch);
      expect(await rows()).toBe(0);
      await browser!.fill(searchInput, ""); await ready();
      revision = 1;
      const refreshStart = reads().length;
      await browser!.click(refresh); await waitText(lang === "en" ? "revised" : "محدث");
      expect(reads()).toHaveLength(refreshStart + 1);
      expect(readQuery()).toEqual({ date: "2026-11-11", search: "", limit: "25", offset: "0" });
      // A pending obsolete response must not replace newer rows (or clear loading).
      mode = "hold";
      await browser!.fill(searchInput, "Worker 02"); await until(() => held.length === 1);
      const stale = held.shift()!;
      await browser!.fill(searchInput, "Worker 03"); await until(() => held.length === 1);
      const current = held.shift()!;
      await releaseReceived(stale); await waitText(c.loading);
      expect(await rows()).toBe(0);
      await releaseReceived(current); mode = "normal"; await ready(1);
      expect(await text()).toContain(lang === "en" ? "Worker 03" : "اصطناعي 03");
      // Older success arriving after a newer success cannot replace the new name.
      mode = "hold";
      await browser!.fill(searchInput, "Worker 04"); await until(() => held.length === 1);
      const olderSuccess = held.shift()!;
      await browser!.fill(searchInput, "Worker 05"); await until(() => held.length === 1);
      await releaseReceived(held.shift()!); await ready(1);
      await releaseReceived(olderSuccess);
      expect(await text()).toContain(lang === "en" ? "Worker 05" : "اصطناعي 05");
      expect(await text()).not.toContain(lang === "en" ? "Worker 04" : "اصطناعي 04");
      // New success first, then stale error: current rows/error state must survive.
      mode = "hold";
      await browser!.date(dateInput, "2026-11-10"); await until(() => held.length === 1);
      const oldDate = held.shift()!;
      await browser!.date(dateInput, "2026-11-09"); await until(() => held.length === 1);
      await releaseReceived(held.shift()!); await ready(1);
      await releaseReceived(oldDate, 500); mode = "normal";
      await browser!.wait(`!document.querySelector('${panel} [role=alert]')&&!document.querySelector('${panel} [role=status]')`);
      // Explicit current 500 and expired-permission 403, then recover using refresh.
      for (const failure of ["error", "forbidden"] as const) {
        mode = failure;
        await browser!.click(refresh); await waitText(c.error);
        expect(await rows()).toBe(0); expect(await disabled(refresh)).toBe(false);
        if (lang === "en") expect(await text()).not.toMatch(/[\u0600-\u06ff]/);
        mode = "normal"; await browser!.click(refresh); await ready(1);
      }
      const beforeClear = reads().length;
      await browser!.date(dateInput, ""); await waitText(c.date);
      expect(await disabled(refresh)).toBe(true); expect(await rows()).toBe(0);
      await new Promise(resolve => setTimeout(resolve, 350));
      expect(reads()).toHaveLength(beforeClear);
      await browser!.date(dateInput, "2026-11-12"); await ready(1);
      // Mobile controls remain in viewport and the wide table scrolls internally.
      if (mobile) expect(await browser!.evaluate(`(()=>{
        const selectors=['${dateInput}','${searchInput}','${refresh}'];
        return selectors.every(s=>{const r=document.querySelector(s).getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1})
          &&document.documentElement.scrollWidth<=innerWidth+1;
      })()`)).toBe(true);
      // Unmount with a pending request: resolving it must not remount stale rows.
      mode = "hold";
      await browser!.click(refresh); await until(() => held.length === 1);
      const unmounted = held.shift()!;
      await browser!.click("#notify-tab-internal");
      await browser!.wait("!!document.querySelector('#notify-panel-internal')&&!document.querySelector('#attendance-readiness-title')");
      await releaseReceived(unmounted);
      expect(await browser!.evaluate("!!document.querySelector('#attendance-readiness-title')")).toBe(false);
      mode = "normal";
      await browser!.click("#notify-tab-attendance"); await ready();
      await finish();
    }, 90000);

  it.each(["en", "ar"] as const)("%s: unauthorized accounts never mount or request readiness", async lang => {
    for (const role of [2, 3]) {
      const start = reads().length;
      await login(role, lang, true);
      await browser!.wait(role === 2 ? "!!document.querySelector('#notify-tab-internal')" : "!!document.querySelector('.empty[role=alert]')");
      expect(await browser!.evaluate("!!document.querySelector('#notify-tab-attendance, #attendance-readiness-title')")).toBe(false);
      // Direct API access still goes through actual session population + permission middleware.
      expect(await browser!.evaluate("fetch('/api/notifications/attendance/readiness?date=2026-11-12').then(r=>r.status)")).toBe(403);
      expect(reads().length - start).toBe(1); // Only the intentional direct-API negative check.
      await finish();
    }
  }, 90000);

  it("leaves synthetic employees unchanged and makes no domain writes or unexpected API calls", async () => {
    expect(violations).toEqual([]);
    expect(browserErrors).toEqual([]);
    expect(JSON.stringify(records)).toBe(original);
    expect(await authSnapshot()).toEqual(databaseSnapshot);
    expect(requests.filter(r => r.method !== "GET").every(r => r.path === "/login" && r.method === "POST")).toBe(true);
    expect(reads().some(r => r.user?.startsWith("synthetic-1-"))).toBe(true);
  });
});
