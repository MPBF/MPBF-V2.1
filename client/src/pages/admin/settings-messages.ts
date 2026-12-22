import { translateError } from "../../i18n";

export type SettingsMessage = string | { ar: string; en: string };
export const settingsMessage = (ar: string, en: string): SettingsMessage => ({ ar, en });
export const renderSettingsMessage = (message: SettingsMessage, english: boolean) =>
  typeof message === "string" ? translateError(message) : english ? message.en : message.ar;

export function settingsRequestError(cause: unknown): SettingsMessage {
  if (cause instanceof TypeError) return settingsMessage(
    "تعذر الاتصال بالخادم. مسودتك محفوظة؛ تحقق من الاتصال وأعد المحاولة.",
    "Could not connect to the server. Your draft is preserved; check your connection and retry.",
  );
  return cause instanceof Error ? cause.message : settingsMessage(
    "تعذر تنفيذ الطلب. أعد المحاولة.", "Could not complete the request. Retry.",
  );
}
