import http from "node:http";

import connectPgSimple from "connect-pg-simple";
import express from "express";
import session from "express-session";

import { enforcePasswordChange, populateUser } from "./auth";
import { pool, sessionPool } from "./db";
import api from "./routes";
import { serveStatic, setupVite } from "./vite";
import { createWhatsAppWebhook, startNotificationWorker } from "./notifications/delivery";
import { startAttendanceNotificationWorker } from "./notifications/attendance";
import { createWhatsAppBridge, startWhatsAppArchiveWorker } from "./notifications/bridge";
import type { Database } from "./integrations/common";
import { apiErrorHandler } from "./middleware/api-error-handler";
import { logSafeError } from "./utils/safe-error-log";
import { startAttendanceSessionExpiry } from "./attendance-session-expiry";
import { assertAttendanceReleaseReady } from "./attendance-release-readiness";

const app = express();
const isProduction = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT || 5000);

app.disable("x-powered-by");
app.set("trust proxy", 1);
// Meta signatures cover the exact incoming bytes; never parse JSON first.
app.use("/api/notifications/webhook", express.raw({ type: "application/json", limit: "256kb" }),
  createWhatsAppWebhook(pool as unknown as Database));
app.use((req, res, next) => {
  if (/^\/shared\/orders\/[^/]+\/print\/?$/.test(req.path)) {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet" });
  }
  next();
});
app.use("/api/customer-products", express.json({ limit: "16mb" }));
app.use("/api/orders", express.json({ limit: "16mb" }));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: false, limit: "10mb" }));
app.use("/api/notifications/bridge",createWhatsAppBridge(pool as unknown as Database));

const PgSession = connectPgSimple(session);
const sessionStore = new PgSession({
  pool: sessionPool as any,
  tableName: "sessions",
  createTableIfMissing: false,
  pruneSessionInterval: 60 * 60,
});

app.use(
  session({
    store: sessionStore,
    secret: process.env.SESSION_SECRET || (isProduction ? (() => { throw new Error("SESSION_SECRET must be set in production"); })() : "development-session-secret"),
    name: "plastic-bag-session",
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: isProduction,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    },
  }),
);

app.use("/api", populateUser);
app.use("/api", enforcePasswordChange);
app.use("/api", api);
app.use("/api", (_req, res) => res.status(404).json({ message: "المسار غير موجود" }));

app.use(apiErrorHandler);

async function start() {
  if (isProduction) await assertAttendanceReleaseReady();
  const server = http.createServer(app);
  if (!isProduction) await setupVite(app, server);
  else serveStatic(app);
  server.listen(port, "0.0.0.0", () => {
    console.log(`Minimal ERP server listening on 0.0.0.0:${port}`);
  });
  const stopNotifications = startNotificationWorker(pool as unknown as Database);
  const stopAttendanceNotifications = startAttendanceNotificationWorker(pool as unknown as Database);
  const stopWhatsAppArchive = startWhatsAppArchiveWorker(pool as unknown as Database);
  const stopAttendanceExpiry = startAttendanceSessionExpiry();
  server.once("close", stopNotifications);
  server.once("close", stopAttendanceNotifications);
  server.once("close", stopWhatsAppArchive);
  server.once("close", stopAttendanceExpiry);
}

void start().catch((error) => {
  logSafeError(error, "server_start_error");
  void pool.end();
  void sessionPool.end();
  process.exitCode = 1;
});
