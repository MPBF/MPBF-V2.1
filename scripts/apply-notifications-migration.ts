import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";
if (process.env.NODE_ENV === "production") throw new Error("This migration runner is development-only.");
const client = await pool.connect();
try {
  await client.query(readFileSync("migrations/0024_notifications_integrations.sql", "utf8"));
  const { rows } = await client.query(`SELECT count(*)::int AS count FROM information_schema.tables
    WHERE table_schema=current_schema() AND table_name=ANY($1::text[])`, [[
    "integration_api_keys", "integration_external_connections", "integration_audit",
    "notification_settings", "notification_templates", "notification_consents",
    "notification_batches", "notification_messages", "notification_delivery_events",
  ]]);
  if (rows[0].count !== 9) throw new Error("New integration tables are missing.");
  console.log("Verified nine additive notification/integration tables in development; existing data preserved.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  client.release();
  await pool.end();
  await sessionPool.end();
}
