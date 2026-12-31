import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import express from "express";

jest.mock("../db", () => ({
  pool: { query: jest.fn(), connect: jest.fn() },
  db: {},
}));

jest.mock("../auth", () => {
  const permit =
    (...keys: string[]) =>
    (req: express.Request, res: express.Response, next: express.NextFunction) =>
      req.user?.permissions?.some((key: string) => keys.includes(key))
        ? next()
        : res.status(403).json({ message: "Forbidden" });
  return { requireAnyPermission: permit, requirePermission: permit };
});

import {
  ALLOWED_ENV_KEYS,
  ALLOWED_USERENV_KEYS,
  auditReplitUserenv,
  extractUserenvKeyNames,
  formatUserenvAuditReport,
  isSensitiveKeyName,
} from "../../scripts/lib/replit-userenv-guard";
import type { Client, Database } from "../integrations/common";
import { encryptCredential } from "../integrations/security";
import { apiErrorHandler } from "../middleware/api-error-handler";
import { environmentAppSecret, hasAppSecret } from "../notifications/app-secret";
import { applyDeliveryEvent, createWhatsAppWebhook, dispatchOne } from "../notifications/delivery";
import { graphCall, GraphError, providerError, safeProviderErrorCode } from "../notifications/provider";
import { createNotificationsRouter } from "../notifications/routes";
import { readSettings, settingsView } from "../notifications/service";
import { environmentVerifyToken, hasVerifyToken, resolveVerifyToken } from "../notifications/verify-token";

