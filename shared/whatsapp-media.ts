export const WHATSAPP_MEDIA_FILE_LIMIT = 25 * 1024 * 1024;
export const WHATSAPP_MEDIA_TOTAL_LIMIT = 10 * 1024 * 1024 * 1024;
export const WHATSAPP_MEDIA_TYPES = ["image", "audio", "video", "document"] as const;
export type WhatsAppMediaState = "not_saved" | "primary" | "queued" | "downloading" | "uploading"
  | "stored" | "failed" | "rejected" | "capacity_exceeded" | "uncertain";
export type WhatsAppMediaView = {
  state: WhatsAppMediaState; bytes?: number; mime?: string; error_code?: string | null;
};
export type WhatsAppMediaPolicy = {
  schema_ready: boolean; enabled: boolean; primary: boolean;
  file_limit: number; total_limit: number; allocated_bytes: number; retention: "permanent";
};
