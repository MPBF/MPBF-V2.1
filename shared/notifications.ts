import type { TemplateVariableMapping } from "./notification-variables";
export const INTEGRATION_SCOPES = ["users:read", "orders:read", "production:read"] as const;
export const NOTIFICATION_PERMISSIONS = ["view_notifications", "view_alerts", "manage_alerts", "manage_whatsapp", "send_notifications", "admin"];
export type IntegrationScope = typeof INTEGRATION_SCOPES[number];
export const MESSAGE_STATUSES = ["queued", "sending", "accepted", "sent", "delivered", "read", "failed", "unknown", "cancelled"] as const;
export type MessageStatus = typeof MESSAGE_STATUSES[number];
export type NotificationSettings = {
  waba_id: string; phone_number_id: string; graph_version: string; enabled: boolean;
  has_app_secret: boolean; has_verify_token: boolean; webhook_path: string;
  app_secret_source?: "environment" | "settings" | null;
  verify_token_source?: "environment" | "settings" | null;
  access_token_source?: "environment" | "connector";
  has_access_token?: boolean;
};
export type WhatsAppTemplate = {
  id: number; meta_id: string; name: string; language: string; status: string; category: string;
  body: string; parameter_count: number; supported: boolean; unsupported_reason: string | null;
  synced_at: string;
  template_signature?: string;
  variable_mapping?: TemplateVariableMapping | null;
  revision?: string;
  binding_available?: boolean;
  parameter_binding?: { sources: NotificationParameterSource[]; needs_review: boolean; updated_at: string } | null;
};
export type NotificationRecipient = {
  id: number; name: string; name_ar: string | null; username: string | null; phone: string | null;
  section_id: string | null; section_name: string | null; section_name_ar: string | null;
  consented: boolean; consented_at: string | null;
};
export const NOTIFICATION_PARAMETER_SOURCES = ["recipient_name", "username", "phone"] as const;
export type NotificationParameterSource = typeof NOTIFICATION_PARAMETER_SOURCES[number];
export type NotificationParameter = string | { source: NotificationParameterSource };
export type SendNotificationInput = {
  request_id: string; template_id: number; user_ids: number[]; parameters: NotificationParameter[];
  category: "administrative" | "attendance" | "account"; confirmed: true;
};
export type NotificationMessage = {
  id: number; batch_id: string; user_id: number | null; recipient_name: string;
  phone: string; template_name: string; language: string; body: string;
  category: string; status: MessageStatus; error_code: string | null;
  retryable: boolean; attempts: number; created_at: string; updated_at: string;
};
export type NotificationOverview = {
  counts: Partial<Record<MessageStatus, number>>; total: number; opted_in_users: number;
  approved_templates: number; channels: { whatsapp: boolean; sms: false; internal: boolean };
};
export type ApiIntegrationKey = {
  id: number; name: string; prefix: string; scopes: IntegrationScope[];
  expires_at: string; revoked_at: string | null; last_used_at: string | null; created_at: string;
};
export type ExternalIntegration = {
  id: string; name: string; provider: string; base_url: string | null;
  enabled: boolean; has_secret: boolean; created_at: string; updated_at: string;
};
export type IntegrationAudit = {
  id: number; action: string; resource: string; actor_id: number | null; created_at: string;
};
export type Page<T> = { rows: T[]; total: number };
