import { httpError } from "../integrations/common";

// A retained peer URL/key is also used for attendance deduplication. It is
// never consent to copy messages or attachments between environments.
export function archiveSyncEnabled() {
  return process.env.WHATSAPP_ARCHIVE_SYNC_ENABLED === "true";
}

export function bridgeSecret() {
  const key = process.env.WHATSAPP_SYNC_SECRET;
  if (!key) return null;
  if (key.length < 32 || key.length > 500)
    throw httpError(503, "تحقق من WHATSAPP_SYNC_SECRET (32 حرفًا على الأقل)", "Check WHATSAPP_SYNC_SECRET (at least 32 characters)");
  return key;
}
export function primaryUrl() {
  const raw = process.env.WHATSAPP_PRIMARY_URL;
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch {
    throw httpError(503, "تحقق من WHATSAPP_PRIMARY_URL", "Check WHATSAPP_PRIMARY_URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
    || url.pathname !== "/" || url.port || url.hostname === "localhost" || /^[\d.[\]:]+$/.test(url.hostname)
    || /\.(local|internal|localhost)$/.test(url.hostname))
    throw httpError(503, "استخدم نطاق الإنتاج HTTPS فقط في WHATSAPP_PRIMARY_URL", "Use only the HTTPS production origin in WHATSAPP_PRIMARY_URL");
  return url.origin;
}
