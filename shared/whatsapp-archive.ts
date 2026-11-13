import type { WhatsAppMediaView } from "./whatsapp-media";

export type WhatsAppArchiveMessage = {
  id: string; direction: "inbound" | "outbound"; peer: string; contact_name: string | null;
  message_type: string; body: string; content: Record<string, unknown>;
  status: string; error_code: string | null; provider_id: string | null;
  occurred_at: string; updated_at: string;
  attachment?: WhatsAppMediaView;
};
export type WhatsAppRuntimeStatus = {
  environment: "development" | "production";
  schema_ready: boolean; last_webhook_at: string | null;
  sync: {
    mode: "primary" | "mirror"; configured: boolean; primary_url: string | null;
    last_success_at: string | null; error_code: string | null;
  };
};
