import { readFileSync } from "node:fs";
import { pool,sessionPool } from "../server/db";

if (process.env.NODE_ENV === "production") throw new Error("This migration runner is development-only.");
try {
  for (const path of [
    "migrations/0024_notifications_integrations.sql",
    "migrations/0025_attendance_notifications.sql",
    "migrations/0025_internal_notifications.sql",
    "migrations/0026_whatsapp_archive.sql",
    "migrations/0027_attendance_authority.sql",
    "migrations/0027_whatsapp_media.sql",
  ]) {
    await pool.query(readFileSync(path,"utf8"));
  }
  console.log("Applied additive notification tables in development; existing records and sending settings preserved.");
} finally {
  await pool.end();
  await sessionPool.end();
}
