import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { httpError } from "./common";

export const hashKey = (value: string) => createHash("sha256").update(value).digest("hex");
export function mintApiKey() {
  const token = `mpbf_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashKey(token), prefix: token.slice(0, 13) };
}
export function signWebhookPayload(payload: string, secret: string, timestamp: string) {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}`;
}
function isBlockedIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) return true;
  if (lower.startsWith("::ffff:")) return isBlockedIp(lower.slice(7));
  const parts = lower.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}
export async function assertSafeOutboundUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw httpError(400, "رابط الاتصال الخارجي غير صالح", "Invalid external URL");
  }
  if (parsed.protocol !== "https:") {
    throw httpError(400, "يجب أن يستخدم الرابط الخارجي بروتوكول HTTPS", "External URL must use HTTPS");
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, "لا يُسمح بتضمين بيانات الدخول داخل الرابط", "Credentials inside URL are not allowed");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw httpError(400, "لا يُسمح بالاتصال بعناوين محلية أو داخلية", "Local or internal hostnames are blocked");
  }
  if (isIP(host)) {
    if (isBlockedIp(host)) {
      throw httpError(400, "لا يُسمح بالاتصال بعناوين شبكة خاصة أو محلية", "Private or loopback IP addresses are blocked");
    }
    return parsed;
  }
  const records = await lookup(host, { all: true }).catch(() => []);
  if (!records.length || records.some((r) => isBlockedIp(r.address))) {
    throw httpError(400, "تعذر التحقق من أمان عنوان المضيف أو أنه يشير لشبكة داخلية", "Host resolved to an unreachable or private network");
  }
  return parsed;
}
function encryptionKey(secret = process.env.SESSION_SECRET) {
  if (!secret || secret.length < 16) throw new Error("Integration credential encryption is not configured.");
  return createHash("sha256").update("mpbf-integration-credentials-v1\0").update(secret).digest();
}
export function encryptCredential(value: string, context: string, secret?: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}
export function decryptCredential(value: string, context: string, secret?: string) {
  const [version, iv, tag, ciphertext, extra] = value.split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext || extra) throw new Error("Invalid encrypted credential.");
  const candidates = secret ? [secret] : [process.env.SESSION_SECRET, process.env.SESSION_SECRET_PREVIOUS].filter(Boolean) as string[];
  for (const candidate of candidates) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", encryptionKey(candidate), Buffer.from(iv, "base64url"));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
    } catch { /* Retain the previous deployment key during a controlled rotation. */ }
  }
  throw new Error("Unable to decrypt integration credentials. Check key rotation configuration.");
}
export function safeEqual(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export function normalizeWhatsAppPhone(value: string | null | undefined): string | null {
  let phone = String(value ?? "").replace(/[\s()+-]/g, "");
  if (phone.startsWith("00")) phone = phone.slice(2);
  if (/^05\d{8}$/.test(phone)) phone = `966${phone.slice(1)}`;
  else if (/^5\d{8}$/.test(phone)) phone = `966${phone}`;
  return /^[1-9]\d{7,14}$/.test(phone) ? phone : null;
}
