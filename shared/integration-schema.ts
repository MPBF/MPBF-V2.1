import { pgTable, serial, integer, varchar, text, boolean, timestamp, jsonb, uuid, index, unique } from "drizzle-orm/pg-core";
import { users } from "./schema";
const at = (name: string) => timestamp(name, { withTimezone: true }).defaultNow().notNull();
export const integration_api_keys = pgTable("integration_api_keys", {
  id: serial("id").primaryKey(), name: varchar("name", { length: 100 }).notNull(),
  description: varchar("description", { length: 240 }),
  prefix: varchar("prefix", { length: 20 }).notNull(), key_hash: varchar("key_hash", { length: 64 }).notNull().unique(),
  scopes: text("scopes").array().notNull(),
  rate_limit_per_min: integer("rate_limit_per_min").default(120).notNull(),
  allowed_ips: text("allowed_ips"),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(), revoked_at: timestamp("revoked_at", { withTimezone: true }),
  last_used_at: timestamp("last_used_at", { withTimezone: true }), window_started_at: at("window_started_at"),
  window_count: integer("window_count").default(0).notNull(), created_at: at("created_at"),
});
export const integration_external_connections = pgTable("integration_external_connections", {
  id: uuid("id").primaryKey(), name: varchar("name", { length: 100 }).notNull(), provider: varchar("provider", { length: 30 }).notNull(),
  direction: varchar("direction", { length: 20 }).default("outbound").notNull(),
  auth_type: varchar("auth_type", { length: 30 }).default("bearer").notNull(),
  auth_header_name: varchar("auth_header_name", { length: 80 }),
  timeout_ms: integer("timeout_ms").default(10000).notNull(),
  notes: varchar("notes", { length: 300 }),
  base_url: text("base_url"), enabled: boolean("enabled").default(false).notNull(), secret_ciphertext: text("secret_ciphertext"),
  last_tested_at: timestamp("last_tested_at", { withTimezone: true }),
  last_test_status: varchar("last_test_status", { length: 30 }),
  last_test_message: varchar("last_test_message", { length: 240 }),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  created_at: at("created_at"), updated_at: at("updated_at"),
});
export const integration_webhooks = pgTable("integration_webhooks", {
  id: uuid("id").primaryKey(), name: varchar("name", { length: 100 }).notNull(),
  target_url: text("target_url").notNull(),
  events: text("events").array().notNull(),
  enabled: boolean("enabled").default(false).notNull(),
  signing_secret_ciphertext: text("signing_secret_ciphertext"),
  custom_headers: jsonb("custom_headers").default({}).notNull(),
  last_triggered_at: timestamp("last_triggered_at", { withTimezone: true }),
  last_status_code: integer("last_status_code"),
  last_error: varchar("last_error", { length: 240 }),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  created_at: at("created_at"), updated_at: at("updated_at"),
});
export const integration_webhook_deliveries = pgTable("integration_webhook_deliveries", {
  id: serial("id").primaryKey(),
  webhook_id: uuid("webhook_id").notNull().references(() => integration_webhooks.id, { onDelete: "cascade" }),
  event_type: varchar("event_type", { length: 80 }).notNull(),
  status_code: integer("status_code"),
  success: boolean("success").default(false).notNull(),
  duration_ms: integer("duration_ms"),
  response_snippet: varchar("response_snippet", { length: 300 }),
  created_at: at("created_at"),
});
export const integration_mcp_servers = pgTable("integration_mcp_servers", {
  id: uuid("id").primaryKey(), name: varchar("name", { length: 100 }).notNull(),
  transport: varchar("transport", { length: 30 }).default("streamable_http").notNull(),
  server_url: text("server_url").notNull(),
  auth_type: varchar("auth_type", { length: 30 }).default("bearer").notNull(),
  auth_header_name: varchar("auth_header_name", { length: 80 }),
  secret_ciphertext: text("secret_ciphertext"),
  enabled: boolean("enabled").default(false).notNull(),
  notes: varchar("notes", { length: 300 }),
  cached_tools: jsonb("cached_tools").default([]).notNull(),
  last_tested_at: timestamp("last_tested_at", { withTimezone: true }),
  last_test_status: varchar("last_test_status", { length: 30 }),
  last_test_message: varchar("last_test_message", { length: 240 }),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  created_at: at("created_at"), updated_at: at("updated_at"),
});
export const integration_audit = pgTable("integration_audit", {
  id: serial("id").primaryKey(), actor_id: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
  action: varchar("action", { length: 80 }).notNull(), resource: varchar("resource", { length: 150 }).notNull(), created_at: at("created_at"),
});
export const notification_settings = pgTable("notification_settings", {
  id: integer("id").primaryKey(), waba_id: varchar("waba_id", { length: 40 }).default("").notNull(),
  phone_number_id: varchar("phone_number_id", { length: 40 }).default("").notNull(),
  graph_version: varchar("graph_version", { length: 12 }).default("v23.0").notNull(),
  enabled: boolean("enabled").default(false).notNull(), app_secret_ciphertext: text("app_secret_ciphertext"),
  verify_token_ciphertext: text("verify_token_ciphertext"), updated_at: at("updated_at"),
});
export const notification_templates = pgTable("notification_templates", {
  id: serial("id").primaryKey(), meta_id: varchar("meta_id", { length: 80 }).notNull().unique(),
  name: varchar("name", { length: 512 }).notNull(), language: varchar("language", { length: 20 }).notNull(),
  status: varchar("status", { length: 40 }).notNull(), category: varchar("category", { length: 40 }).notNull(),
  body: text("body").notNull(), parameter_count: integer("parameter_count").default(0).notNull(),
  supported: boolean("supported").notNull(), unsupported_reason: text("unsupported_reason"),
  components: jsonb("components").notNull(), synced_at: at("synced_at"),
}, t => [unique().on(t.name, t.language)]);
export const notification_consents = pgTable("notification_consents", {
  user_id: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  consented: boolean("consented").default(false).notNull(), phone: varchar("phone", { length: 30 }),
  consented_at: timestamp("consented_at", { withTimezone: true }),
  recorded_by: integer("recorded_by").references(() => users.id, { onDelete: "set null" }), updated_at: at("updated_at"),
});
export const notification_batches = pgTable("notification_batches", {
  id: uuid("id").primaryKey(), fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }), created_at: at("created_at"),
  attendance_context: jsonb("attendance_context"),
});
export const notification_messages = pgTable("notification_messages", {
  id: serial("id").primaryKey(), batch_id: uuid("batch_id").notNull().references(() => notification_batches.id),
  user_id: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  recipient_name: varchar("recipient_name", { length: 300 }).notNull(), phone: varchar("phone", { length: 30 }).notNull(),
  template_name: varchar("template_name", { length: 512 }).notNull(), language: varchar("language", { length: 20 }).notNull(),
  parameters: jsonb("parameters").notNull(), body: text("body").notNull(), category: varchar("category", { length: 30 }).notNull(),
  status: varchar("status", { length: 20 }).default("queued").notNull(), provider_id: varchar("provider_id", { length: 300 }).unique(),
  error_code: varchar("error_code", { length: 80 }), retryable: boolean("retryable").default(false).notNull(),
  attempts: integer("attempts").default(0).notNull(), attempt_started_at: timestamp("attempt_started_at", { withTimezone: true }),
  created_at: at("created_at"), updated_at: at("updated_at"),
}, t => [unique().on(t.batch_id, t.user_id), index("notification_messages_status_id").on(t.status, t.id)]);
export const notification_delivery_events = pgTable("notification_delivery_events", {
  event_key: varchar("event_key", { length: 64 }).primaryKey(), provider_id: varchar("provider_id", { length: 300 }).notNull(),
  status: varchar("status", { length: 20 }).notNull(), error_code: varchar("error_code", { length: 80 }), created_at: at("created_at"),
}, t => [index("notification_delivery_provider").on(t.provider_id)]);
export const notification_attendance_settings = pgTable("notification_attendance_settings", {
  id: integer("id").primaryKey(), enabled: boolean("enabled").notNull().default(false),
  confirmations: boolean("confirmations").notNull().default(true), reminders: boolean("reminders").notNull().default(true),
  start_minutes: integer("start_minutes").notNull().default(30), end_minutes: integer("end_minutes").notNull().default(15),
  check_in_template: integer("check_in_template").references(() => notification_templates.id),
  check_out_template: integer("check_out_template").references(() => notification_templates.id),
  start_template: integer("start_template").references(() => notification_templates.id),
  end_template: integer("end_template").references(() => notification_templates.id),
  updated_by: integer("updated_by").references(() => users.id, {onDelete:"set null"}),
  activated_at: timestamp("activated_at",{withTimezone:true}), revision: integer("revision").notNull().default(1),
});
