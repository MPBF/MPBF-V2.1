import http from "node:http";

import connectPgSimple from "connect-pg-simple";
import express from "express";
import session from "express-session";

import { startAttendanceSessionExpiry } from "./attendance-session-expiry";
import { enforcePasswordChange, populateUser } from "./auth";
import { pool, sessionPool } from "./db";
import { closeLegacyPool } from "./legacy-db";
import api from "./routes";
import { serveStatic, setupVite } from "./vite";
import { createWhatsAppWebhook, startNotificationWorker } from "./notifications/delivery";
import { createSmsWebhook } from "./notifications/sms";
import { createWhatsAppBridge, startWhatsAppArchiveWorker } from "./notifications/bridge";
import { createMcpServerRouter } from "./integrations/mcp-server";
import { createErpSyncRouter } from "./erp-sync/routes";
import type { Database } from "./integrations/common";
import { setWebhookDatabase } from "./integrations/events";
import { apiErrorHandler } from "./middleware/api-error-handler";
import { createLegacyDomainRedirect } from "./middleware/legacy-domain-redirect";
import { monitoringMiddleware } from "./monitoring/tracker";
import { logSafeError } from "./utils/safe-error-log";

const app = express();
const isProduction = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT || 5000);

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(createLegacyDomainRedirect());
// Meta signatures cover the exact incoming bytes; never parse JSON first.
app.use("/api/notifications/webhook", express.raw({ type: "application/json", limit: "256kb" }),
  createWhatsAppWebhook(pool as unknown as Database));
app.use("/api/notifications/sms/webhook", express.json({ limit: "256kb" }), express.urlencoded({ extended: false, limit: "256kb" }),
  createSmsWebhook(pool as unknown as Database));
// Key-only, no session; authenticates before reading its own small body.
app.use("/api/integration/v1/erp-sync", createErpSyncRouter(pool as unknown as Database));
app.use("/api/mcp", express.json({ limit: "2mb" }), createMcpServerRouter(pool as unknown as Database));
app.use((req, res, next) => {
  if (/^\/shared\/orders\/[^/]+\/print\/?$/.test(req.path)) {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet" });
  }
  next();
});
app.use("/api/notifications/bridge", express.json({ limit: "2mb" }), createWhatsAppBridge(pool as unknown as Database));
app.use("/api/customer-products", express.json({ limit: "16mb" }));
app.use("/api/studio", express.json({ limit: "16mb" }));
app.use("/api/orders", express.json({ limit: "16mb" }));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: false, limit: "10mb" }));

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

const PgSession = connectPgSimple(session);
const sessionStore = new PgSession({
  pool: sessionPool as any,
  tableName: "sessions",
  createTableIfMissing: false,
  pruneSessionInterval: 60 * 60,
});

const sessionMiddleware = session({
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
});

const PUBLIC_STATELESS_API_PATHS = new Set(["/health", "/public-branding", "/public-studio"]);

if (!isProduction) {
  app.use("/api", (req, res, next) => {
    const startedAt = Date.now();
    res.on("finish", () => {
      const durationMs = Date.now() - startedAt;
      console.log(`${req.method} /api${req.path} ${res.statusCode} ${durationMs}ms`);
    });
    next();
  });
}

app.use("/api", (req, res, next) => {
  if ((req.method === "GET" || req.method === "HEAD") && PUBLIC_STATELESS_API_PATHS.has(req.path)) {
    return next();
  }
  return sessionMiddleware(req, res, next);
});

app.use("/api", populateUser);
app.use("/api", monitoringMiddleware);
app.use("/api", enforcePasswordChange);
app.use("/api", api);
app.use("/api", (_req, res) => res.status(404).json({ message: "المسار غير موجود" }));

// Also track guest/page visits outside /api without touching API routes twice
app.use((req, res, next) => {
  if (req.path.startsWith("/api")) return next();
  return monitoringMiddleware(req, res, next);
});

app.use(apiErrorHandler);

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function start() {
  const server = http.createServer(app);
  if (!isProduction) await setupVite(app, server);
  else serveStatic(app);

  let stopAttendanceExpiry: (() => void) | null = null;
  let stopNotifications: (() => void) | null = null;
  let stopWhatsAppArchive: (() => void) | null = null;
  const stopWorkers = () => {
    stopAttendanceExpiry?.();
    stopAttendanceExpiry = null;
    stopNotifications?.();
    stopNotifications = null;
    stopWhatsAppArchive?.();
    stopWhatsAppArchive = null;
  };
  const closePools = () => Promise.allSettled([pool.end(), sessionPool.end(), closeLegacyPool()]);

  await new Promise<void>((resolve, reject) => {
    const onListenError = (error: Error) => reject(error);
    server.once("error", onListenError);
    server.listen(port, "0.0.0.0", () => {
      server.removeListener("error", onListenError);
      console.log(`Minimal ERP server listening on 0.0.0.0:${port}`);
      resolve();
    });
  });

  server.once("error", (error) => {
    logSafeError(error, "server_start_error");
    stopWorkers();
    void closePools().finally(() => {
      process.exitCode = 1;
    });
  });

  setWebhookDatabase(pool as unknown as Database);
  stopAttendanceExpiry = startAttendanceSessionExpiry();
  stopNotifications = startNotificationWorker(pool as unknown as Database);
  stopWhatsAppArchive = startWhatsAppArchiveWorker(pool as unknown as Database);
  server.once("close", stopWorkers);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopWorkers();
    const forceExit = setTimeout(() => {
      void closePools().finally(() => process.exit(0));
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();
    server.close(() => {
      clearTimeout(forceExit);
      void closePools().finally(() => process.exit(0));
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

void start().catch((error) => {
  logSafeError(error, "server_start_error");
  void Promise.allSettled([pool.end(), sessionPool.end(), closeLegacyPool()]);
  process.exitCode = 1;
});
