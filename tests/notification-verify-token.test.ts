import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import express from "express";
import type { AddressInfo } from "node:net";
import { encryptCredential } from "../server/integrations/security";
import { environmentVerifyToken, hasVerifyToken, resolveVerifyToken } from "../server/notifications/verify-token";
import { settingsView } from "../server/notifications/service";
import { createWhatsAppWebhook } from "../server/notifications/delivery";
import type { Database } from "../server/integrations/common";

jest.mock("../server/db", () => ({ pool: {} }));
const token = "fixture-project-verification-token";
const legacy = "fixture-legacy-verification-token";
const session = "fixture-session-encryption-key";
beforeEach(() => {
  jest.replaceProperty(process, "env", { META_VERIFY_TOKEN: token, SESSION_SECRET: session });
});
afterEach(() => { jest.restoreAllMocks(); });

it("prioritizes the project token and exposes metadata only", () => {
  const settings = { verify_token_ciphertext: "unreadable-legacy" };
  expect(resolveVerifyToken(settings)).toBe(token);
  expect(hasVerifyToken(settings)).toBe(true);
  expect(settingsView(settings)).toMatchObject({ has_verify_token: true, verify_token_source: "environment" });
  expect(JSON.stringify(settingsView(settings))).not.toContain(token);
  expect(settings.verify_token_ciphertext).toBe("unreadable-legacy");
});

it("preserves encrypted legacy settings when the environment token is absent", () => {
  jest.replaceProperty(process, "env", { SESSION_SECRET: session });
  const settings = { verify_token_ciphertext: encryptCredential(legacy, "whatsapp:verify_token") };
  expect(resolveVerifyToken(settings)).toBe(legacy);
  expect(settingsView(settings)).toMatchObject({ has_verify_token: true, verify_token_source: "settings" });
});

it("reports missing configuration and rejects malformed environment tokens without falling back", () => {
  jest.replaceProperty(process, "env", {});
  expect(environmentVerifyToken()).toBeNull();
  expect(resolveVerifyToken({})).toBeNull();
  expect(hasVerifyToken({})).toBe(false);
  for (const value of ["too-short", "x".repeat(501)]) {
    jest.replaceProperty(process, "env", { META_VERIFY_TOKEN: value });
    expect(() => resolveVerifyToken({ verify_token_ciphertext: "legacy" })).toThrow("META_VERIFY_TOKEN");
  }
});

async function verify(supplied: string | null, mode = "subscribe", ciphertext: string | null = null) {
  const query = jest.fn(async (_sql: string) => ({ rows: [{ verify_token_ciphertext: ciphertext }] }));
  const app = express();
  app.use(createWhatsAppWebhook({ query } as unknown as Database));
  app.use((err: any, _req: any, res: any, _next: any) => res.status(err.status ?? 500).json({ message: err.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  try {
    const params = new URLSearchParams({ "hub.mode": mode, "hub.challenge": "fixture-challenge" });
    if (supplied !== null) params.set("hub.verify_token", supplied);
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/?${params}`, {
      headers: { Connection: "close" },
    });
    return { status: response.status, body: await response.text(), query };
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

it("returns the exact challenge using project Secrets with no database writes", async () => {
  const result = await verify(token, "subscribe", "invalid-legacy");
  expect(result.status).toBe(200);
  expect(result.body).toBe("fixture-challenge");
  expect(result.query).toHaveBeenCalledTimes(1);
  expect(result.query.mock.calls[0][0]).toMatch(/^SELECT/);
});

it("rejects absent, incorrect, superseded tokens and incorrect modes", async () => {
  for (const supplied of [null, "incorrect", legacy]) expect((await verify(supplied)).status).toBe(403);
  expect((await verify(token, "other")).status).toBe(403);
});

it("continues verifying the legacy token only when the project token is absent", async () => {
  jest.replaceProperty(process, "env", { SESSION_SECRET: session });
  expect((await verify(legacy, "subscribe", encryptCredential(legacy, "whatsapp:verify_token"))).status).toBe(200);
});
