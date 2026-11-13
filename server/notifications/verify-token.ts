import { httpError } from "../integrations/common";
import { decryptCredential } from "../integrations/security";

type TokenSettings = { verify_token_ciphertext?: string | null };

export function environmentVerifyToken(): string | null {
  const value = process.env.META_VERIFY_TOKEN;
  if (!value) return null;
  if (value.length < 16 || value.length > 500)
    throw httpError(503, "تحقق من إعداد META_VERIFY_TOKEN في أسرار المشروع", "Check META_VERIFY_TOKEN in project secrets");
  return value;
}

export function hasVerifyToken(settings: TokenSettings): boolean {
  return !!environmentVerifyToken() || !!settings.verify_token_ciphertext;
}

// The environment is authoritative; never copy its value into stored settings.
export function resolveVerifyToken(settings: TokenSettings): string | null {
  return environmentVerifyToken() ?? (settings.verify_token_ciphertext
    ? decryptCredential(settings.verify_token_ciphertext, "whatsapp:verify_token")
    : null);
}
