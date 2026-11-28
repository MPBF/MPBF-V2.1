import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { graphCall } from "../server/notifications/provider";

jest.mock("@replit/connectors-sdk", () => ({
  ReplitConnectors: jest.fn(),
}));
const token = "fixture-only-meta-access-token";
beforeEach(() => { jest.replaceProperty(process, "env", { META_ACCESS_TOKEN: token }); });
afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });

it("uses the project token only in the authorization header and disables redirects", async () => {
  const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"data":[]}'));
  expect(await graphCall("/v23.0/fixture/phone_numbers?fields=id")).toEqual({ data: [] });
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toBe("https://graph.facebook.com/v23.0/fixture/phone_numbers?fields=id");
  expect(String(url)).not.toContain(token);
  expect(init).toMatchObject({ method: "GET", redirect: "error", headers: { Authorization: `Bearer ${token}` } });
  expect(ReplitConnectors).not.toHaveBeenCalled();
});

it("keeps POST bodies intact with project credentials", async () => {
  const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"success":true}'));
  await graphCall("/v23.0/fixture/message_templates", { method: "POST", body: { name: "fixture" } });
  expect(fetchMock.mock.calls[0][1]).toMatchObject({
    method: "POST", body: '{"name":"fixture"}',
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
});

it("never silently falls back to the connector when the project token is rejected", async () => {
  jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
    JSON.stringify({ error: { code: 190, message: token } }), { status: 401 },
  ));
  await expect(graphCall("/v23.0/me")).rejects.toMatchObject({ code: "190", definitive: true, message: "WhatsApp provider request failed" });
  expect(ReplitConnectors).not.toHaveBeenCalled();
});

it("retains connector operation when the project token is absent", async () => {
  jest.replaceProperty(process, "env", {});
  const proxy = jest.fn<(...args: any[]) => Promise<Response>>().mockResolvedValue(new Response('{"data":[]}'));
  (ReplitConnectors as jest.Mock).mockImplementation(() => ({ proxy }));
  const fetchMock = jest.spyOn(globalThis, "fetch");
  expect(await graphCall("/v23.0/fixture/phone_numbers")).toEqual({ data: [] });
  expect(proxy).toHaveBeenCalledTimes(1);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects external and malformed paths before accessing any provider", async () => {
  const fetchMock = jest.spyOn(globalThis, "fetch");
  for (const path of ["https://example.com", "//example.com", "/v23.0/\\example.com"])
    await expect(graphCall(path)).rejects.toMatchObject({ code: "INVALID_PROVIDER_PATH" });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(ReplitConnectors).not.toHaveBeenCalled();
});

it("keeps network and unreadable outcomes uncertain without exposing credentials", async () => {
  const fetchMock = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error(token));
  await expect(graphCall("/v23.0/me")).rejects.toMatchObject({ code: "NETWORK_OUTCOME_UNKNOWN", definitive: false });
  fetchMock.mockResolvedValue(new Response("not-json"));
  await expect(graphCall("/v23.0/me")).rejects.toMatchObject({ code: "PROVIDER_RESPONSE_UNKNOWN", definitive: false });
});
