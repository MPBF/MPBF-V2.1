import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import express from "express";

import { createLegacyDomainRedirect } from "../middleware/legacy-domain-redirect";

function requestWithHost(
  port: number,
  options: { method?: string; path: string; host?: string; forwardedHost?: string },
): Promise<{ statusCode: number; location?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.host) headers.host = options.host;
    if (options.forwardedHost) headers["x-forwarded-host"] = options.forwardedHost;

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: options.path,
        method: options.method ?? "GET",
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            location: res.headers.location,
            body,
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("legacy domain redirect middleware", () => {
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    const app = express();
    app.set("trust proxy", 1);
    app.use(createLegacyDomainRedirect({ canonicalBaseUrl: "https://v2.mpbf.net" }));
    app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
    app.all("*", (req, res) => res.json({ ok: true, path: req.originalUrl, method: req.method }));

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  test("permanently redirects GET requests from m.modplastic.com preserving path and query", async () => {
    const res = await requestWithHost(port, {
      method: "GET",
      path: "/orders?status=open&page=2",
      host: "m.modplastic.com",
    });
    expect(res.statusCode).toBe(301);
    expect(res.location).toBe("https://v2.mpbf.net/orders?status=open&page=2");
  });

  test("permanently redirects HEAD requests with 301", async () => {
    const res = await requestWithHost(port, {
      method: "HEAD",
      path: "/login",
      host: "m.modplastic.com",
    });
    expect(res.statusCode).toBe(301);
    expect(res.location).toBe("https://v2.mpbf.net/login");
  });

  test("uses 308 for non-GET/HEAD requests to preserve method and body", async () => {
    const res = await requestWithHost(port, {
      method: "POST",
      path: "/api/orders",
      host: "m.modplastic.com",
    });
    expect(res.statusCode).toBe(308);
    expect(res.location).toBe("https://v2.mpbf.net/api/orders");
  });

  test("handles uppercase host, trailing dot, and X-Forwarded-Host behind proxy", async () => {
    const res1 = await requestWithHost(port, {
      path: "/dashboard",
      host: "M.MODPLASTIC.COM.",
    });
    expect(res1.statusCode).toBe(301);
    expect(res1.location).toBe("https://v2.mpbf.net/dashboard");

    const res2 = await requestWithHost(port, {
      path: "/warehouse",
      forwardedHost: "m.modplastic.com",
    });
    expect(res2.statusCode).toBe(301);
    expect(res2.location).toBe("https://v2.mpbf.net/warehouse");
  });

  test("does not redirect /api/health checks on the legacy domain", async () => {
    const res = await requestWithHost(port, {
      path: "/api/health",
      host: "m.modplastic.com",
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "ok" });
  });

  test.each(["v2.mpbf.net", "modern-mps-remix-2026.replit.app", "127.0.0.1"])(
    "passes through requests for non-legacy host %s",
    async (host) => {
      const res = await requestWithHost(port, {
        path: "/orders",
        host,
      });
      expect(res.statusCode).toBe(200);
      expect(res.location).toBeUndefined();
      expect(JSON.parse(res.body)).toEqual({ ok: true, path: "/orders", method: "GET" });
    },
  );

  test("prevents protocol-relative open redirects", async () => {
    const res = await requestWithHost(port, {
      path: "//evil.example/phish",
      host: "m.modplastic.com",
    });
    expect(res.statusCode).toBe(301);
    expect(res.location).toBe("https://v2.mpbf.net/evil.example/phish");
  });

  test("guards against redirect loops when canonicalBaseUrl matches the legacy host", async () => {
    const loopApp = express();
    loopApp.set("trust proxy", 1);
    loopApp.use(createLegacyDomainRedirect({ canonicalBaseUrl: "https://m.modplastic.com" }));
    loopApp.get("/orders", (_req, res) => res.json({ ok: true }));

    const loopServer = http.createServer(loopApp);
    await new Promise<void>((resolve) => loopServer.listen(0, "127.0.0.1", resolve));
    const loopPort = (loopServer.address() as AddressInfo).port;
    try {
      const res = await requestWithHost(loopPort, {
        path: "/orders",
        host: "m.modplastic.com",
      });
      expect(res.statusCode).toBe(200);
      expect(res.location).toBeUndefined();
    } finally {
      loopServer.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        loopServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
