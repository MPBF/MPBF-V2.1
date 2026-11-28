import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createHmac } from "node:crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { encryptCredential } from "../server/integrations/security";
import type { Database } from "../server/integrations/common";
import { environmentAppSecret, hasAppSecret, resolveAppSecret } from "../server/notifications/app-secret";
import { createWhatsAppWebhook } from "../server/notifications/delivery";
import { settingsView } from "../server/notifications/service";

jest.mock("../server/db", () => ({ pool: {} }));

const projectSecret = "fixture-meta-project-secret-123456";
const storedSecret = "fixture-legacy-app-secret-123456";
const sessionKey = "fixture-session-encryption-key-123456";

describe("server-side WhatsApp app secret source", () => {
  beforeEach(() => {
    // Synthetic process environment: never read or depend on real credentials.
    jest.replaceProperty(process, "env", { META_APP_SECRET: projectSecret, SESSION_SECRET: sessionKey });
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it("uses the project secret before legacy settings, without decrypting old credentials", () => {
    expect(resolveAppSecret({ app_secret_ciphertext: "undecryptable-old-value" })).toBe(projectSecret);
    expect(hasAppSecret({ app_secret_ciphertext: null })).toBe(true);
  });

  it("returns only presence and source, without enabling sending or revealing credentials", () => {
    const settings = { enabled: false, app_secret_ciphertext: null, verify_token_ciphertext: null };
    const view = settingsView(settings);
    expect(view).toMatchObject({ has_app_secret: true, app_secret_source: "environment", enabled: false, has_verify_token: false });
    expect(JSON.stringify(view)).not.toContain(projectSecret);
    expect(settings).toEqual({ enabled: false, app_secret_ciphertext: null, verify_token_ciphertext: null });
  });

  it("preserves encrypted legacy configuration when the project secret is absent", () => {
    jest.replaceProperty(process, "env", { SESSION_SECRET: sessionKey });
    const settings = { app_secret_ciphertext: encryptCredential(storedSecret, "whatsapp:app_secret") };
    expect(resolveAppSecret(settings)).toBe(storedSecret);
    expect(settingsView(settings)).toMatchObject({ has_app_secret: true, app_secret_source: "settings" });
    expect(JSON.stringify(settingsView(settings))).not.toContain(storedSecret);
  });

  it("reports missing configuration honestly", () => {
    jest.replaceProperty(process, "env", {});
    expect(environmentAppSecret()).toBeNull();
    expect(resolveAppSecret({})).toBeNull();
    expect(settingsView({})).toMatchObject({ has_app_secret: false, app_secret_source: null });
  });

  it("fails closed with a safe error instead of silently using an old secret", () => {
    jest.replaceProperty(process, "env", { META_APP_SECRET: "short-fixture" });
    expect(() => resolveAppSecret({ app_secret_ciphertext: "legacy-value" })).toThrow("META_APP_SECRET");
    try { environmentAppSecret(); } catch (error) {
      expect(String(error)).not.toContain("short-fixture");
    }
  });

  async function webhook(signatureSecret: string | null, settings: Record<string, unknown> = {}) {
    const query = jest.fn(async (_text: string) => ({ rows: [{ app_secret_ciphertext: null, ...settings }] }));
    const db = { query } as unknown as Database;
    const app = express();
    app.use(express.raw({ type: "application/json" }));
    app.use(createWhatsAppWebhook(db));
    app.use((error: any, _req: any, res: any, _next: any) =>
      res.status(error.status ?? 500).json({ message: error.message }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const body = '{"object":"fixture-only"}';
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
        method: "POST", headers: { "Content-Type": "application/json", Connection: "close",
          ...(signatureSecret ? { "X-Hub-Signature-256": `sha256=${createHmac("sha256", signatureSecret).update(body).digest("hex")}` } : {}) },
        body,
      });
      return { status: response.status, body: await response.json(), query };
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  it("accepts valid signatures using only the project secret, with no configuration writes", async () => {
    const response = await webhook(projectSecret);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true });
    expect(response.query).toHaveBeenCalledTimes(1);
    expect(response.query.mock.calls[0][0]).toMatch(/^SELECT/);
    expect(JSON.stringify(response.body)).not.toContain(projectSecret);
  });

  it("rejects missing signatures and the superseded stored secret", async () => {
    expect((await webhook(null)).status).toBe(403);
    expect((await webhook(storedSecret, { app_secret_ciphertext: "old-value" })).status).toBe(403);
  });

  it("continues accepting legacy signatures when no environment secret is configured", async () => {
    jest.replaceProperty(process, "env", { SESSION_SECRET: sessionKey });
    expect((await webhook(storedSecret, { app_secret_ciphertext: encryptCredential(storedSecret, "whatsapp:app_secret") })).status).toBe(200);
  });
});
