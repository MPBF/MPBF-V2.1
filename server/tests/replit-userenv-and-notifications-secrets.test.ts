import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

import {
  ALLOWED_USERENV_KEYS,
  auditReplitUserenv,
  extractUserenvKeyNames,
  formatUserenvAuditReport,
  isSensitiveKeyName,
} from "../../scripts/lib/replit-userenv-guard";
import { environmentAppSecret, hasAppSecret } from "../notifications/app-secret";
import { graphCall, GraphError, providerError } from "../notifications/provider";
import { readSettings, settingsView } from "../notifications/service";

describe(".replit userenv key-name guard", () => {
  test("passes on the real repository .replit file", () => {
    const content = readFileSync(resolve(process.cwd(), ".replit"), "utf8");
    const result = auditReplitUserenv(content);

    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.scannedKeys.length).toBeGreaterThan(0);
    for (const entry of result.scannedKeys) {
      expect(ALLOWED_USERENV_KEYS.has(entry.key)).toBe(true);
      expect(isSensitiveKeyName(entry.key)).toBe(false);
    }
  });

  test("allowlist itself never contains sensitive-looking key names", () => {
    for (const key of ALLOWED_USERENV_KEYS) {
      expect(isSensitiveKeyName(key)).toBe(false);
    }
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

  test("ignores comments, non-userenv sections, and multiline string bodies", () => {
    const fixture = [
      "[env]",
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
    expect(extracted.map((e) => e.key)).toEqual([
      "TAQNYAT_SENDER_NAME",
      "WHATSAPP_ARCHIVE_SYNC_ENABLED",
    ]);
    expect(auditReplitUserenv(fixture).ok).toBe(true);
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
});
