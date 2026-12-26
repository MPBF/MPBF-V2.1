// Read-only mirror of the external ERP, replaced as a whole on each import.
import { boolean, date, index, integer, numeric, pgTable, serial, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { customers, users } from "./schema";

export const erp_accounts = pgTable("erp_accounts", {
  account_key: integer("account_key").primaryKey(),
  name: text("name").notNull(),
  canonical_guid: uuid("canonical_guid"),
  is_active: boolean("is_active").notNull().default(true),
});

export const erp_transactions = pgTable("erp_transactions", {
  id: serial("id").primaryKey(),
  account_key: integer("account_key").notNull(),
  source_database: text("source_database"),
  transaction_date: date("transaction_date").notNull(),
  transaction_type: text("transaction_type"),
  voucher_no: text("voucher_no"),
  description: text("description"),
  opposite_account: text("opposite_account"),
  tax_number: text("tax_number"),
  debit: numeric("debit", { precision: 18, scale: 4 }).notNull(),
  credit: numeric("credit", { precision: 18, scale: 4 }).notNull(),
  is_opening: boolean("is_opening").notNull().default(false),
}, table => [index("erp_transactions_account_date_idx").on(table.account_key, table.transaction_date, table.id)]);

// User-made links. No FK to erp_accounts: an import replaces that table and links must survive it.
export const erp_account_links = pgTable("erp_account_links", {
  account_key: integer("account_key").primaryKey(),
  account_name: text("account_name").notNull(),
  customer_id: varchar("customer_id", { length: 20 }).notNull().references(() => customers.id, { onDelete: "cascade" }),
  linked_by: integer("linked_by").references(() => users.id, { onDelete: "set null" }),
  linked_at: timestamp("linked_at", { withTimezone: true }).defaultNow().notNull(),
}, table => [index("erp_account_links_customer_idx").on(table.customer_id)]);
