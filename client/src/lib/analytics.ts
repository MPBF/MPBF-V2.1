/** Only fixed enums and aggregate counts may leave the app. Never pass payloads or errors. */
type Event = "attendance_correction" | "warehouse_delivery" | "customer_product" | "artwork_colors" | "data_import" | "monthly_report";
type Data = {
  stage: "opened" | "started" | "result" | "preview" | "repair";
  outcome?: "succeeded" | "rejected" | "not_confirmed" | "ready" | "no_colors";
  mode?: "single" | "bulk" | "create" | "edit";
  format?: "print" | "pdf" | "excel";
  side?: "front" | "back";
  error_category?: "validation" | "authorization" | "conflict" | "server" | "connection" | "unknown";
  record_count?: number;
  inserted_count?: number;
  rejected_count?: number;
  skipped_count?: number;
  color_count?: number;
  duration_ms?: number;
};
declare global {
  interface Window { umami?: { track(name: string, data?: Record<string, string | number | boolean>): void | Promise<unknown> } }
}
const enums: Record<string, readonly string[]> = {
  stage: ["opened", "started", "result", "preview", "repair"],
  outcome: ["succeeded", "rejected", "not_confirmed", "ready", "no_colors"],
  mode: ["single", "bulk", "create", "edit"], format: ["print", "pdf", "excel"],
  side: ["front", "back"],
  error_category: ["validation", "authorization", "conflict", "server", "connection", "unknown"],
};
const numbers = new Set(["record_count", "inserted_count", "rejected_count", "skipped_count", "color_count", "duration_ms"]);
const events = new Set<Event>(["attendance_correction", "warehouse_delivery", "customer_product", "artwork_colors", "data_import", "monthly_report"]);

export function trackEvent(name: Event, data: Data): void {
  if (typeof window === "undefined" || !events.has(name)) return;
  try {
    const safe: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === "string" && enums[key]?.includes(value)) safe[key] = value;
      else if (numbers.has(key) && typeof value === "number" && Number.isFinite(value) && value >= 0) safe[key] = Math.round(value);
    }
    // The injected tracker may return a rejected promise as well as throw synchronously.
    void Promise.resolve(window.umami?.track(name, safe)).catch(() => {});
  } catch { /* Analytics must never interrupt factory operations. */ }
}

export function analyticsFailure(cause: unknown): Pick<Data, "outcome" | "error_category"> {
  const status = cause && typeof cause === "object" && "status" in cause ? cause.status : undefined;
  if (status === 401 || status === 403) return { outcome: "rejected", error_category: "authorization" };
  if (status === 409) return { outcome: "rejected", error_category: "conflict" };
  if (typeof status === "number" && status >= 400 && status < 500) return { outcome: "rejected", error_category: "validation" };
  if (typeof status === "number" && status >= 500) return { outcome: "not_confirmed", error_category: "server" };
  return { outcome: "not_confirmed", error_category: cause instanceof TypeError ? "connection" : "unknown" };
}