describe(".replit [env] and [userenv.*] key-name guard", () => {
  test("passes on the real repository .replit file covering both [env] and [userenv.*]", () => {
    const content = readFileSync(resolve(process.cwd(), ".replit"), "utf8");
    const result = auditReplitUserenv(content);

    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.scannedKeys.length).toBeGreaterThan(0);
    expect(result.scannedKeys.some((e) => e.section === "env" && e.key === "PORT")).toBe(true);
    expect(result.scannedKeys.some((e) => e.section.startsWith("userenv."))).toBe(true);
    for (const entry of result.scannedKeys) {
      if (entry.section === "env") {
        expect(ALLOWED_ENV_KEYS.has(entry.key)).toBe(true);
      } else {
        expect(ALLOWED_USERENV_KEYS.has(entry.key)).toBe(true);
      }
      expect(isSensitiveKeyName(entry.key)).toBe(false);
    }
  });

  test("allowlists themselves never contain sensitive-looking key names", () => {
    for (const key of ALLOWED_ENV_KEYS) {
      expect(isSensitiveKeyName(key)).toBe(false);
    }
    for (const key of ALLOWED_USERENV_KEYS) {
      expect(isSensitiveKeyName(key)).toBe(false);
    }
  });

  test("permits all legitimate non-secret keys in [env] and [userenv.*]", () => {
    const fixture = [
      "[env]",
      `PORT = "5000"`,
      "",
      "[userenv.shared]",
      `TAQNYAT_SENDER_NAME = "MPBF"`,
      `WHATSAPP_ARCHIVE_SYNC_ENABLED = "false"`,
      "",
      "[userenv.development]",
      `PUBLIC_BASE_URL = "https://v2.mpbf.net"`,
      `WHATSAPP_PRIMARY_URL = "https://v2.mpbf.net"`,
      `TWILIO_ALLOWED_NUMBERS = "+966550609050"`,
      "",
      "[userenv.production]",
      `PUBLIC_BASE_URL = "https://v2.mpbf.net"`,
      `TWILIO_ALLOWED_NUMBERS = "+966550609050"`,
    ].join("\n");

    const result = auditReplitUserenv(fixture);
    const report = formatUserenvAuditReport(result);

    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.scannedKeys.map((e) => `${e.section}.${e.key}`)).toEqual([
      "env.PORT",
      "userenv.shared.TAQNYAT_SENDER_NAME",
      "userenv.shared.WHATSAPP_ARCHIVE_SYNC_ENABLED",
      "userenv.development.PUBLIC_BASE_URL",
      "userenv.development.WHATSAPP_PRIMARY_URL",
      "userenv.development.TWILIO_ALLOWED_NUMBERS",
      "userenv.production.PUBLIC_BASE_URL",
      "userenv.production.TWILIO_ALLOWED_NUMBERS",
    ]);
    expect(report).toContain("PASS:");
  });

  test("rejects sensitive keys in [env] (table, dotted root, quoted, inline table) without ever printing values", () => {
    const canaryValue = "CANARY_ENV_SECRET_445566778899aabb";
    const fixture = [
      `env.OPENAI_API_KEY = "${canaryValue}"`,
      `env = { PORT = "5000", META_ACCESS_TOKEN = "${canaryValue}", PGPASSWORD = "${canaryValue}" }`,
      "",
      "[env]",
      `PORT = "5000"`,
      `SENDGRID_API_KEY = "${canaryValue}"`,
      `DB_PASSWORD = "${canaryValue}"`,
      `"DATABASE_URL" = "postgres://user:${canaryValue}@host/db"`,
      `'POSTGRES_URL' = "postgres://user:${canaryValue}@host/db"`,
      `SESSION_SECRET = "${canaryValue}"`,
      `CLERK_SECRET_KEY = "${canaryValue}"`,
      `JWT_SECRET = "${canaryValue}"`,
    ].join("\n");

    const result = auditReplitUserenv(fixture);
    const report = formatUserenvAuditReport(result);

    expect(result.ok).toBe(false);
    expect(result.violations.map((v) => v.key)).toEqual([
      "OPENAI_API_KEY",
      "META_ACCESS_TOKEN",
      "PGPASSWORD",
      "SENDGRID_API_KEY",
      "DB_PASSWORD",
      "DATABASE_URL",
      "POSTGRES_URL",
      "SESSION_SECRET",
      "CLERK_SECRET_KEY",
      "JWT_SECRET",
    ]);
    for (const v of result.violations) {
      expect(v.section).toBe("env");
      expect(v.reason).toBe("sensitive");
    }

    expect(JSON.stringify(result)).not.toContain(canaryValue);
    expect(report).not.toContain(canaryValue);
    expect(report).toContain("[env] OPENAI_API_KEY");
    expect(report).toContain("[env] DATABASE_URL");
    expect(report).toContain("[env] SESSION_SECRET");
  });

  test("rejects unlisted non-allowlisted keys in [env]", () => {
    const fixture = [
      "[env]",
      `PORT = "5000"`,
      `CUSTOM_DEBUG_FLAG = "true"`,
    ].join("\n");

    const result = auditReplitUserenv(fixture);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      {
        section: "env",
        key: "CUSTOM_DEBUG_FLAG",
        line: 3,
        reason: "unlisted",
      },
    ]);
  });

  test("rejects sensitive keys in any userenv section without ever printing values", () => {
    const canaryValue = "CANARY_SECRET_VALUE_9f8e7d6c5b4a3210";
    const fixture = [
      "[env]",
      `PORT = "5000"`,
      "",
      "[userenv.shared]",
      `TAQNYAT_SENDER_NAME = "MPBF"`,
      `ADOBE_CLIENT_ID = "${canaryValue}"`,
      `ADOBE_CLIENT_SECRET = "${canaryValue}"`,
      `META_APP_SECRET = "${canaryValue}"`,
      "",
      "[userenv.development]",
      `PUBLIC_BASE_URL = "https://example.com"`,
      `META_ACCESS_TOKEN = "${canaryValue}"`,
      "",
      "[userenv.production]",
      `OPENAI_API_KEY = "${canaryValue}"`,
      `WHATSAPP_SYNC_SECRET = "${canaryValue}"`,
    ].join("\n");

    const result = auditReplitUserenv(fixture);
    const report = formatUserenvAuditReport(result);

    expect(result.ok).toBe(false);
    expect(result.violations.map((v) => v.key)).toEqual([
      "ADOBE_CLIENT_ID",
      "ADOBE_CLIENT_SECRET",
      "META_APP_SECRET",
      "META_ACCESS_TOKEN",
      "OPENAI_API_KEY",
      "WHATSAPP_SYNC_SECRET",
    ]);
    for (const v of result.violations) {
      expect(v.reason).toBe("sensitive");
    }

    // Strict value isolation: the canary value must never appear anywhere in results or report.
    expect(JSON.stringify(result)).not.toContain(canaryValue);
    expect(report).not.toContain(canaryValue);
    expect(report).toContain("ADOBE_CLIENT_SECRET");
    expect(report).toContain("META_APP_SECRET");
  });

  test("rejects unlisted non-allowlisted keys in userenv sections", () => {
    const fixture = [
      "[userenv.shared]",
      `TAQNYAT_SENDER_NAME = "MPBF"`,
      `NEW_UNREVIEWED_SETTING = "some-value"`,
    ].join("\n");

    const result = auditReplitUserenv(fixture);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      {
        section: "userenv.shared",
        key: "NEW_UNREVIEWED_SETTING",
        line: 3,
        reason: "unlisted",
      },
    ]);
  });

  test("catches quoted keys, dotted keys, root userenv keys, and inline tables", () => {
    const canaryValue = "CANARY_BYPASS_VALUE_778899";
    const fixture = [
      `userenv.shared.ADOBE_CLIENT_SECRET = "${canaryValue}"`,
      "",
      `[userenv]`,
      `shared.META_VERIFY_TOKEN = "${canaryValue}"`,
      `development = { META_APP_ID = "${canaryValue}", TWILIO_AUTH_TOKEN = "${canaryValue}" }`,
      "",
      `[userenv."staging"]`,
      `"DATABASE_URL" = "${canaryValue}"`,
      `'SENDGRID_API_KEY' = "${canaryValue}"`,
    ].join("\n");

    const result = auditReplitUserenv(fixture);
    const report = formatUserenvAuditReport(result);

    expect(result.ok).toBe(false);
    expect(result.violations.map((v) => v.key)).toEqual([
      "ADOBE_CLIENT_SECRET",
      "META_VERIFY_TOKEN",
      "META_APP_ID",
      "TWILIO_AUTH_TOKEN",
      "DATABASE_URL",
      "SENDGRID_API_KEY",
    ]);
    expect(JSON.stringify(result)).not.toContain(canaryValue);
    expect(report).not.toContain(canaryValue);
  });

  test("ignores comments, non-env/non-userenv sections, and multiline string bodies", () => {
    const fixture = [
      "[env]",
      `# OPENAI_API_KEY = "commented-out"`,
      `PORT = "5000"`,
      "",
      "[userenv.shared]",
      `# META_APP_SECRET = "commented-out"`,
      `TAQNYAT_SENDER_NAME = """`,
      `META_ACCESS_TOKEN = "inside-multiline-string"`,
      `"""`,
      `WHATSAPP_ARCHIVE_SYNC_ENABLED = "false"`,
      "",
      "[deployment]",
      `run = ["npm", "run", "start"]`,
    ].join("\n");

    const extracted = extractUserenvKeyNames(fixture);
    expect(extracted.map((e) => `${e.section}.${e.key}`)).toEqual([
      "env.PORT",
      "userenv.shared.TAQNYAT_SENDER_NAME",
      "userenv.shared.WHATSAPP_ARCHIVE_SYNC_ENABLED",
    ]);
    expect(auditReplitUserenv(fixture).ok).toBe(true);
  });

  describe("scripts/check-replit-userenv.ts CLI exit codes and zero value leakage", () => {
    const tsxCli = resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
    const checkScript = resolve(process.cwd(), "scripts/check-replit-userenv.ts");

    function runGuardCli(targetPath?: string) {
      const args = targetPath ? [tsxCli, checkScript, targetPath] : [tsxCli, checkScript];
      return spawnSync(process.execPath, args, {
        cwd: process.cwd(),
        encoding: "utf8",
      });
    }

    test("exits 0 on the real repository .replit file when invoked with no arguments", () => {
      const proc = runGuardCli();
      expect(proc.status).toBe(0);
      expect(proc.stdout).toContain("PASS:");
      expect(proc.stderr).toBe("");
    });

    test("exits 0 on a valid temporary fixture with allowed [env] and [userenv.*] keys", () => {
      const dir = mkdtempSync(join(tmpdir(), "replit-guard-valid-"));
      try {
        const fixturePath = join(dir, ".replit");
        writeFileSync(
          fixturePath,
          [
            "[env]",
            `PORT = "5000"`,
            "",
            "[userenv.shared]",
            `TAQNYAT_SENDER_NAME = "MPBF"`,
            `WHATSAPP_ARCHIVE_SYNC_ENABLED = "false"`,
            "",
            "[userenv.production]",
            `PUBLIC_BASE_URL = "https://v2.mpbf.net"`,
          ].join("\n"),
          "utf8",
        );

        const proc = runGuardCli(fixturePath);
        expect(proc.status).toBe(0);
        expect(proc.stdout).toContain("PASS:");
        expect(proc.stdout).toContain("env.PORT");
        expect(proc.stdout).toContain("userenv.shared.TAQNYAT_SENDER_NAME");
        expect(proc.stderr).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("exits non-zero on secrets in [env] and never prints secret values to stdout or stderr", () => {
      const canaryEnvApiKey = "CANARY_CLI_ENV_API_KEY_a1b2c3d4e5f6";
      const canaryEnvDbUrl = "postgres://admin:CANARY_CLI_DB_PASS_998877@db.internal/prod";
      const dir = mkdtempSync(join(tmpdir(), "replit-guard-env-fail-"));
      try {
        const fixturePath = join(dir, ".replit");
        writeFileSync(
          fixturePath,
          [
            "[env]",
            `PORT = "5000"`,
            `OPENAI_API_KEY = "${canaryEnvApiKey}"`,
            `DATABASE_URL = "${canaryEnvDbUrl}"`,
          ].join("\n"),
          "utf8",
        );

        const proc = runGuardCli(fixturePath);
        expect(proc.status).toBe(1);
        expect(proc.stdout).toBe("");
        expect(proc.stderr).toContain("FAIL:");
        expect(proc.stderr).toContain("line 3 [env] OPENAI_API_KEY");
        expect(proc.stderr).toContain("line 4 [env] DATABASE_URL");
        expect(proc.stdout).not.toContain(canaryEnvApiKey);
        expect(proc.stderr).not.toContain(canaryEnvApiKey);
        expect(proc.stdout).not.toContain(canaryEnvDbUrl);
        expect(proc.stderr).not.toContain(canaryEnvDbUrl);
        expect(proc.stderr).not.toContain("CANARY_CLI_DB_PASS_998877");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("exits non-zero on secrets or unlisted keys in [userenv.*] and never prints values", () => {
      const canaryToken = "CANARY_CLI_USERENV_TOKEN_ff00ee11dd22";
      const canaryUnlisted = "CANARY_CLI_UNLISTED_VAL_5544332211";
      const dir = mkdtempSync(join(tmpdir(), "replit-guard-userenv-fail-"));
      try {
        const fixturePath = join(dir, ".replit");
        writeFileSync(
          fixturePath,
          [
            "[env]",
            `PORT = "5000"`,
            "",
            "[userenv.production]",
            `META_ACCESS_TOKEN = "${canaryToken}"`,
            `UNAPPROVED_KEY = "${canaryUnlisted}"`,
          ].join("\n"),
          "utf8",
        );

        const proc = runGuardCli(fixturePath);
        expect(proc.status).toBe(1);
        expect(proc.stdout).toBe("");
        expect(proc.stderr).toContain("FAIL:");
        expect(proc.stderr).toContain("line 5 [userenv.production] META_ACCESS_TOKEN");
        expect(proc.stderr).toContain("line 6 [userenv.production] UNAPPROVED_KEY");
        expect(proc.stdout).not.toContain(canaryToken);
        expect(proc.stderr).not.toContain(canaryToken);
        expect(proc.stdout).not.toContain(canaryUnlisted);
        expect(proc.stderr).not.toContain(canaryUnlisted);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("exits non-zero when target file does not exist", () => {
      const missingPath = join(tmpdir(), `nonexistent-replit-${Date.now()}.toml`);
      const proc = runGuardCli(missingPath);
      expect(proc.status).toBe(1);
      expect(proc.stdout).toBe("");
      expect(proc.stderr).toContain("FAIL: unable to read target file");
    });
  });
});

describe("notifications secret isolation (app-secret, provider, service)", () => {
  const originalEnv = {
    META_APP_SECRET: process.env.META_APP_SECRET,
    META_ACCESS_TOKEN: process.env.META_ACCESS_TOKEN,
    META_VERIFY_TOKEN: process.env.META_VERIFY_TOKEN,
  };
  const originalFetch = globalThis.fetch;

  const canaries = {
    appSecret: "CANARY_APP_SECRET_00112233445566778899",
    shortAppSecret: "CANARY_SHORT",
    accessToken: "CANARY_ACCESS_TOKEN_aabbccddeeff00112233",
    verifyToken: "CANARY_VERIFY_TOKEN_ffeeddccbbaa99887766",
    appCiphertext: "v1.canaryIvApp.canaryTagApp.canaryCipherApp",
    verifyCiphertext: "v1.canaryIvVerify.canaryTagVerify.canaryCipherVerify",
  };

  let logSpies: Array<jest.SpiedFunction<(...args: unknown[]) => void>>;

  beforeEach(() => {
    logSpies = [
      jest.spyOn(console, "log").mockImplementation(() => {}),
      jest.spyOn(console, "info").mockImplementation(() => {}),
      jest.spyOn(console, "warn").mockImplementation(() => {}),
      jest.spyOn(console, "error").mockImplementation(() => {}),
      jest.spyOn(console, "debug").mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function assertNoConsoleLeaks() {
    for (const spy of logSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  }

  function assertNoCanaryIn(value: unknown) {
    const serialized =
      typeof value === "string"
        ? value
        : JSON.stringify(value, (_k, v) =>
            v instanceof Error
              ? { name: v.name, message: v.message, ...Object.fromEntries(Object.entries(v)) }
              : v,
          );
    for (const canary of Object.values(canaries)) {
      expect(serialized).not.toContain(canary);
    }
  }

  test("app-secret.ts never leaks META_APP_SECRET in validation errors or logs", () => {
    process.env.META_APP_SECRET = canaries.shortAppSecret;
    let thrown: unknown;
    try {
      environmentAppSecret();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeDefined();
    expect((thrown as { status?: number }).status).toBe(503);
    assertNoCanaryIn(thrown);
    assertNoConsoleLeaks();

    process.env.META_APP_SECRET = `${canaries.appSecret}${"x".repeat(500)}`;
    let longThrown: unknown;
    try {
      environmentAppSecret();
    } catch (error) {
      longThrown = error;
    }
    expect(longThrown).toBeDefined();
    expect((longThrown as { status?: number }).status).toBe(503);
    assertNoCanaryIn(longThrown);
    assertNoConsoleLeaks();

    process.env.META_APP_SECRET = canaries.appSecret;
    expect(hasAppSecret({ app_secret_ciphertext: canaries.appCiphertext })).toBe(true);
    assertNoConsoleLeaks();
  });

  test("provider.ts confines META_ACCESS_TOKEN to Meta, blocks redirects, and never leaks token in errors or logs", async () => {
    process.env.META_ACCESS_TOKEN = canaries.accessToken;

    const fetchMock = jest.fn<typeof fetch>();
    globalThis.fetch = fetchMock;

    // 1) Malformed / off-origin paths must fail before fetch is ever called.
    for (const badPath of [
      "https://evil.example/v21.0/123/messages",
      "//evil.example/v21.0/123/messages",
      "/v21.0/..\\evil",
      "/not-versioned/123",
    ]) {
      let err: unknown;
      try {
        await graphCall(badPath);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(GraphError);
      expect((err as GraphError).code).toBe("INVALID_PROVIDER_PATH");
      assertNoCanaryIn(err);
      assertNoCanaryIn(providerError(err));
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // 2) Network failure whose underlying exception mentions the token must be scrubbed.
    fetchMock.mockRejectedValueOnce(new Error(`ECONNRESET Bearer ${canaries.accessToken}`));
    let networkErr: unknown;
    try {
      await graphCall("/v21.0/12345/phone_numbers");
    } catch (e) {
      networkErr = e;
    }
    expect(networkErr).toBeInstanceOf(GraphError);
    expect((networkErr as GraphError).code).toBe("NETWORK_OUTCOME_UNKNOWN");
    assertNoCanaryIn(networkErr);
    assertNoCanaryIn(providerError(networkErr));

    // Confirm fetch used redirect: "error" and graph.facebook.com origin.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toMatch(/^https:\/\/graph\.facebook\.com\/v21\.0\//);
    expect(calledInit?.redirect).toBe("error");

    // 3) Meta 401/190 response echoing the token in error.message must not leak through GraphError or providerError.
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 190,
            message: `Invalid OAuth access token: ${canaries.accessToken}`,
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      ),
    );
    let authErr: unknown;
    try {
      await graphCall("/v21.0/12345/message_templates");
    } catch (e) {
      authErr = e;
    }
    expect(authErr).toBeInstanceOf(GraphError);
    expect((authErr as GraphError).code).toBe("190");
    assertNoCanaryIn(authErr);
    const mappedAuthErr = providerError(authErr);
    expect(mappedAuthErr.status).toBe(502);
    assertNoCanaryIn(mappedAuthErr);

    // 4) Non-JSON response echoing the token must not leak.
    fetchMock.mockResolvedValueOnce(
      new Response(`upstream error ${canaries.accessToken}`, { status: 502 }),
    );
    let parseErr: unknown;
    try {
      await graphCall("/v21.0/12345/message_templates");
    } catch (e) {
      parseErr = e;
    }
    expect(parseErr).toBeInstanceOf(GraphError);
    expect((parseErr as GraphError).code).toBe("PROVIDER_RESPONSE_UNKNOWN");
    assertNoCanaryIn(parseErr);
    assertNoCanaryIn(providerError(parseErr));

    assertNoConsoleLeaks();
  });

  test("service.ts settingsView and readSettings never expose secret values or ciphertexts in responses or logs", async () => {
    process.env.META_APP_SECRET = canaries.appSecret;
    process.env.META_VERIFY_TOKEN = canaries.verifyToken;
    process.env.META_ACCESS_TOKEN = canaries.accessToken;

    const settingsRow = {
      id: 1,
      waba_id: "1234567890",
      phone_number_id: "9876543210",
      graph_version: "v21.0",
      enabled: true,
      app_secret_ciphertext: canaries.appCiphertext,
      verify_token_ciphertext: canaries.verifyCiphertext,
    };

    const envView = settingsView(settingsRow);
    expect(envView).toEqual({
      waba_id: "1234567890",
      phone_number_id: "9876543210",
      graph_version: "v21.0",
      enabled: true,
      has_app_secret: true,
      has_verify_token: true,
      verify_token_source: "environment",
      app_secret_source: "environment",
      access_token_source: "environment",
      has_access_token: true,
      webhook_path: "/api/notifications/webhook",
    });
    assertNoCanaryIn(envView);

    delete process.env.META_APP_SECRET;
    delete process.env.META_VERIFY_TOKEN;
    delete process.env.META_ACCESS_TOKEN;

    const dbView = settingsView(settingsRow);
    expect(dbView).toEqual({
      waba_id: "1234567890",
      phone_number_id: "9876543210",
      graph_version: "v21.0",
      enabled: true,
      has_app_secret: true,
      has_verify_token: true,
      verify_token_source: "settings",
      app_secret_source: "settings",
      access_token_source: "connector",
      has_access_token: false,
      webhook_path: "/api/notifications/webhook",
    });
    assertNoCanaryIn(dbView);

    // readSettings missing-row error must not leak secrets or log them.
    process.env.META_APP_SECRET = canaries.appSecret;
    let missingErr: unknown;
    try {
      await readSettings({ query: async () => ({ rows: [] }) });
    } catch (e) {
      missingErr = e;
    }
    expect(missingErr).toBeDefined();
    expect((missingErr as { status?: number }).status).toBe(503);
    assertNoCanaryIn(missingErr);

    assertNoConsoleLeaks();
  });

  test("verify-token.ts never leaks META_VERIFY_TOKEN, ciphertexts, or SESSION_SECRET in errors or logs", () => {
    const prevSessionSecret = process.env.SESSION_SECRET;
    const prevSessionSecretPrev = process.env.SESSION_SECRET_PREVIOUS;
    try {
      process.env.SESSION_SECRET = "CANARY_SESSION_SECRET_1122334455667788";
      delete process.env.SESSION_SECRET_PREVIOUS;

      // Too short META_VERIFY_TOKEN
      process.env.META_VERIFY_TOKEN = canaries.shortAppSecret;
      let shortErr: unknown;
      try {
        environmentVerifyToken();
      } catch (e) {
        shortErr = e;
      }
      expect(shortErr).toBeDefined();
      expect((shortErr as { status?: number }).status).toBe(503);
      assertNoCanaryIn(shortErr);

      // Too long META_VERIFY_TOKEN
      process.env.META_VERIFY_TOKEN = `${canaries.verifyToken}${"y".repeat(500)}`;
      let longErr: unknown;
      try {
        environmentVerifyToken();
      } catch (e) {
        longErr = e;
      }
      expect(longErr).toBeDefined();
      expect((longErr as { status?: number }).status).toBe(503);
      assertNoCanaryIn(longErr);

      // Valid env token takes precedence
      process.env.META_VERIFY_TOKEN = canaries.verifyToken;
      expect(hasVerifyToken({ verify_token_ciphertext: canaries.verifyCiphertext })).toBe(true);
      expect(resolveVerifyToken({ verify_token_ciphertext: canaries.verifyCiphertext })).toBe(canaries.verifyToken);

      // Fallback to encrypted DB ciphertext when env is unset
      delete process.env.META_VERIFY_TOKEN;
      const validCiphertext = encryptCredential(canaries.verifyToken, "whatsapp:verify_token");
      expect(hasVerifyToken({ verify_token_ciphertext: validCiphertext })).toBe(true);
      expect(resolveVerifyToken({ verify_token_ciphertext: validCiphertext })).toBe(canaries.verifyToken);

      // Corrupted ciphertext must not leak ciphertext or SESSION_SECRET
      let corruptErr: unknown;
      try {
        resolveVerifyToken({ verify_token_ciphertext: canaries.verifyCiphertext });
      } catch (e) {
        corruptErr = e;
      }
      expect(corruptErr).toBeInstanceOf(Error);
      assertNoCanaryIn(corruptErr);
      expect(JSON.stringify(corruptErr, (_k, v) => (v instanceof Error ? { message: v.message } : v))).not.toContain(
        process.env.SESSION_SECRET,
      );

      assertNoConsoleLeaks();
    } finally {
      if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSessionSecret;
      if (prevSessionSecretPrev === undefined) delete process.env.SESSION_SECRET_PREVIOUS;
      else process.env.SESSION_SECRET_PREVIOUS = prevSessionSecretPrev;
    }
  });
});

describe("notifications HTTP routes (settings + webhook) and delivery error_code secret isolation", () => {
  const originalEnv = {
    META_APP_SECRET: process.env.META_APP_SECRET,
    META_ACCESS_TOKEN: process.env.META_ACCESS_TOKEN,
    META_VERIFY_TOKEN: process.env.META_VERIFY_TOKEN,
    SESSION_SECRET: process.env.SESSION_SECRET,
    SESSION_SECRET_PREVIOUS: process.env.SESSION_SECRET_PREVIOUS,
  };
  const originalFetch = globalThis.fetch;

  const canaries = {
    appSecret: "CANARY_HTTP_APP_SECRET_998877665544332211",
    submittedAppSecret: "CANARY_SUBMITTED_APP_SECRET_1234567890abcd",
    shortSecret: "CANARY_TINY",
    accessToken: "CANARY_HTTP_ACCESS_TOKEN_abcdef1234567890",
    verifyToken: "CANARY_HTTP_VERIFY_TOKEN_554433221100ffaa",
    submittedVerifyToken: "CANARY_SUBMITTED_VERIFY_TOKEN_0987654321zyxw",
    wrongVerifyToken: "CANARY_WRONG_VERIFY_TOKEN_aaaabbbbccccdddd",
    appCiphertext: "v1.canaryHttpIvApp.canaryHttpTagApp.canaryHttpCipherApp",
    verifyCiphertext: "v1.canaryHttpIvVer.canaryHttpTagVer.canaryHttpCipherVer",
    sessionSecret: "CANARY_HTTP_SESSION_SECRET_0011223344556677",
    sensitiveProviderCode: "Bearer CANARY_HTTP_ACCESS_TOKEN_abcdef1234567890",
  };

  let logSpies: Array<jest.SpiedFunction<(...args: unknown[]) => void>>;
  let activeServers: Server[] = [];

  beforeEach(() => {
    process.env.SESSION_SECRET = canaries.sessionSecret;
    delete process.env.SESSION_SECRET_PREVIOUS;
    logSpies = [
      jest.spyOn(console, "log").mockImplementation(() => {}),
      jest.spyOn(console, "info").mockImplementation(() => {}),
      jest.spyOn(console, "warn").mockImplementation(() => {}),
      jest.spyOn(console, "error").mockImplementation(() => {}),
      jest.spyOn(console, "debug").mockImplementation(() => {}),
    ];
  });

  afterEach(async () => {
    for (const srv of activeServers) {
      await new Promise<void>((res) => srv.close(() => res()));
    }
    activeServers = [];
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function collectCanaries(extra: string[] = []): string[] {
    return [...Object.values(canaries), ...extra].filter(Boolean);
  }

  function assertNoSecretsIn(value: unknown, extra: string[] = []) {
    const serialized =
      typeof value === "string"
        ? value
        : JSON.stringify(value, (_k, v) =>
            v instanceof Error
              ? { name: v.name, message: v.message, ...Object.fromEntries(Object.entries(v)) }
              : v,
          );
    for (const secret of collectCanaries(extra)) {
      expect(serialized).not.toContain(secret);
    }
  }

  function assertNoSecretsInLogs(extra: string[] = []) {
    for (const spy of logSpies) {
      for (const callArgs of spy.mock.calls) {
        assertNoSecretsIn(callArgs, extra);
      }
    }
  }

  async function startTestApp(db: Database) {
    const app = express();
    app.use(
      "/api/notifications/webhook",
      express.raw({ type: "application/json", limit: "256kb" }),
      createWhatsAppWebhook(db),
    );
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: 1,
        permissions: ["manage_whatsapp", "send_notifications"],
      } as never;
      next();
    });
    app.use("/api/notifications", createNotificationsRouter(db));
    app.use(apiErrorHandler);

    const server = await new Promise<Server>((res) => {
      const s = app.listen(0, "127.0.0.1", () => res(s));
    });
    activeServers.push(server);
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  function makeSettingsDb(initialRow: Record<string, any>) {
    let settingsRow = { ...initialRow };
    const queries: Array<{ text: string; values?: any[] }> = [];

    const query = async (text: string, values?: any[]) => {
      queries.push({ text, values });
      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text.trim())) return { rows: [] };
      if (text.includes("FROM notification_settings")) return { rows: [{ ...settingsRow }] };
      if (text.includes("FROM notification_messages WHERE status IN")) return { rows: [] };
      if (text.includes("UPDATE notification_settings SET")) {
        settingsRow = {
          ...settingsRow,
          waba_id: values![0],
          phone_number_id: values![1],
          graph_version: values![2],
          enabled: values![3],
          app_secret_ciphertext: values![4],
          verify_token_ciphertext: values![5],
        };
        return { rows: [{ ...settingsRow }] };
      }
      if (text.includes("UPDATE notification_templates")) return { rows: [] };
      if (text.includes("notification_template_bindings")) return { rows: [] };
      if (text.includes("INSERT INTO integration_audit")) return { rows: [] };
      if (text.includes("INSERT INTO notification_whatsapp_sync")) return { rows: [] };
      if (text.includes("FROM notification_whatsapp_sync")) {
        return { rows: [{ id: 1, instance_id: "test-instance-1" }] };
      }
      if (text.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (text.includes("INSERT INTO notification_whatsapp_events")) return { rows: [{ id: 1 }] };
      if (text.includes("INSERT INTO notification_delivery_events")) return { rows: [] };
      if (text.includes("UPDATE notification_messages SET status=$2,error_code=$3")) return { rows: [] };
      if (text.includes("UPDATE notification_whatsapp_archive SET status=$3,error_code=$4")) return { rows: [] };
      return { rows: [] };
    };

    const client: Client = { query, release: () => {} };
    const db: Database = { query, connect: async () => client };
    return { db, queries, getSettingsRow: () => settingsRow };
  }

  test("Express GET and PUT /api/notifications/settings never leak META_APP_SECRET, META_VERIFY_TOKEN, or ciphertexts in responses or logs", async () => {
    const initialRow = {
      id: 1,
      waba_id: "1234567890",
      phone_number_id: "9876543210",
      graph_version: "v21.0",
      enabled: true,
      app_secret_ciphertext: canaries.appCiphertext,
      verify_token_ciphertext: canaries.verifyCiphertext,
    };
    const { db, queries, getSettingsRow } = makeSettingsDb(initialRow);
    const base = await startTestApp(db);

    // 1) GET /settings with valid env secrets + stored ciphertexts
    process.env.META_APP_SECRET = canaries.appSecret;
    process.env.META_VERIFY_TOKEN = canaries.verifyToken;
    process.env.META_ACCESS_TOKEN = canaries.accessToken;

    const getOk = await originalFetch(`${base}/api/notifications/settings`);
    const getOkText = await getOk.text();
    expect(getOk.status).toBe(200);
    expect(JSON.parse(getOkText)).toMatchObject({
      has_app_secret: true,
      has_verify_token: true,
      app_secret_source: "environment",
      verify_token_source: "environment",
      has_access_token: true,
    });
    assertNoSecretsIn(getOkText);
    assertNoSecretsIn(Object.fromEntries(getOk.headers.entries()));

    // 2) GET /settings with invalid (short) META_APP_SECRET -> 503 without leaking
    process.env.META_APP_SECRET = canaries.shortSecret;
    const getBadApp = await originalFetch(`${base}/api/notifications/settings`);
    const getBadAppText = await getBadApp.text();
    expect(getBadApp.status).toBe(503);
    assertNoSecretsIn(getBadAppText);

    // 3) GET /settings with invalid (short) META_VERIFY_TOKEN -> 503 without leaking
    process.env.META_APP_SECRET = canaries.appSecret;
    process.env.META_VERIFY_TOKEN = canaries.shortSecret;
    const getBadVerify = await originalFetch(`${base}/api/notifications/settings`);
    const getBadVerifyText = await getBadVerify.text();
    expect(getBadVerify.status).toBe(503);
    assertNoSecretsIn(getBadVerifyText);

    // 4) PUT /settings rejects app_secret when META_APP_SECRET is env-managed -> 409 without leaking
    process.env.META_VERIFY_TOKEN = canaries.verifyToken;
    const putConflictApp = await originalFetch(`${base}/api/notifications/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        waba_id: "1234567890",
        phone_number_id: "9876543210",
        graph_version: "v21.0",
        enabled: true,
        app_secret: canaries.submittedAppSecret,
      }),
    });
    const putConflictAppText = await putConflictApp.text();
    expect(putConflictApp.status).toBe(409);
    assertNoSecretsIn(putConflictAppText);

    // 5) PUT /settings rejects verify_token when META_VERIFY_TOKEN is env-managed -> 409 without leaking
    const putConflictVerify = await originalFetch(`${base}/api/notifications/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        waba_id: "1234567890",
        phone_number_id: "9876543210",
        graph_version: "v21.0",
        enabled: true,
        verify_token: canaries.submittedVerifyToken,
      }),
    });
    const putConflictVerifyText = await putConflictVerify.text();
    expect(putConflictVerify.status).toBe(409);
    assertNoSecretsIn(putConflictVerifyText);

    // 6) PUT /settings with Zod-invalid short secrets -> 400 without echoing submitted values
    delete process.env.META_APP_SECRET;
    delete process.env.META_VERIFY_TOKEN;
    const putZodErr = await originalFetch(`${base}/api/notifications/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        waba_id: "1234567890",
        phone_number_id: "9876543210",
        graph_version: "v21.0",
        enabled: true,
        app_secret: canaries.shortSecret,
        verify_token: canaries.shortSecret,
      }),
    });
    const putZodErrText = await putZodErr.text();
    expect(putZodErr.status).toBe(400);
    assertNoSecretsIn(putZodErrText);

    // 7) PUT /settings saving new app_secret and verify_token -> 200, stores encrypted ciphertexts, leaks neither plaintexts nor ciphertexts
    const putOk = await originalFetch(`${base}/api/notifications/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        waba_id: "1234567890",
        phone_number_id: "9876543210",
        graph_version: "v21.0",
        enabled: true,
        app_secret: canaries.submittedAppSecret,
        verify_token: canaries.submittedVerifyToken,
      }),
    });
    const putOkText = await putOk.text();
    expect(putOk.status).toBe(200);
    const savedRow = getSettingsRow();
    expect(savedRow.app_secret_ciphertext).toMatch(/^v1\./);
    expect(savedRow.verify_token_ciphertext).toMatch(/^v1\./);
    expect(savedRow.app_secret_ciphertext).not.toContain(canaries.submittedAppSecret);
    expect(savedRow.verify_token_ciphertext).not.toContain(canaries.submittedVerifyToken);

    const newCiphertexts = [savedRow.app_secret_ciphertext, savedRow.verify_token_ciphertext];
    assertNoSecretsIn(putOkText, newCiphertexts);

    // Audit rows must never contain secrets or ciphertexts
    const auditQueries = queries.filter((q) => q.text.includes("INSERT INTO integration_audit"));
    expect(auditQueries.length).toBeGreaterThan(0);
    assertNoSecretsIn(auditQueries, newCiphertexts);

    assertNoSecretsInLogs(newCiphertexts);
  });

  test("Express GET and POST /api/notifications/webhook never leak secrets/ciphertexts and sanitize webhook error_code", async () => {
    const initialRow = {
      id: 1,
      waba_id: "1234567890",
      phone_number_id: "9876543210",
      graph_version: "v21.0",
      enabled: true,
      app_secret_ciphertext: canaries.appCiphertext,
      verify_token_ciphertext: canaries.verifyCiphertext,
    };
    const { db, queries } = makeSettingsDb(initialRow);
    const base = await startTestApp(db);

    process.env.META_APP_SECRET = canaries.appSecret;
    process.env.META_VERIFY_TOKEN = canaries.verifyToken;

    // 1) GET webhook verification success
    const verifyOk = await originalFetch(
      `${base}/api/notifications/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(canaries.verifyToken)}&hub.challenge=CHALLENGE_OK_123`,
    );
    const verifyOkText = await verifyOk.text();
    expect(verifyOk.status).toBe(200);
    expect(verifyOkText).toBe("CHALLENGE_OK_123");
    assertNoSecretsIn(verifyOkText);

    // 2) GET webhook verification failure (wrong token) -> 403 without leaking
    const verifyFail = await originalFetch(
      `${base}/api/notifications/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(canaries.wrongVerifyToken)}&hub.challenge=CHALLENGE_FAIL`,
    );
    const verifyFailText = await verifyFail.text();
    expect(verifyFail.status).toBe(403);
    assertNoSecretsIn(verifyFailText);

    // 3) GET webhook with invalid (short) META_VERIFY_TOKEN -> 503 without leaking
    process.env.META_VERIFY_TOKEN = canaries.shortSecret;
    const verifyBadEnv = await originalFetch(
      `${base}/api/notifications/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(canaries.shortSecret)}&hub.challenge=CHALLENGE_BAD`,
    );
    const verifyBadEnvText = await verifyBadEnv.text();
    expect(verifyBadEnv.status).toBe(503);
    assertNoSecretsIn(verifyBadEnvText);
    process.env.META_VERIFY_TOKEN = canaries.verifyToken;

    // 4) POST webhook with invalid signature -> 403 without leaking META_APP_SECRET or ciphertext
    const badSig = await originalFetch(`${base}/api/notifications/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-hub-signature-256": "sha256=0000000000000000000000000000000000000000000000000000000000000000",
      },
      body: JSON.stringify({ object: "whatsapp_business_account", entry: [] }),
    });
    const badSigText = await badSig.text();
    expect(badSig.status).toBe(403);
    assertNoSecretsIn(badSigText);

    // 5) POST webhook with invalid (short) META_APP_SECRET -> 503 without leaking
    process.env.META_APP_SECRET = canaries.shortSecret;
    const badEnvSecret = await originalFetch(`${base}/api/notifications/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ object: "whatsapp_business_account", entry: [] }),
    });
    const badEnvSecretText = await badEnvSecret.text();
    expect(badEnvSecret.status).toBe(503);
    assertNoSecretsIn(badEnvSecretText);
    process.env.META_APP_SECRET = canaries.appSecret;

    // 6) POST webhook with valid signature + malformed JSON -> 400 without leaking
    const badJsonRaw = Buffer.from("{not-valid-json", "utf8");
    const badJsonSig = `sha256=${createHmac("sha256", canaries.appSecret).update(badJsonRaw).digest("hex")}`;
    const badJsonRes = await originalFetch(`${base}/api/notifications/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-hub-signature-256": badJsonSig,
      },
      body: badJsonRaw,
    });
    const badJsonText = await badJsonRes.text();
    expect(badJsonRes.status).toBe(400);
    assertNoSecretsIn(badJsonText);

    // 7) POST webhook with valid signature + failed status containing sensitive error code string
    const webhookPayload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "1234567890",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "9876543210" },
                statuses: [
                  {
                    id: "wamid.test.001",
                    status: "failed",
                    timestamp: "1734160000",
                    errors: [{ code: canaries.sensitiveProviderCode }],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const validSig = `sha256=${createHmac("sha256", canaries.appSecret).update(webhookPayload).digest("hex")}`;
    const postOk = await originalFetch(`${base}/api/notifications/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-hub-signature-256": validSig,
      },
      body: webhookPayload,
    });
    const postOkText = await postOk.text();
    expect(postOk.status).toBe(200);
    expect(JSON.parse(postOkText)).toEqual({ received: true });
    assertNoSecretsIn(postOkText);

    // Verify stored error_code in delivery events, notification_messages, and archive is sanitized to DELIVERY_FAILED
    const deliveryEventInsert = queries.find((q) => q.text.includes("INSERT INTO notification_delivery_events"));
    expect(deliveryEventInsert?.values?.[3]).toBe("DELIVERY_FAILED");

    const messageUpdate = queries.find((q) =>
      q.text.includes("UPDATE notification_messages SET status=$2,error_code=$3"),
    );
    expect(messageUpdate?.values?.[2]).toBe("DELIVERY_FAILED");

    const archiveUpdate = queries.find((q) =>
      q.text.includes("UPDATE notification_whatsapp_archive SET status=$3,error_code=$4"),
    );
    expect(archiveUpdate?.values?.[3]).toBe("DELIVERY_FAILED");

    assertNoSecretsInLogs();
  });

  test("delivery.ts dispatchOne and applyDeliveryEvent never store or return sensitive content in error_code", async () => {
    process.env.META_ACCESS_TOKEN = canaries.accessToken;

    function makeDispatchDb() {
      const updates: Array<{ status: string; errorCode: string | null; retryable: boolean }> = [];
      const query = async (text: string, values?: any[]) => {
        if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text.trim())) return { rows: [] };
        if (text.includes("WITH candidate AS")) return { rows: [] };
        if (text.includes("INTERRUPTED_OUTCOME_UNKNOWN")) return { rows: [] };
        if (text.includes("FROM notification_settings")) {
          return {
            rows: [
              {
                id: 1,
                waba_id: "1234567890",
                phone_number_id: "9876543210",
                graph_version: "v21.0",
                enabled: true,
                app_secret_ciphertext: canaries.appCiphertext,
                verify_token_ciphertext: canaries.verifyCiphertext,
              },
            ],
          };
        }
        if (text.includes("FROM notification_messages m")) {
          return {
            rows: [
              {
                id: 42,
                batch_id: 7,
                user_id: 10,
                phone: "966501234567",
                template_name: "order_ready",
                language: "ar",
                parameters: ["1234"],
              },
            ],
          };
        }
        if (text.includes("AS sender_authorized")) {
          return {
            rows: [
              {
                phone: "966501234567",
                status: "active",
                consented: true,
                consent_phone: "966501234567",
                sender_authorized: true,
              },
            ],
          };
        }
        if (text.includes("SET status='sending'")) return { rows: [] };
        if (text.includes("UPDATE notification_messages SET status=$2,error_code=$3")) {
          updates.push({ status: values![1], errorCode: values![2], retryable: values![3] });
          return { rows: [] };
        }
        return { rows: [] };
      };
      const client: Client = { query, release: () => {} };
      const db: Database = { query, connect: async () => client };
      return { db, updates };
    }

    // 1) Upstream returns non-numeric sensitive error.code through graphCall -> sanitized to HTTP_401
    const fetchMock = jest.fn<typeof fetch>();
    globalThis.fetch = fetchMock;
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: canaries.sensitiveProviderCode,
            message: `Sensitive token ${canaries.accessToken}`,
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      ),
    );
    const run1 = makeDispatchDb();
    expect(await dispatchOne(run1.db, graphCall)).toBe(true);
    expect(run1.updates).toEqual([{ status: "unknown", errorCode: "HTTP_401", retryable: false }]);
    assertNoSecretsIn(run1.updates);

    // 2) GraphError constructed or mutated with sensitive content -> sanitized to PROVIDER_OUTCOME_UNKNOWN
    const run2 = makeDispatchDb();
    const mutatedGraphErr = new GraphError(canaries.appSecret, true);
    expect(mutatedGraphErr.code).toBe("PROVIDER_OUTCOME_UNKNOWN");
    mutatedGraphErr.code = canaries.sensitiveProviderCode;
    expect(
      await dispatchOne(run2.db, async () => {
        throw mutatedGraphErr;
      }),
    ).toBe(true);
    expect(run2.updates).toEqual([{ status: "failed", errorCode: "PROVIDER_OUTCOME_UNKNOWN", retryable: true }]);
    assertNoSecretsIn(run2.updates);

    // 3) Arbitrary Error containing secrets in message and code -> sanitized to PROVIDER_OUTCOME_UNKNOWN
    const run3 = makeDispatchDb();
    expect(
      await dispatchOne(run3.db, async () => {
        throw Object.assign(new Error(`Leak ${canaries.accessToken} ${canaries.appSecret}`), {
          code: canaries.verifyToken,
        });
      }),
    ).toBe(true);
    expect(run3.updates).toEqual([{ status: "unknown", errorCode: "PROVIDER_OUTCOME_UNKNOWN", retryable: false }]);
    assertNoSecretsIn(run3.updates);

    // 4) Valid numeric Meta GraphError code is preserved
    const run4 = makeDispatchDb();
    expect(
      await dispatchOne(run4.db, async () => {
        throw new GraphError("131047", true);
      }),
    ).toBe(true);
    expect(run4.updates).toEqual([{ status: "failed", errorCode: "131047", retryable: true }]);

    // 5) applyDeliveryEvent sanitizes sensitive error codes while preserving numeric Meta codes
    const appliedCodes: Array<string | null> = [];
    const fakeQueryable = {
      query: async (_text: string, values?: any[]) => {
        appliedCodes.push(values?.[2] ?? null);
        return { rows: [] };
      },
    };
    await applyDeliveryEvent(fakeQueryable, "wamid.1", "failed", canaries.sensitiveProviderCode);
    await applyDeliveryEvent(fakeQueryable, "wamid.2", "failed", "131026");
    await applyDeliveryEvent(fakeQueryable, "wamid.3", "delivered", canaries.appSecret);
    expect(appliedCodes).toEqual(["DELIVERY_FAILED", "131026", null]);
    assertNoSecretsIn(appliedCodes);

    // 6) Direct safeProviderErrorCode sanity checks
    expect(safeProviderErrorCode(190)).toBe("190");
    expect(safeProviderErrorCode("HTTP_502")).toBe("HTTP_502");
    expect(safeProviderErrorCode(canaries.sensitiveProviderCode)).toBe("PROVIDER_OUTCOME_UNKNOWN");

    assertNoSecretsInLogs();
  });
});
