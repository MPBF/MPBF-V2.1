import i18n from "../../../i18n";
import type { IntegrationScope, McpToolSummary, WebhookEventType } from "../../../../../shared/notifications";

export const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);

export const fmtDate = (value: string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", {
        dateStyle: "medium",
        timeStyle: "short",
        calendar: "gregory",
        timeZone: "Asia/Riyadh",
      }).format(new Date(value))
    : "—";

export const scopeLabel = (scope: string) =>
  ({
    "users:read": tx("الموظفون", "Users"),
    "orders:read": tx("الطلبات", "Orders"),
    "production:read": tx("الإنتاج", "Production"),
    "customers:read": tx("العملاء", "Customers"),
    "warehouse:read": tx("المستودع", "Warehouse"),
    "machines:read": tx("المكائن", "Machines"),
    "attendance:read": tx("الحضور", "Attendance"),
    "products:read": tx("المنتجات", "Products"),
    "erp:read": tx("حسابات ERP", "ERP accounts"),
    "erp:sync": tx("استقبال مزامنة ERP (مفتاح مستقل)", "ERP sync receiver (dedicated key)"),
    "mcp:access": tx("خادم MCP", "MCP Server"),
  }[scope] || scope);

export const webhookEventLabel = (event: string) =>
  ({
    "order.created": tx("إنشاء طلب جديد", "Order created"),
    "order.status_changed": tx("تغيير حالة طلب", "Order status changed"),
    "production.roll_recorded": tx("تسجيل رول إنتاج", "Production roll recorded"),
    "warehouse.receipt_created": tx("سند استلام مستودع", "Warehouse receipt created"),
    "warehouse.delivery_created": tx("سند تسليم عميل", "Warehouse delivery created"),
    "attendance.checked_in": tx("تسجيل حضور", "Attendance check-in"),
    "attendance.checked_out": tx("تسجيل انصراف", "Attendance check-out"),
    "system.test": tx("اختبار اتصال", "Test ping"),
  }[event] || event);

export const providerLabel = (provider: string) =>
  ({
    generic: tx("نظام عام (REST)", "Generic REST"),
    erp: tx("نظام ERP", "ERP System"),
    accounting: tx("نظام محاسبة", "Accounting"),
    crm: tx("إدارة عملاء CRM", "CRM"),
    bi_analytics: tx("تقارير وتحليلات BI", "BI & Analytics"),
    whatsapp: tx("واتساب", "WhatsApp"),
    sms: tx("رسائل نصية SMS", "SMS Gateway"),
    webhook_relay: tx("وسيط Webhooks", "Webhook Relay"),
    other: tx("أخرى", "Other"),
  }[provider] || provider);

export const directionLabel = (dir?: string) =>
  ({
    outbound: tx("صادر", "Outbound"),
    inbound: tx("وارد", "Inbound"),
    bidirectional: tx("ثنائي الاتجاه", "Bidirectional"),
  }[dir || "outbound"] || dir || "—");

export const authTypeLabel = (auth?: string) =>
  ({
    none: tx("بدون مصادقة", "None"),
    bearer: tx("Bearer Token", "Bearer Token"),
    api_key_header: tx("ترويسة مفتاح API", "API Key Header"),
    basic: tx("Basic Auth", "Basic Auth"),
    custom_header: tx("ترويسة مخصصة", "Custom Header"),
  }[auth || "bearer"] || auth || "—");

export type RuntimeLink = {
  path: string;
  production: string;
  development: string | null;
};

export type IntegrationOverview = {
  environment: "production" | "development";
  counts: {
    keys: { total: number; active: number };
    connections: { total: number; active: number };
    webhooks: { total: number; active: number };
    mcp_servers: { total: number; active: number };
  };
  endpoints: {
    rest_api: RuntimeLink;
    mcp_server: RuntimeLink;
    openapi: RuntimeLink;
    whatsapp_webhook: RuntimeLink;
    sms_webhook: RuntimeLink;
  };
  mcp_tools: McpToolSummary[];
  scopes: IntegrationScope[];
  webhook_events: WebhookEventType[];
};
