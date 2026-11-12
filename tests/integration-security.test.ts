import { describe, expect, it, jest } from "@jest/globals";
import { createHmac } from "node:crypto";
import { decryptCredential, encryptCredential, hashKey, mintApiKey, normalizeWhatsAppPhone } from "../server/integrations/security";
import { describeTemplate } from "../server/notifications/provider";
import { verifyWebhookSignature } from "../server/notifications/delivery";
import { sendInput } from "../server/notifications/service";
jest.mock("../server/db", () => ({ pool: {} }));
describe("integration credential and message boundaries", () => {
  it("stores only a deterministic digest for unpredictable API tokens", () => {
    const a = mintApiKey(), b = mintApiKey();
    expect(a.token).toMatch(/^mpbf_[\w-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).toBe(hashKey(a.token));
    expect(a.hash).not.toContain(a.token);
    expect(a.prefix.length).toBeLessThan(a.token.length);
  });
  it("encrypts opaque secrets with authenticated context and a new IV", () => {
    const key = "isolated-test-key-at-least-16-characters";
    const value = "secret-\u0661\u0662\u0663";
    const ciphertext = encryptCredential(value, "connection:one", key);
    expect(ciphertext).not.toContain(value);
    expect(encryptCredential(value, "connection:one", key)).not.toBe(ciphertext);
    expect(decryptCredential(ciphertext, "connection:one", key)).toBe(value);
    expect(() => decryptCredential(ciphertext, "connection:two", key)).toThrow();
    expect(() => decryptCredential(ciphertext, "connection:one", "wrong-key-1234567890")).toThrow();
    const parts = ciphertext.split(".");
    parts[3] = `${parts[3][0] === "A" ? "B" : "A"}${parts[3].slice(1)}`;
    expect(() => decryptCredential(parts.join("."), "connection:one", key)).toThrow();
  });
  it.each(["0551234567", "551234567", "+966551234567", "00966551234567"])("normalizes Saudi phone %s", value => {
    expect(normalizeWhatsAppPhone(value)).toBe("966551234567");
  });
  it.each(["", null, "abc", "000", "966-abc"])("rejects invalid phone %s", value => {
    expect(normalizeWhatsAppPhone(value)).toBeNull();
  });
  it("supports only sendable text templates with sequential numeric parameters", () => {
    expect(describeTemplate({ components: [{ type: "BODY", text: "Hello {{1}}, {{2}}." }] }))
      .toMatchObject({ supported: true, parameter_count: 2 });
    for (const template of [
      { components: [{ type: "BODY", text: "{{2}}" }] },
      { components: [{ type: "BODY", text: "{{name}}" }] },
      { components: [{ type: "BODY", text: "Text" }, { type: "BUTTONS", buttons: [] }] },
      { components: [{ type: "BODY", text: "Text" }, { type: "HEADER", format: "IMAGE" }] },
    ]) expect(describeTemplate(template).supported).toBe(false);
  });
  it("verifies Meta's exact raw-body signature, not parsed/reserialized JSON", () => {
    const body = Buffer.from('{"entry": [] }'), secret = "test-webhook-secret";
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(verifyWebhookSignature(body, signature, secret)).toBe(true);
    expect(verifyWebhookSignature(Buffer.from('{"entry":[]}'), signature, secret)).toBe(false);
    expect(verifyWebhookSignature(body, "", secret)).toBe(false);
    expect(verifyWebhookSignature(body, signature, "wrong")).toBe(false);
  });
  it("rejects duplicate recipients, unknown fields, and unsafe template parameters", () => {
    const valid = { template_id: 1, user_ids: [2], parameters: ["Name"], category: "administrative" };
    expect(sendInput.safeParse(valid).success).toBe(true);
    for (const input of [
      { ...valid, user_ids: [2, 2] }, { ...valid, parameters: ["line\nbreak"] },
      { ...valid, parameters: ["five     spaces"] }, { ...valid, useTemplate: false },
      { ...valid, user_ids: [] },
    ]) expect(sendInput.safeParse(input).success).toBe(false);
  });
});
