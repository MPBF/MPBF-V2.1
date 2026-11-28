import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
export const hashKey = (value: string) => createHash("sha256").update(value).digest("hex");
export function mintApiKey() {
  const token = `mpbf_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashKey(token), prefix: token.slice(0, 13) };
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
