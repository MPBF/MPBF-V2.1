import { httpError } from "../integrations/common";
export type GraphCall = (path: string, options?: { method?: string; body?: unknown }) => Promise<any>;
export class GraphError extends Error {
  constructor(public code: string, public definitive: boolean) { super("WhatsApp provider request failed"); }
}
export const graphCall: GraphCall = async (path, options = {}) => {
  // Keep credentials confined to Meta, including when a future caller supplies
  // a malformed path. Do not follow redirects with a project access token.
  if (!/^\/v\d{2}\.0\//.test(path) || path.includes("\\"))
    throw new GraphError("INVALID_PROVIDER_PATH", true);
  const url = new URL(path, "https://graph.facebook.com");
  if (url.origin !== "https://graph.facebook.com")
    throw new GraphError("INVALID_PROVIDER_PATH", true);
  const token = process.env.META_ACCESS_TOKEN;
  let response: Response;
  try {
    const init = {
      method: options.method ?? "GET", signal: AbortSignal.timeout(20000),
      ...(options.body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) } : {}),
    };
    if (token) {
      response = await fetch(url, {
        ...init, redirect: "error",
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
      });
    } else {
      const { ReplitConnectors } = await import("@replit/connectors-sdk");
      response = await new ReplitConnectors().proxy("whatsapp-business", path, init);
    }
  } catch { throw new GraphError("NETWORK_OUTCOME_UNKNOWN", false); }
  let data: any;
  try { data = await response.json(); }
  catch { throw new GraphError("PROVIDER_RESPONSE_UNKNOWN", false); }
  if (!response.ok || data.error) {
    // Definitive rejection by Meta can be retried explicitly. Proxy/server
    // errors do not prove that Meta failed to accept a send.
    throw new GraphError(String(data?.error?.code ?? `HTTP_${response.status}`).slice(0, 80),
      response.status >= 400 && response.status < 500 && !!data?.error?.code);
  }
  return data;
};
export function providerError(error: unknown) {
  if (error instanceof GraphError && error.code === "190")
    return httpError(502, "رفضت ميتا رمز الوصول؛ حدّث META_ACCESS_TOKEN في Secrets ثم أعد تشغيل التطبيق",
      "Meta rejected the access token; update META_ACCESS_TOKEN in Secrets and restart the app");
  if (error instanceof GraphError && ["10","200"].includes(error.code))
    return httpError(502, "رمز الوصول لا يملك صلاحيات حساب واتساب المطلوب", "The access token lacks permission to the requested WhatsApp account");
  return httpError(502, "تعذر الاتصال بواتساب. تحقق من الاتصال والصلاحيات ومعرفات الحساب.",
    "WhatsApp request failed. Check the connection, permissions and account IDs.");
}
export function describeTemplate(template: any) {
  const components = Array.isArray(template.components) ? template.components : [];
  const body = String(components.find((c: any) => c.type === "BODY")?.text ?? "");
  const numeric = [...body.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1]));
  const unique = [...new Set(numeric)].sort((a, b) => a - b);
  const unsupported = !body || components.some((c: any) => !["BODY", "FOOTER", "HEADER"].includes(c.type)
    || (c.type === "HEADER" && (c.format !== "TEXT" || /\{\{/.test(c.text ?? ""))))
    || unique.some((v, i) => v !== i + 1) || /\{\{[^\d}]/.test(body)
    || unique.length > 20 || template.parameter_format === "NAMED";
  return {
    body, parameter_count: unique.length, supported: !unsupported,
    unsupported_reason: unsupported ? "Only static text headers/footers and sequential numeric body parameters are supported." : null,
  };
}
