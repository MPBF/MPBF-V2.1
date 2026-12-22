import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { McpToolSummary, McpTransport } from "../../shared/notifications";
import { assertSafeOutboundUrl } from "./security";

export type McpTestResult = {
  ok: boolean;
  latency_ms: number;
  tools: McpToolSummary[];
  message: string;
};

export async function testExternalMcpServer(params: {
  serverUrl: string;
  transport: McpTransport;
  authType: "none" | "bearer" | "api_key_header";
  authHeaderName?: string | null;
  secret?: string | null;
}): Promise<McpTestResult> {
  const safeUrl = await assertSafeOutboundUrl(params.serverUrl);
  const startedAt = Date.now();
  const headers: Record<string, string> = {};
  if (params.authType === "bearer" && params.secret) {
    headers.Authorization = `Bearer ${params.secret}`;
  } else if (params.authType === "api_key_header" && params.secret) {
    const headerName = (params.authHeaderName || "X-API-Key").trim() || "X-API-Key";
    headers[headerName] = params.secret;
  }

  const client = new Client({ name: "mpbf-erp-mcp-client", version: "2.0.0" });
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), 10_000);

  const customFetch: typeof fetch = (input, init) =>
    fetch(input, {
      ...init,
      signal: abortController.signal,
      redirect: "error",
    });

  try {
    const transport =
      params.transport === "sse"
        ? new SSEClientTransport(safeUrl, {
            requestInit: { headers },
            fetch: customFetch,
          })
        : new StreamableHTTPClientTransport(safeUrl, {
            requestInit: { headers },
            fetch: customFetch,
          });

    await client.connect(transport);
    const listed = await client.listTools();
    const tools: McpToolSummary[] = (listed.tools || []).slice(0, 100).map((t) => ({
      name: String(t.name || ""),
      description: t.description ? String(t.description).slice(0, 220) : undefined,
    }));
    await client.close().catch(() => {});
    return {
      ok: true,
      latency_ms: Date.now() - startedAt,
      tools,
      message: `Connected (${tools.length} tools discovered)`,
    };
  } catch (error) {
    await client.close().catch(() => {});
    const msg = error instanceof Error ? error.message : "Connection failed";
    return {
      ok: false,
      latency_ms: Date.now() - startedAt,
      tools: [],
      message: msg.slice(0, 220),
    };
  } finally {
    clearTimeout(timer);
  }
}
