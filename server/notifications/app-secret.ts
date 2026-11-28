import { httpError } from "../integrations/common";
import { decryptCredential } from "../integrations/security";

type SecretSettings = { app_secret_ciphertext?: string | null };

// A project secret takes precedence over the legacy encrypted setting. Never
// copy it to the database or include it in settings responses or audit events.
export function environmentAppSecret(): string | null {
  const value = process.env.META_APP_SECRET;
  if (!value) return null;
  if (value.length < 16 || value.length > 500)
    throw httpError(503, "تحقق من إعداد META_APP_SECRET في أسرار المشروع", "Check META_APP_SECRET in project secrets");
  return value;
}

export function hasAppSecret(settings: SecretSettings): boolean {
  return !!environmentAppSecret() || !!settings.app_secret_ciphertext;
}

export function resolveAppSecret(settings: SecretSettings): string | null {
  const configured = environmentAppSecret();
  if (configured) return configured;
  return settings.app_secret_ciphertext
    ? decryptCredential(settings.app_secret_ciphertext, "whatsapp:app_secret")
    : null;
}
