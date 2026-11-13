import { sql } from "drizzle-orm";
import { pgTable, bigserial, bigint, integer, varchar, text, timestamp, jsonb, uuid, index } from "drizzle-orm/pg-core";
import { notification_messages } from "./integration-schema";
const stamp = (name: string) => timestamp(name,{withTimezone:true}).notNull();

export const notification_whatsapp_archive = pgTable("notification_whatsapp_archive", {
  id: bigserial("id",{mode:"number"}).primaryKey(),
  archive_key:varchar("archive_key",{length:500}).notNull().unique(),
  superseded_by:varchar("superseded_by",{length:500}),
  phone_number_id:varchar("phone_number_id",{length:40}).notNull(),
  provider_id:varchar("provider_id",{length:300}),direction:varchar("direction",{length:10}).notNull(),
  peer:varchar("peer",{length:40}).notNull(),contact_name:varchar("contact_name",{length:300}),
  message_type:varchar("message_type",{length:40}).notNull(),body:text("body").notNull().default(""),
  content:jsonb("content").notNull().default({}),status:varchar("status",{length:30}).notNull(),
  error_code:varchar("error_code",{length:80}),source_updated_at:stamp("source_updated_at"),
  occurred_at:stamp("occurred_at"),updated_at:stamp("updated_at").defaultNow(),
}, t => [index("notification_whatsapp_archive_feed").on(t.occurred_at.desc(),t.id.desc()).where(sql`${t.superseded_by} IS NULL`),
  index("notification_whatsapp_archive_provider").on(t.phone_number_id,t.provider_id)]);
export const notification_whatsapp_events = pgTable("notification_whatsapp_events", {
  id:bigserial("id",{mode:"number"}).primaryKey(),event_key:varchar("event_key",{length:64}).notNull().unique(),
  origin:uuid("origin").notNull(),payload:jsonb("payload").notNull(),created_at:stamp("created_at").defaultNow(),
}, t => [index("notification_whatsapp_events_webhook_time").on(t.created_at.desc()).where(sql`${t.payload}->>'kind'='webhook'`)]);
export const notification_whatsapp_sync = pgTable("notification_whatsapp_sync", {
  id:integer("id").primaryKey(),instance_id:uuid("instance_id").notNull().defaultRandom(),peer_url:text("peer_url"),
  pull_cursor:bigint("pull_cursor",{mode:"number"}).notNull().default(0),
  push_cursor:bigint("push_cursor",{mode:"number"}).notNull().default(0),
  last_success_at:timestamp("last_success_at",{withTimezone:true}),error_code:varchar("error_code",{length:60}),
});
export const notification_whatsapp_outbound_marks = pgTable("notification_whatsapp_outbound_marks",{
  message_id:integer("message_id").primaryKey().references(()=>notification_messages.id,{onDelete:"cascade"}),
  fingerprint:varchar("fingerprint",{length:32}).notNull(),
});
