import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { httpError } from "../integrations/common";

type Proof = { actor: number; at: string; digest: string };
const invalid = () => httpError(409, "تغيرت المعاينة أو انتهت صلاحيتها؛ أعد معاينة الرسائل", "Preview changed or expired; preview the messages again");
function key() {
  if (!process.env.SESSION_SECRET) throw httpError(503, "إعدادات تأكيد المعاينة غير مكتملة", "Preview confirmation is not configured");
  return process.env.SESSION_SECRET;
}
function sign(payload: string) { return createHmac("sha256", key()).update(`notification-variable-preview:${payload}`).digest("base64url"); }
export function readVariablePreview(token: string, actor: number): Proof {
  try {
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra) throw invalid();
    const actual = Buffer.from(signature), expected = Buffer.from(sign(payload));
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalid();
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const age = Date.now() - Date.parse(parsed.at);
    if (parsed.actor !== actor || !Number.isFinite(age) || age < -60000 || age > 900000 || typeof parsed.digest !== "string") throw invalid();
    return parsed;
  } catch { throw invalid(); }
}
export function variablePreviewDigest(input: any, preview: any) {
  const { preview_token: _token, ...message } = input;
  return createHash("sha256").update(JSON.stringify({ input: message, template_revision: preview.template_revision, template_name: preview.template_name,
    language: preview.language, body: preview.body,
    recipients: preview.recipients.map((r: any) => ({ id: r.id, name: r.name, name_ar: r.name_ar, phone: r.phone, eligible: r.eligible, reason: r.reason, parameters: r.parameters, body: r.body })),
  })).digest("hex");
}
export function confirmVariablePreview(input: any, preview: any, actor: number, at: string, previous?: Proof) {
  const digest = variablePreviewDigest(input, preview);
  if (previous && previous.digest !== digest) throw invalid();
  const payload = Buffer.from(JSON.stringify({ actor, at, digest })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
