import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Database, Queryable } from "../server/integrations/common";
import { createWhatsAppWebhook } from "../server/notifications/delivery";
import type { GraphCall } from "../server/notifications/provider";
import { enqueueMessages, readSettings, syncTemplates } from "../server/notifications/service";

jest.mock("../server/db", () => ({ pool: {} }));

const fixtureSecret = "synthetic-settings-secret-never-expose";
beforeEach(() => {
  // Replace the child test process environment, never use workspace credentials.
  jest.replaceProperty(process, "env", {
    META_VERIFY_TOKEN: fixtureSecret, META_APP_SECRET: fixtureSecret,
    META_ACCESS_TOKEN: fixtureSecret, SESSION_SECRET: fixtureSecret,
  });
});
afterEach(() => { jest.restoreAllMocks(); });

const cases = [
  { name: "missing initialization row", code: null, ar: "صف تهيئة", en: "initialization row is missing" },
  { name: "missing table", code: "42P01", ar: "مخطط", en: "schema is incomplete" },
  { name: "missing column", code: "42703", ar: "مخطط", en: "schema is incomplete" },
];

function fixture(code: string | null) {
  const query = jest.fn<Queryable["query"]>(async sql => {
    if (sql.startsWith("SELECT * FROM notification_settings")) {
      if (code) throw Object.assign(new Error(`driver detail ${fixtureSecret}`), {
        code, detail: fixtureSecret, query: fixtureSecret,
      });
      return { rows: [] };
    }
    if (/^(BEGIN|ROLLBACK)$/.test(sql) || sql.startsWith("SELECT pg_advisory_xact_lock")
      || sql.startsWith("SELECT fingerprint,created_by FROM notification_batches")) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  });
  const release = jest.fn();
  const connect = jest.fn(async () => ({ query, release }));
  return { db: { query, connect } satisfies Database, query, connect, release };
}

function expectSafeFailure(error: any, entry: typeof cases[number]) {
  expect(error.status).toBe(503);
  expect(error.message).toContain(entry.ar);
  expect(error.message_en).toContain(entry.en);
  expect(error.message).toContain("مسؤول مخول");
  expect(error.message_en).toContain("authorized administrator");
  expect(error.message_en).toContain("verify the target database");
  expect(error.message_en).toMatch(/sending state is unchanged/i);
  const exposed = JSON.stringify({ message: error.message, ...error });
  expect(exposed).not.toContain(fixtureSecret);
  expect(exposed).not.toContain("driver detail");
  expect(exposed).not.toContain("ciphertext");
  if (entry.code) {
    expect(error.message_en).toContain("approved migration");
    expect(exposed).not.toContain(entry.code);
  } else {
    expect(error.message_en).toContain("approved data-initialization plan");
    expect(error.message_en).toContain("not created automatically");
    expect(exposed).not.toMatch(/migration|ترحيل/);
  }
}

describe.each(cases)("$name", entry => {
  it.each([false, true])("fails closed without initialization or DDL (lock=%s)", async lock => {
    const { db, query, connect } = fixture(entry.code);
    const error = await readSettings(db, lock).catch(error => error);
    expectSafeFailure(error, entry);
    expect(query.mock.calls).toEqual([
      [`SELECT * FROM notification_settings WHERE id=1${lock ? " FOR UPDATE" : ""}`],
    ]);
    expect(connect).not.toHaveBeenCalled();
  });

  it("returns a sanitized 503 for a synthetic local webhook verification request", async () => {
    const { db, query } = fixture(entry.code);
    const app = express();
    app.use(createWhatsAppWebhook(db));
    app.use((error: any, _req: any, res: any, _next: any) => {
      res.status(error.status ?? 500).json({ message: error.message, message_en: error.message_en });
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    try {
      const params = new URLSearchParams({
        "hub.mode": "subscribe", "hub.verify_token": fixtureSecret, "hub.challenge": "synthetic-challenge",
      });
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/?${params}`, {
        headers: { Connection: "close" },
      });
      expect(response.status).toBe(503);
      expectSafeFailure({ status: response.status, ...await response.json() }, entry);
      expect(query.mock.calls).toEqual([["SELECT * FROM notification_settings WHERE id=1"]]);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("does not contact Meta or queue messages even with synthetic credentials present", async () => {
    const { db, query, release } = fixture(entry.code);
    const graph = jest.fn<GraphCall>();
    await expect(syncTemplates(db, graph)).rejects.toMatchObject({ status: 503 });
    expect(graph).not.toHaveBeenCalled();
    await expect(enqueueMessages(db, 1, "synthetic-request", {
      template_id: 1, user_ids: [2], parameters: [], category: "administrative",
    })).rejects.toMatchObject({ status: 503 });
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      "SELECT * FROM notification_settings WHERE id=1",
      "BEGIN",
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "SELECT fingerprint,created_by FROM notification_batches WHERE id=$1",
      "SELECT * FROM notification_settings WHERE id=1 FOR UPDATE",
      "ROLLBACK",
    ]);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

it("preserves an existing settings row, including its disabled state", async () => {
  const settings = { id: 1, enabled: false, app_secret_ciphertext: "synthetic-ciphertext" };
  const query = jest.fn<Queryable["query"]>(async () => ({ rows: [settings] }));
  expect(await readSettings({ query })).toBe(settings);
  expect(settings.enabled).toBe(false);
  expect(query).toHaveBeenCalledTimes(1);
});

it.each(["08006", "42501", "57014"])("does not mislabel other database errors (%s) as missing schema", async code => {
  const error = Object.assign(new Error("synthetic database failure"), { code });
  const query = jest.fn<Queryable["query"]>().mockRejectedValue(error);
  await expect(readSettings({ query })).rejects.toBe(error);
  expect(query).toHaveBeenCalledTimes(1);
});
