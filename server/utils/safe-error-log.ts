import { randomUUID } from "node:crypto";

// Only recognized diagnostic codes may cross the logging boundary. A pattern
// alone is insufficient: arbitrary customer values can look like error codes.
const diagnosticCodes = new Set([
  "08000", "08001", "08003", "08004", "08006", "08007", "08P01",
  "22001", "22003", "22007", "22008", "22012", "22021", "22023", "22P02", "22P05",
  "23000", "23502", "23503", "23505", "23514", "23P01",
  "25006", "25P02", "28000", "28P01", "3D000", "3F000",
  "40001", "40P01", "42501", "42601", "42703", "42P01", "42P07", "42P10",
  "53000", "53100", "53200", "53300", "53400", "54000", "54001",
  "55000", "55P03", "57014", "57P01", "57P02", "57P03", "58000", "XX000",
  "P0001", "P0011", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE",
  "EADDRINUSE", "ENOENT", "EACCES", "ENOSPC",
]);

function ownValue(value: object, key: string): unknown {
  // Do not invoke custom getters, toJSON, inspect, or toString on thrown data.
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

export function safeErrorCode(error: unknown): string {
  const seen = new Set<object>();
  let current = error;
  for (let depth = 0; depth < 8; depth++) {
    if (current === null || typeof current !== "object" || seen.has(current)) break;
    seen.add(current);
    try {
      const code = ownValue(current, "code");
      if (typeof code === "string" && diagnosticCodes.has(code)) return code;
      if (ownValue(current, "name") === "ZodError") return "VALIDATION_ERROR";
      current = ownValue(current, "cause");
    } catch {
      // Even a hostile Proxy must not make the logger print the original error.
      break;
    }
  }
  return "UNKNOWN_ERROR";
}

export function logSafeError(
  error: unknown,
  event: "api_error" | "server_start_error" = "api_error",
): string {
  const traceId = randomUUID();
  console.error(JSON.stringify({ event, code: safeErrorCode(error), traceId }));
  return traceId;
}
