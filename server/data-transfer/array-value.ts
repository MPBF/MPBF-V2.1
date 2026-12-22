// Legacy CSV exports use JSON string lists; PostgreSQL expects array literals.
// Quote every element so commas, braces, NULL text and backslashes stay data.
export function arrayValue(value: string): string {
  if (!value.trimStart().startsWith("[")) return value;
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { throw new Error("Invalid JSON string array"); }
  if (!Array.isArray(parsed) || parsed.some(item => item !== null && typeof item !== "string"))
    throw new Error("Array must contain text or null values");
  const result = `{${parsed.map(item => item === null ? "NULL"
    : `"${item.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
  if (result.length > 10000) throw new Error("Value must be bounded text without null bytes");
  if (result.includes("\0")) throw new Error("Value must be bounded text without null bytes");
  return result;
}
